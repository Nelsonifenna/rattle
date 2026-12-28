"""Use an attested compiler from a previous main revision for fast builds."""

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile

from verify_build import ARCHIVE, verify


def plan(tag):
    if tag == "1.0.0-alpha.0" or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-(?:alpha|beta)\.[0-9]+)?", tag):
        return None
    ref = f"refs/tags/{tag}^{{commit}}"
    sha = subprocess.check_output(["git", "rev-parse", "--verify", ref], text=True).strip()
    if subprocess.run(["git", "merge-base", "--is-ancestor", sha, "HEAD"]).returncode:
        return None
    diff = subprocess.run(["git", "diff", "--quiet", sha, "HEAD", "--", "antt", "rattle", "x86-model"])
    if diff.returncode not in (0, 1):
        diff.check_returncode()
    return sha, "bootstrap" if diff.returncode else "reuse"


def inputs(rev):
    trees = subprocess.check_output(["git", "ls-tree", "-z", rev, "--", "antt", "rattle", "x86-model"])
    if trees.count(b"\0") != 3:
        raise ValueError("Incomplete compiler inputs")
    return hashlib.sha256(trees).hexdigest()


def api(repo, path):
    return json.loads(subprocess.check_output(["gh", "api", f"repos/{repo}/actions/{path}"], timeout=20))


def release_inputs(revision):
    # This comparison is for dispatch advice only. It never authorizes publication.
    paths = ["antt", "rattle", "x86-model", "tools/tolk", "tools/wasm", "docs/install",
             "spec/wasm", "spec/wasm.spec.md", "spec/tolk.spec.md", "spec/tolk.accounting.spec.md",
             "MODULE.bazel", ".bazelversion", ".bazelrc"]
    return subprocess.check_output(["git", "ls-tree", "-z", revision, "--", *paths])


def matching_build(repo, head, runs):
    key = release_inputs(head)
    for run in runs:
        sha = run["head_sha"]
        if (run["path"] != ".github/workflows/release.yml" or run["head_branch"] != "main"
                or run["event"] != "workflow_dispatch" or run["display_title"] != "Build"
                or (run.get("head_repository") or {}).get("full_name") != repo
                or not re.fullmatch("[0-9a-f]{40}", sha)
                or (run["status"] not in ("queued", "in_progress", "waiting", "pending")
                    and run["conclusion"] != "success")):
            continue
        if sha != head and (subprocess.run(["git", "merge-base", "--is-ancestor", sha, head]).returncode
                            or release_inputs(sha) != key):
            continue
        if run["conclusion"] == "success":
            files = api(repo, f"runs/{run['id']}/artifacts")["artifacts"]
            if not {"compiler", "tolk"} <= {f["name"] for f in files if not f["expired"]}:
                continue
        return run
    return None


def preflight(repo):
    head = subprocess.check_output(["gh", "api", f"repos/{repo}/commits/main", "--jq", ".sha"],
                                   text=True).strip()
    if not re.fullmatch("[0-9a-f]{40}", head):
        raise ValueError("Cannot identify main")
    runs = api(repo, "workflows/release.yml/runs?branch=main&event=workflow_dispatch&per_page=20")
    match = matching_build(repo, head, runs["workflow_runs"])
    print(f"Release inputs on main at {head}")
    if match:
        print(f"Matching sources in {match['html_url']} ({match['conclusion'] or match['status']})")
        if match["head_sha"] != head:
            print("Different revision. Compare the workflow and installed files before choosing a candidate.")
        print("No dispatch. Use release --full to test a new publication candidate explicitly.")
    return match


def previous(repo, current, key, checkpoint):
    runs = api(repo, "workflows/release.yml/runs?branch=main&event=workflow_dispatch&per_page=10")
    resume = None
    for run in runs["workflow_runs"]:
        sha = run["head_sha"]
        if (str(run["id"]) == current or run["path"] != ".github/workflows/release.yml"
                or run["event"] != "workflow_dispatch" or run["head_branch"] != "main"
                or (run.get("head_repository") or {}).get("full_name") != repo
                or run["conclusion"] not in ("success", "cancelled")
                or not re.fullmatch("[0-9a-f]{40}", sha)
                or subprocess.run(["git", "merge-base", "--is-ancestor", sha, "HEAD"]).returncode
                or inputs(sha) != key):
            continue
        artifacts = api(repo, f"runs/{run['id']}/artifacts")["artifacts"]
        names = {a["name"] for a in artifacts if not a["expired"]}
        if run["conclusion"] == "success" and "compiler" in names:
            return ("compiler", run["id"], sha)
        if checkpoint in names and not resume:
            resume = ("stage1", run["id"], sha)
    return resume


def select():
    try:
        tag = subprocess.check_output(["gh", "release", "view", "-R", os.environ["GITHUB_REPOSITORY"],
                                       "--json", "tagName", "--jq", ".tagName"], text=True).strip()
        choice = plan(tag)
    except subprocess.CalledProcessError:
        choice = None
    if not choice:
        print("No eligible release, building from source")
        return
    sha, mode = choice
    source = tag
    run = resume = checkpoint = ""
    evidence_run = evidence_sha = ""
    key = inputs("HEAD")
    if mode == "bootstrap":
        # A partial build must also match its seed and the code that produced it.
        recipe = subprocess.check_output(["git", "ls-tree", "-z", "HEAD", "--",
                                          ".github/scripts/stage1.sh", ".github/workflows/release.yml"])
        checkpoint = "stage1-" + hashlib.sha256(recipe + (key + sha).encode()).hexdigest()
    # Even when the release seed is already current, earlier dry builds may
    # carry signed test evidence for the same compiler inputs.
    try:
        candidate = previous(os.environ["GITHUB_REPOSITORY"], os.environ["GITHUB_RUN_ID"], key, checkpoint)
    except (subprocess.SubprocessError, json.JSONDecodeError) as error:
        print(f"No prior build available ({error}), using release seed")
        candidate = None
    if candidate:
        kind, number, revision = candidate
        if kind == "compiler":
            evidence_run, evidence_sha = number, revision
            if mode == "bootstrap":
                mode, run, sha, source = "reuse", number, revision, f"attested run {number}"
        elif mode == "bootstrap":
            resume = number
            source = f"{tag}, stage 1 from run {number}"
    with open(os.environ["GITHUB_OUTPUT"], "a") as out:
        print(f"evidence_run={evidence_run}\nevidence_sha={evidence_sha}", file=out)
        print(f"run={run}\nresume={resume}\ncheckpoint={checkpoint}", file=out)
        print(f"tag={tag}\nsha={sha}\nmode={mode}", file=out)
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
        print(f"Hosted build plan: {mode} with {source} (`{sha}`) after attestation checks", file=summary)


def fetch(repo, tag, sha, folder, run=""):
    folder.mkdir()
    if run:
        subprocess.run(["gh", "run", "download", str(run), "-R", repo, "-D", str(folder),
                        "-n", "compiler"], check=True)
    else:
        subprocess.run(["gh", "release", "download", tag, "-R", repo, "-D", str(folder),
                        "-p", ARCHIVE, "-p", "SHA256SUMS"], check=True)
    for name in (ARCHIVE, "SHA256SUMS"):
        subprocess.run(["gh", "attestation", "verify", str(folder / name), "-R", repo,
                        "--signer-workflow", f"{repo}/.github/workflows/release.yml",
                        "--source-digest", sha, "--source-ref", "refs/heads/main",
                        "--deny-self-hosted-runners"], check=True)
    verify(folder, sha)
    with tarfile.open(folder / ARCHIVE, "r:gz") as archive:
        compiler = folder / "rattle"
        with archive.extractfile("rattle") as source, compiler.open("xb") as target:
            shutil.copyfileobj(source, target)
        compiler.chmod(0o755)


if __name__ == "__main__":
    if sys.argv[1] in ("inspect", "build"):
        repo = subprocess.check_output(["gh", "repo", "view", "--json", "nameWithOwner",
                                        "--jq", ".nameWithOwner"], text=True).strip()
        if not preflight(repo) and sys.argv[1] == "build":
            subprocess.run(["gh", "workflow", "run", "release.yml", "-R", repo,
                            "--ref", "main", "-f", "channel=build"], check=True)
    elif sys.argv[1] == "select":
        select()
    elif sys.argv[1] == "fetch":
        fetch(os.environ["GITHUB_REPOSITORY"], os.environ["SEED_TAG"], os.environ["SEED_SHA"],
              Path(os.environ["RUNNER_TEMP"]) / "seed", os.environ.get("SEED_RUN", ""))
    else:
        sys.exit("Expected inspect, build, select or fetch")
