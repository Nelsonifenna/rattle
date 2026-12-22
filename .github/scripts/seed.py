"""Use an attested compiler from a previous main revision for fast builds."""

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
    with open(os.environ["GITHUB_OUTPUT"], "a") as out:
        print(f"tag={tag}\nsha={sha}\nmode={mode}", file=out)
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
        print(f"Hosted build plan: {mode} with {tag} (`{sha}`) after attestation checks", file=summary)


def fetch(repo, tag, sha, folder):
    folder.mkdir()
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
    if sys.argv[1] == "select":
        select()
    elif sys.argv[1] == "fetch":
        fetch(os.environ["GITHUB_REPOSITORY"], os.environ["SEED_TAG"], os.environ["SEED_SHA"],
              Path(os.environ["RUNNER_TEMP"]) / "seed")
    else:
        sys.exit("Expected select or fetch")
