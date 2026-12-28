"""Reuse extended tests only. Always generate new reports from the installed archives."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

REPORTS = {"tolk": "verification-summary.json", "wasm": "wasm-summary.json"}
SUITES = {"tolk": ["snapshot"], "wasm": ["linked", "finite", "execution", "counter"]}
COMMON = ["antt", "rattle", "x86-model", "docs/install", ".github/workflows/release.yml",
          ".github/scripts/runner.sh", ".github/scripts/release_evidence.py"]


def source_key(kind):
    paths = COMMON + [f"tools/{kind}", f"spec/{kind}.spec.md", f".github/scripts/{kind}-package.sh"]
    if kind == "tolk":
        paths += [".github/scripts/tolk-tools.sh", "spec/tolk.accounting.spec.md", "MODULE.bazel",
                  ".bazelversion", ".bazelrc"]
    else:
        paths += [".github/scripts/wasm-check.sh", ".github/scripts/wasm-suite.sh"]
    return subprocess.check_output(["git", "ls-tree", "-z", "HEAD", "--", *paths])


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def key(kind, root, revision, compiler, sources, runtime):
    # Compare installed contents, not tar timestamps. Revision pins and the stage
    # inventory get verified on every build before omitting revision-only bytes.
    pin = revision + "\n"
    if (root / "REVISION").read_text() != pin:
        raise ValueError("Wrong installed revision")
    if kind == "wasm":
        if (root / "stage/REVISION").read_text() != pin or digest(root / "stage/compiler") != compiler:
            raise ValueError("Wrong WASM stage")
    files = []
    for path in sorted(root.rglob("*")):
        name = path.relative_to(root).as_posix()
        if path.is_symlink():
            raise ValueError(f"Unexpected link: {name}")
        if path.is_dir() or name == "REVISION":
            continue
        if kind == "wasm" and name in ("stage/REVISION", "stage/SHA256SUMS"):
            continue
        if kind == "tolk" and path.match("examples/*/verification/toolchain.lock.json"):
            lock = json.loads(path.read_text())
            if lock.pop("revision") != revision or lock["compiler"] != compiler:
                raise ValueError("Wrong installed Tolk lock")
            value = json.dumps(lock, sort_keys=True)
        else:
            value = digest(path)
        files.append((name, path.stat().st_mode & 0o777, value))
    payload = json.dumps([kind, SUITES[kind], compiler, runtime, files]).encode()
    return hashlib.sha256(sources + payload).hexdigest()


def fetch(repo, run, sha, dest):
    # prepare selected a successful main ancestor. Verify each signed report
    # independently before allowing it to supply an input key.
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(["gh", "run", "download", run, "-R", repo, "-n", "tolk", "-D", tmp],
                       check=True, timeout=180)
        for name in REPORTS.values():
            path = Path(tmp) / name
            subprocess.run(["gh", "attestation", "verify", str(path), "-R", repo,
                            "--signer-workflow", f"{repo}/.github/workflows/release.yml",
                            "--source-digest", sha, "--source-ref", "refs/heads/main",
                            "--deny-self-hosted-runners"], check=True, timeout=60)
            report = json.loads(path.read_bytes())
            if report["revision"] != sha or report["status"] != "pass" or report["skipped"] != []:
                raise ValueError("Incomplete prior report")
            (dest / name).write_bytes(path.read_bytes())


def decision(kind, fingerprint, revision, prior):
    if isinstance(prior, dict) and prior.get("key") == fingerprint and prior.get("suites") == SUITES[kind]:
        origin = prior.get("executedAt")
        if isinstance(origin, str) and re.fullmatch("[0-9a-f]{40}", origin):
            return "reuse", dict(key=fingerprint, suites=SUITES[kind], executedAt=origin)
    return "run", dict(key=fingerprint, suites=SUITES[kind], executedAt=revision)


def wasm_suites(action):
    if action == "reuse":
        return ["integration"]
    if action != "run":
        raise ValueError("Unknown WASM check mode")
    # The finite tests have complementary filters on two separate runners.
    return ["integration", *SUITES["wasm"], "orders"]


def join(record, folder, run, archive, require_full):
    fresh = record.get("run") == run
    if require_full and not fresh:
        raise ValueError("Full verification needs fresh WASM proofs")
    expected = wasm_suites("run" if fresh else "reuse")
    for suite in expected:
        if (folder / f"{suite}.ok").read_text() != f"{run} {archive}\n":
            raise ValueError(f"Wrong run or archive for {suite}")
    record["passed"] = expected


def main():
    if sys.argv[1] == "join":
        path = Path("candidate/wasm.json")
        record = json.loads(path.read_bytes())
        join(record, Path("passed"), os.environ["GITHUB_RUN_ID"], os.environ["DIGEST"],
             os.environ["REQUIRE_FULL"] == "true")
        path.write_text(json.dumps(record))
        return
    directory = Path(os.environ["RUNNER_TEMP"]) / "extended-checks"
    directory.mkdir(exist_ok=True)
    env = os.environ
    if sys.argv[1] == "fetch":
        try:
            fetch(env["GITHUB_REPOSITORY"], env["PRIOR_RUN"], env["PRIOR_SHA"], directory)
        except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
            print(f"Prior evidence unavailable, run unmatched suites locally ({error})")
        return
    kind, root, compiler = sys.argv[1:]
    revision = env["GITHUB_SHA"]
    runtime = [subprocess.check_output(["node", "--version"], text=True).strip(),
               env.get("RUNNER_ARCH"), env.get("ImageVersion")]
    fingerprint = key(kind, Path(root), revision, digest(Path(compiler)), source_key(kind), runtime)
    path = directory / REPORTS[kind]
    prior = json.loads(path.read_bytes()).get("extendedChecks") if path.exists() else None
    action, record = decision(kind, fingerprint, revision, prior)
    if action == "run":
        record["run"] = env["GITHUB_RUN_ID"]
    (directory / f"{kind}.json").write_text(json.dumps(record))
    origin = record["executedAt"]
    with open(env["GITHUB_STEP_SUMMARY"], "a") as summary:
        reason = "matched signed inputs" if action == "reuse" else (
            "inputs changed" if prior else "no matching signed report supplied")
        print(f"{kind} extended checks — {action} ({origin}), {reason}", file=summary)
    if kind == "wasm":
        with open(env["GITHUB_OUTPUT"], "a") as out:
            print("suites=" + json.dumps(wasm_suites(action)), file=out)
    print(action)


if __name__ == "__main__":
    main()
