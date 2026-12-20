"""Follow a private build from its public Release without exposing private logs."""

import os
import subprocess
import sys
import time

from select_build import api, select, trusted


def find_run(runs, repo, pin, title):
    for run in runs:
        if trusted(run, repo, pin) and run["display_title"] == title:
            return str(run["id"])
    return ""


def stage_status(stage, job):
    steps = job.get("steps", [])
    current = next((s["name"] for s in steps if s["status"] == "in_progress"), job["status"])
    done = any(s["name"] == stage and s["conclusion"] == "success" for s in steps)
    return current, done


def watch(stage):
    repo, pin, sha = (os.environ[key] for key in ("BUILDER", "PIN", "GITHUB_SHA"))
    title = (f"Rattle {sha} × {os.environ['WORKERS']} · Release "
             f"{os.environ['GITHUB_RUN_ID']}-{os.environ['GITHUB_RUN_ATTEMPT']}")
    base = f"repos/{repo}/actions"
    run_id = os.environ.get("BUILD_ID", "")
    if stage == "request":
        print(f"Waiting for the local service to accept {title}", flush=True)
        for _ in range(60):
            runs = api(f"{base}/workflows/build.yml/runs?event=workflow_dispatch&branch=main&per_page=30")
            run_id = find_run(runs["workflow_runs"], repo, pin, title)
            if run_id:
                print(f"Private build #{run_id} accepted", flush=True)
                with open(os.environ["GITHUB_OUTPUT"], "a") as out:
                    print(f"run_id={run_id}", file=out)
                    print(f"deadline={int(time.time()) + 300 * 60}", file=out)
                with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as out:
                    print(f"Private build #{run_id} for `{sha}` with {os.environ['WORKERS']} workers", file=out)
                return
            time.sleep(15)
        raise SystemExit("No response from the host within 15 minutes, check rattle-builder.timer")

    if not run_id.isdecimal():
        raise SystemExit("Missing private build ID")
    retries = 0
    while True:
        if stage != "upload" and time.time() >= int(os.environ["DEADLINE"]):
            print("Continuing the same build in the collection job before the hosted time limit")
            return
        try:
            run = api(f"{base}/runs/{run_id}")
            if not trusted(run, repo, pin) or run["display_title"] != title:
                raise SystemExit("Private workflow identity changed")
            jobs = api(f"{base}/runs/{run_id}/jobs")["jobs"]
            current, done = stage_status(stage, jobs[0]) if jobs else (run["status"], False)
            print(f"Build #{run_id}, attempt {run['run_attempt']}: {current}", flush=True)
            if run["status"] == "completed":
                if run["conclusion"] != "success":
                    raise SystemExit(f"Private build ended with {run['conclusion']}")
                if stage == "upload" and not select(repo, pin, sha, run_id):
                    raise SystemExit("Missing matching compiler artifact")
                return
            if done and stage != "upload":
                return
            retries = 0
        except subprocess.CalledProcessError:
            retries += 1
            if retries >= 4:
                raise
            print("Temporary error reading private build progress", flush=True)
        time.sleep(45)


if __name__ == "__main__":
    watch(sys.argv[1])
