#!/usr/bin/python3
"""Dispatch a reviewed main build or service the private queue after login."""

import argparse
import json
from pathlib import Path
import re
import socket
import subprocess
import sys

CONFIG = json.loads((Path(__file__).resolve().parent / "builder.json").read_text())
OWNER = CONFIG["owner"]
BUILDER = OWNER + "/rattle-builder"
PIN = CONFIG["pin"]
PUBLIC = "ever-guild/rattle"
RELEASE = f"repos/{PUBLIC}/actions"
BOOT = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
STATE = Path.home() / ".local/state/rattle-builder/active.json"
BASE = f"repos/{BUILDER}/actions"
GH = "/usr/bin/gh"


def api(path, post=False):
    args = [GH, "api", path]
    if post:
        args += ["--method", "POST"]
    data = subprocess.check_output(args, timeout=40)
    return json.loads(data) if data.strip() else None


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def parse(run):
    match = re.fullmatch(r"Rattle ([0-9a-f]{40}) × ([57]) · Release ([1-9][0-9]*)-([1-9][0-9]*)", run["display_title"])
    require(match and run["head_sha"] == PIN and run["head_branch"] == "main"
            and run["path"] == ".github/workflows/build.yml" and run["event"] == "workflow_dispatch"
            and run["actor"]["login"] == run["triggering_actor"]["login"] == OWNER
            and run["repository"]["private"] and run["repository"]["full_name"] == BUILDER
            and run["head_repository"]["id"] == run["repository"]["id"] == CONFIG["id"],
            "Refusing an untrusted build")
    return match.group(1), int(match.group(2)), match.group(3), match.group(4)


def save(data):
    STATE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    temp = STATE.with_suffix(".tmp")
    temp.write_text(json.dumps(data) + "\n")
    temp.replace(STATE)


def trusted(sha):
    require(api("user")["login"] == OWNER, "Select the builder owner in GitHub CLI")
    repo = api(f"repos/{BUILDER}")
    require(repo["private"] and repo["id"] == CONFIG["id"] and repo["permissions"]["admin"],
            "Private repository access changed")
    require(api(f"repos/{BUILDER}/commits/main")["sha"] == PIN, "Review the builder workflow pin")
    require(api(f"{BASE}/workflows")["total_count"] == 1, "Unexpected private workflows")
    require(api(f"repos/{PUBLIC}/commits/main")["sha"] == sha, "Review the new main commit before building")


def online():
    return any(r["status"] == "online" for r in api(f"{BASE}/runners")["runners"])


def approved(run):
    return (run["status"] == "in_progress" and run["event"] == "workflow_dispatch"
            and run["path"] == ".github/workflows/release.yml" and run["head_branch"] == "main"
            and run["repository"]["full_name"] == PUBLIC
            and run["repository"]["id"] == run["head_repository"]["id"] == 1503808732
            and run["actor"]["login"] == run["triggering_actor"]["login"] == OWNER)


def active_parent(run):
    sha, _, parent, attempt = parse(run)
    release = api(f"{RELEASE}/runs/{parent}")
    return approved(release) and release["head_sha"] == sha and str(release["run_attempt"]) == attempt


def request():
    runs = api(f"{RELEASE}/workflows/release.yml/runs?branch=main&event=workflow_dispatch&status=in_progress")
    for run in runs["workflow_runs"]:
        if not approved(run):
            continue
        jobs = api(f"{RELEASE}/runs/{run['id']}/jobs")["jobs"]
        for job in jobs:
            match = re.fullmatch(r"Compiler source · ([57]) workers", job["name"])
            if not match or not any(step["name"] == "Request private VM" and
                                    step["status"] == "in_progress" for step in job["steps"]):
                continue
            sha, workers = run["head_sha"], match.group(1)
            key = f"{run['id']}-{run['run_attempt']}"
            trusted(sha)
            recent = api(f"{BASE}/workflows/build.yml/runs?per_page=30")["workflow_runs"]
            if any(r["display_title"].endswith(f" · Release {key}") for r in recent):
                return
            subprocess.run([GH, "workflow", "run", "build.yml", "-R", BUILDER, "--ref", "main",
                            "-f", f"revision={sha}", "-f", f"jobs={workers}", "-f", f"release={key}"],
                           check=True, timeout=60)
            return


def recover(state, run):
    sha, _, _, _ = parse(run)
    if run["run_attempt"] != state["attempt"]:
        STATE.unlink()
        return False
    if run["status"] == "queued":
        return False
    if state["boot"] != BOOT and not active_parent(run):
        STATE.unlink()
        return True
    if state["boot"] != BOOT and run["status"] == "in_progress":
        if online():
            return True
        trusted(sha)
        if not state.get("recovering"):
            state["recovering"] = True
            save(state)
            print("Cancelling the disconnected attempt from the previous boot", flush=True)
            api(f"{BASE}/runs/{run['id']}/cancel", post=True)
        return True
    if run["status"] != "completed":
        return True
    interrupted = (run["conclusion"] in ("failure", "timed_out", "stale")
                   or (state.get("recovering") and run["conclusion"] == "cancelled"))
    if state["boot"] != BOOT and interrupted:
        trusted(sha)
        require(not online(), "Waiting for existing runner to disconnect")
        print(f"Restarting interrupted build {run['id']} from scratch", flush=True)
        api(f"{BASE}/runs/{run['id']}/rerun", post=True)
    STATE.unlink()
    return False


def serve():
    if STATE.exists():
        state = json.loads(STATE.read_text())
        previous = api(f"{BASE}/runs/{int(state['id'])}")
        if recover(state, previous):
            return
    queued = api(f"{BASE}/runs?status=queued&per_page=5")
    if not queued["total_count"]:
        request()
        return
    require(queued["total_count"] == 1, "Resolve concurrent queued jobs before starting a VM")
    run = queued["workflow_runs"][0]
    sha, jobs, _, _ = parse(run)
    require(active_parent(run), "No matching public Release in progress")
    if online():
        return
    available = int(re.search(r"MemAvailable:\s+(\d+)", Path("/proc/meminfo").read_text())[1])
    limit = 38 if jobs == 5 else 46
    if available < limit * 1024**2:
        print(f"Waiting for {limit} GiB of available RAM")
        return
    trusted(sha)
    token = api(f"{BASE}/runners/registration-token", post=True)["token"]
    with socket.socket(socket.AF_UNIX) as vm:
        vm.settimeout(45)
        vm.connect("/run/rattle-vm.sock")
        vm.sendall(f"{jobs} {token}\n".encode())
        del token
        with vm.makefile("rb") as stream:
            require(stream.readline() == b"READY\n", "VM startup refused, check the system journal")
            save({"id": run["id"], "attempt": run["run_attempt"], "boot": BOOT})
            print(f"Starting build {run['id']} for {sha} with {jobs} vCPUs", flush=True)
            vm.settimeout(90)
            wait = subprocess.Popen(["/usr/bin/systemd-inhibit", "--what=sleep",
                                     "--why=Rattle build", "/usr/bin/cat"], stdin=subprocess.PIPE)
            try:
                while True:
                    try:
                        require(vm.recv(16).strip() == b"DONE", "VM exited unexpectedly")
                        break
                    except TimeoutError:
                        try:
                            if not active_parent(run):
                                current = api(f"{BASE}/runs/{run['id']}")
                                if current["status"] != "completed":
                                    api(f"{BASE}/runs/{run['id']}/cancel", post=True)
                                break
                        except (subprocess.SubprocessError, OSError):
                            print("Cannot check public Release status yet", flush=True)
            finally:
                wait.stdin.close()
                wait.wait(timeout=15)


def launch(jobs):
    sha = api(f"repos/{PUBLIC}/commits/main")["sha"]
    trusted(sha)
    subprocess.run(["systemctl", "--user", "is-active", "--quiet", "rattle-builder.timer"], check=True)
    require(not online() and not api(f"{BASE}/runs?status=queued")["total_count"]
            and not api(f"{BASE}/runs?status=in_progress")["total_count"], "A build is already active")
    subprocess.run([GH, "workflow", "run", "release.yml", "-R", PUBLIC, "--ref", "main",
                    "-f", "channel=build", "-f", "source=private", "-f", f"workers={jobs}"], check=True)
    subprocess.run(["systemctl", "--user", "start", "--no-block", "rattle-builder.service"], check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("jobs", nargs="?", choices=[5, 7], default=5, type=int)
    parser.add_argument("--serve", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    try:
        serve() if args.serve else launch(args.jobs)
    except (RuntimeError, OSError, subprocess.SubprocessError) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
