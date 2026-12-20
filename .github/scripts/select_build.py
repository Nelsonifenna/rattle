"""Find a completed, pinned private build of the exact public commit."""

import json
import os
import re
import subprocess


def api(path):
    return json.loads(subprocess.check_output(["gh", "api", path]))


def trusted(run, repo, pin):
    return (run["repository"]["private"] and run["repository"]["full_name"] == repo
            and run["head_repository"]["id"] == run["repository"]["id"]
            and run["head_branch"] == "main" and run["head_sha"] == pin
            and run["path"] == ".github/workflows/build.yml" and run["event"] == "workflow_dispatch")


def select(repo, pin, revision, requested="", fetch=api):
    if not (re.fullmatch(r"[a-zA-Z0-9-]+/[a-zA-Z0-9_.-]+", repo)
            and re.fullmatch(r"[0-9a-f]{40}", pin)
            and re.fullmatch(r"[0-9a-f]{40}", revision)
            and re.fullmatch(r"(?:[1-9][0-9]*)?", requested)):
        raise ValueError("Invalid builder, revision or run ID")

    base = f"repos/{repo}/actions"
    name = f"compiler-{revision}"
    path = f"runs/{requested}/artifacts" if requested else "artifacts"
    artifacts = fetch(f"{base}/{path}?name={name}&per_page=100")["artifacts"]
    for artifact in sorted(artifacts, key=lambda a: a["id"], reverse=True):
        if artifact["name"] != name or artifact["expired"] or not artifact["size_in_bytes"]:
            continue
        run_id = requested or str(artifact["workflow_run"]["id"])
        run = fetch(f"{base}/runs/{run_id}")
        if (str(run["id"]) == run_id and trusted(run, repo, pin)
                and run["conclusion"] == "success"):
            return run_id
    return ""


if __name__ == "__main__":
    env = os.environ
    required = env["SOURCE"] == "private" or bool(env["RUN"])
    run = ""
    if env.get("GH_TOKEN") and env.get("BUILDER") and env.get("PIN"):
        try:
            run = select(env["BUILDER"], env["PIN"], env["GITHUB_SHA"], env["RUN"])
        except subprocess.CalledProcessError:
            if required:
                raise
            print("::warning::Private build lookup failed, building on GitHub")
    elif required:
        raise SystemExit("Configure the private-builder environment before requesting a VM")
    if env["RUN"] and not run:
        raise SystemExit("No matching private build for this commit and workflow pin")
    with open(env["GITHUB_OUTPUT"], "a") as output:
        print(f"run_id={run}", file=output)
    with open(env["GITHUB_STEP_SUMMARY"], "a") as summary:
        route = "Requesting a fresh private build" if required else "Building on GitHub"
        print(f"Reusing private build {run}" if run else route, file=summary)
