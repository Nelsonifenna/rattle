"""Assemble previews as inert data. Only run this module from the main branch."""

import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

from .bundle import MAX_ARCHIVE_BYTES, PreviewBundleError, encode_site

REPO = "ever-guild/rattle"
ROOT = "https://ever-guild.github.io/rattle/preview/"
TASK = "docs-preview"
WORKFLOW = ".github/workflows/preview.yml"
MAX_SITE_DATA = 128 * 1024 * 1024


def api(path, *, data=None, method=None, raw=False):
    args = ["gh", "api", f"repos/{REPO}/{path}"]
    if method:
        args += ["--method", method]
    if data is not None:
        args += ["--input", "-"]
    result = subprocess.run(args, input=json.dumps(data).encode() if data is not None else None,
                            stdout=subprocess.PIPE, check=True, timeout=90).stdout
    return result if raw or not result else json.loads(result)


def items(path, field=None):
    sep = "&" if "?" in path else "?"
    page = 1
    while True:
        response = api(f"{path}{sep}per_page=100&page={page}")
        values = response[field] if field else response
        yield from values
        if len(values) < 100:
            return
        page += 1


def open_head(pr):
    if (pr["state"] == "open" and pr["base"]["ref"] == "main"
            and pr["base"]["repo"]["full_name"] == REPO and pr["head"]["repo"]
            and re.fullmatch("[0-9a-f]{40}", pr["head"]["sha"])):
        return pr["head"]["sha"]
    return None


def source_for(pr, runs):
    """Match the PR identity even when GitHub omits pull_requests for forks."""
    sha = open_head(pr)
    if not sha:
        return None
    number, head = pr["number"], pr["head"]
    for path, name in [(WORKFLOW, f"rattle-preview-{number}"),
                       (".github/workflows/guide.yml", "rattle-guide")]:
        matching = [run for run in runs if run["event"] == "pull_request"
                    and run["path"] == path and run["repository"]["full_name"] == REPO
                    and run["head_sha"] == sha and run["head_branch"] == head["ref"]
                    and (run["head_repository"] or {}).get("id") == head["repo"]["id"]
                    and (not run["pull_requests"] or any(
                        p["number"] == number and p["base"]["ref"] == "main"
                        and p["head"]["sha"] == sha for p in run["pull_requests"]))]
        if matching:
            run = max(matching, key=lambda row: row["id"])
            if run["status"] == "completed" and run["conclusion"] == "success":
                return run["id"], name
            return None
    return None


def read_site(pr, run_id, name):
    artifacts = list(items(f"actions/runs/{run_id}/artifacts?name={name}", "artifacts"))
    if len(artifacts) != 1 or artifacts[0]["expired"]:
        return None
    item = artifacts[0]
    sha = open_head(pr)
    run = item["workflow_run"]
    if (item["name"] != name or run["id"] != run_id or run["head_sha"] != sha
            or run["repository_id"] != pr["base"]["repo"]["id"]
            or run["head_repository_id"] != pr["head"]["repo"]["id"]
            or not 0 < item["size_in_bytes"] <= MAX_ARCHIVE_BYTES):
        raise PreviewBundleError("invalid artifact metadata")
    archive = api(f"actions/artifacts/{int(item['id'])}/zip", raw=True)
    if (len(archive) != item["size_in_bytes"]
            or item["digest"] != "sha256:" + hashlib.sha256(archive).hexdigest()):
        raise PreviewBundleError("wrong site archive digest")
    return encode_site(archive, pr["number"], sha)


def collect(directory, pulls):
    """Rebuild the whole live set, so a late worker cannot resurrect a closed PR."""
    directory.mkdir(parents=True, exist_ok=False)
    manifest = {}
    total = 0
    for pr in pulls:
        sha = open_head(pr)
        if not sha:
            continue
        runs = list(items(f"actions/runs?event=pull_request&head_sha={sha}", "workflow_runs"))
        source = source_for(pr, runs)
        if not source:
            continue
        number = pr["number"]
        try:
            body = read_site(pr, *source)
            if not body:
                continue
            if len(body) + total > MAX_SITE_DATA:
                raise PreviewBundleError("preview storage limit reached")
        except PreviewBundleError as exc:
            # Untrusted input must not block publication or another PR's cleanup.
            print(f"::warning::Rejected documentation artifact for PR #{number} ({type(exc).__name__})")
            continue
        if open_head(api(f"pulls/{number}")) != sha:
            continue
        (directory / f"{number}-{sha}.json").write_bytes(body)
        manifest[str(number)] = {"sha": sha, "digest": hashlib.sha256(body).hexdigest(),
                                 "run": source[0]}
        total += len(body)
    return manifest


def deployments():
    for deployment in items(f"deployments?task={TASK}"):
        match = re.fullmatch(r"docs-preview-([1-9]\d*)", deployment["environment"])
        if (match and deployment["task"] == TASK
                and deployment["creator"]["login"] == "github-actions[bot]"):
            yield match[1], deployment


def deployed_bytes(path, expected):
    # Pages and its CDN may not have converged when deploy-pages returns.
    for attempt in range(12):
        try:
            url = ROOT + path + "?probe=" + str(time.time_ns())
            with urllib.request.urlopen(url, timeout=10) as response:
                if (expected is not None and response.geturl() == url and response.status == 200
                        and hashlib.sha256(response.read(24 * 1024 * 1024)).hexdigest() == expected):
                    return
        except urllib.error.HTTPError as error:
            if expected is None and error.code == 404 and error.geturl() == url:
                return
        except (urllib.error.URLError, TimeoutError):
            pass
        if attempt < 11:
            time.sleep(5)
    raise RuntimeError(f"Unexpected Pages response for {path}")


def status(deployment, state, **attrs):
    api(f"deployments/{int(deployment['id'])}/statuses",
        data={"state": state, "auto_inactive": False, **attrs})


def report(manifest, viewer):
    """Publish a View deployment link only after the immutable data is online."""
    active = set()
    obsolete = set()
    for number, deployment in deployments():
        latest = api(f"deployments/{int(deployment['id'])}/statuses?per_page=1")
        if latest and latest[0]["state"] == "inactive":
            continue
        entry = manifest.get(number)
        if (entry and deployment["sha"] == entry["sha"] and latest
                and latest[0]["state"] == "success"
                and deployment["payload"] == entry
                and open_head(api(f"pulls/{number}")) == entry["sha"]):
            active.add(number)
        else:
            status(deployment, "inactive")
            if not entry or deployment["sha"] != entry["sha"]:
                obsolete.add(f"data/{number}-{deployment['sha']}.json")
    for path in sorted(obsolete):
        deployed_bytes(path, None)
    pending = manifest.keys() - active
    if not pending:
        return
    for file, digest in viewer.items():
        deployed_bytes(file, digest)
    for number in sorted(pending):
        entry = manifest[number]
        sha = entry["sha"]
        deployed_bytes(f"data/{number}-{sha}.json", entry["digest"])
        if open_head(api(f"pulls/{number}")) != sha:
            continue
        link = f"{ROOT}?pr={number}&sha={sha}"
        deployment = api("deployments", data={
            "ref": sha, "task": TASK, "auto_merge": False, "required_contexts": [],
            "environment": f"docs-preview-{number}", "production_environment": False,
            "transient_environment": True, "payload": entry,
            "description": f"Documentation for PR #{number}",
        })
        if open_head(api(f"pulls/{number}")) != sha:
            status(deployment, "inactive")
            continue
        status(deployment, "success", environment_url=link,
               log_url=f"https://github.com/{REPO}/actions/runs/{entry['run']}",
               description="Documentation preview is ready")
        print(f"[Preview PR #{number} at {sha[:9]}]({link})")


def cleanup(number):
    """Delete only the preview workflow's own artifacts, never Guide or CI evidence."""
    name = f"rattle-preview-{number}"
    for item in list(items(f"actions/artifacts?name={name}", "artifacts")):
        if item["name"] != name or item["expired"]:
            continue
        run = api(f"actions/runs/{int(item['workflow_run']['id'])}")
        if (run["path"] == WORKFLOW and run["event"] == "pull_request"
                and run["repository"]["full_name"] == REPO
                and (not run["pull_requests"] or any(
                    pr["number"] == number for pr in run["pull_requests"]))
                and api(f"pulls/{number}")["state"] == "closed"):
            api(f"actions/artifacts/{int(item['id'])}", method="DELETE")


def retired_previews(pulls):
    # Concurrent pushes can replace pending close events. Also catch archives
    # uploaded after a close and older revisions of the same PR.
    opened = {pr["number"] for pr in pulls}
    retired = set()
    for item in items("actions/artifacts", "artifacts"):
        match = re.fullmatch(r"rattle-preview-([1-9]\d{0,8})", item["name"])
        if match and not item["expired"] and int(match[1]) not in opened:
            retired.add(int(match[1]))
    return sorted(retired)


def publish_needed(event, index):
    if event in ("push", "workflow_dispatch"):
        return True
    try:
        url = ROOT + "data/index.json?probe=" + str(time.time_ns())
        with urllib.request.urlopen(url, timeout=10) as response:
            return response.read(len(index) + 1) != index
    except (urllib.error.URLError, TimeoutError):
        return True


def main():
    if os.environ["GITHUB_REPOSITORY"] != REPO or os.environ["GITHUB_REF"] != "refs/heads/main":
        raise RuntimeError("run the publisher only on the main branch")
    mode = sys.argv[1]
    if mode == "collect":
        directory = Path(os.environ["RUNNER_TEMP"]) / "preview-data"
        pulls = list(items("pulls?state=open"))
        manifest = collect(directory, pulls)
        # A newer preview event can supersede a queued main push. Compare the
        # production inputs as well so those site changes are still published.
        index = json.dumps({"site": os.environ["SITE_KEY"], "previews": manifest},
                           sort_keys=True).encode()
        (directory / "index.json").write_bytes(index)
        directory = Path("../../docs/preview")
        viewer = {path.name: hashlib.sha256(path.read_bytes()).hexdigest()
                  for path in directory.iterdir() if path.is_file()}
        viewer["data/index.json"] = hashlib.sha256(index).hexdigest()
        retired = retired_previews(pulls)
        publish = publish_needed(os.environ["GITHUB_EVENT_NAME"], index)
        with open(os.environ["GITHUB_OUTPUT"], "a") as out:
            print("publish=" + str(publish).lower(), file=out)
            print("cleanup=" + json.dumps(retired), file=out)
            print("manifest=" + json.dumps(manifest), file=out)
            print("viewer=" + json.dumps(viewer), file=out)
    elif mode == "report":
        report(json.loads(os.environ["MANIFEST"]), json.loads(os.environ["VIEWER"]))
    elif mode == "cleanup":
        for number in json.loads(sys.argv[2]):
            cleanup(int(number))
    else:
        raise ValueError(mode)


if __name__ == "__main__":
    main()
