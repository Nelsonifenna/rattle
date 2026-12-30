"""Run one Nix build and summarize only events reported by Nix itself.

No cache hit is inferred from silence. Counters are intentionally based on
the Nix 2.34 internal-json activity protocol, and unavailable measurements are
reported as null.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import threading
import time


STORE_PATH = re.compile(
    r"/nix/store/[0123456789abcdfghijklmnpqrsvwxyz]{32}-[A-Za-z0-9+._?=-]+\Z"
)
DRV_PATH = re.compile(
    r"/nix/store/[0123456789abcdfghijklmnpqrsvwxyz]{32}-[A-Za-z0-9+._?=-]+\.drv\Z"
)
INTERNAL_PREFIX = b"@nix "
MAX_DIAGNOSTIC_BYTES = 64 * 1024


class NixBuildError(RuntimeError):
    """Nix failed or returned data that cannot prove a successful build."""

    def __init__(self, message: str, metrics: dict):
        super().__init__(message)
        self.metrics = metrics


def _nix_argv(args: list[str]) -> list[str]:
    if not isinstance(args, list) or not args or not all(isinstance(x, str) for x in args):
        raise TypeError("args must be a non-empty list of strings")
    try:
        build_at = args.index("build")
    except ValueError as exc:
        raise ValueError("args must invoke `nix build`") from exc
    if build_at != 1:
        raise ValueError("the command must be `nix build ...`")
    result = list(args)
    if "--json" not in result[2:]:
        raise ValueError("`nix build` must use --json")
    for i, value in enumerate(result[2:], start=2):
        if value == "--log-format" or value.startswith("--log-format="):
            if value == "--log-format":
                if i + 1 >= len(result) or result[i + 1] != "internal-json":
                    raise ValueError("Nix logging must use internal-json")
            elif value != "--log-format=internal-json":
                raise ValueError("Nix logging must use internal-json")
            return result
    result[2:2] = ["--log-format", "internal-json"]
    return result


def _safe_line(raw: bytes) -> str:
    # Prefix every retained line. GitHub only interprets workflow commands at
    # the beginning of a log line. Nix output is data, never a command.
    text = raw.decode("utf-8", errors="replace").rstrip("\r\n")
    text = "".join(c if c >= " " or c == "\t" else " " for c in text)
    return "[nix] " + text


def _parse_internal(line: bytes) -> dict | None:
    if not line.startswith(INTERNAL_PREFIX):
        return None
    event = json.loads(line[len(INTERNAL_PREFIX):])
    if not isinstance(event, dict) or event.get("action") not in {"start", "stop", "result", "msg"}:
        raise ValueError("unsupported internal-json event")
    return event


def _validate_build_json(raw: bytes) -> list[dict]:
    try:
        data = json.loads(raw)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError(f"Nix --json output is invalid: {exc}") from exc
    if not isinstance(data, list) or not data:
        raise ValueError("Nix --json output must contain at least one built target")
    seen = set()
    for item in data:
        if not isinstance(item, dict) or not isinstance(item.get("drvPath"), str):
            raise ValueError("Nix --json output has an invalid derivation record")
        drv = item["drvPath"]
        if not DRV_PATH.fullmatch(drv) or drv in seen:
            raise ValueError("Nix --json output has an invalid or duplicate drvPath")
        seen.add(drv)
        outputs = item.get("outputs")
        if not isinstance(outputs, dict) or not outputs:
            raise ValueError(f"Nix returned no output paths for {drv}")
        if any(not isinstance(path, str) or not STORE_PATH.fullmatch(path)
               for path in outputs.values()):
            raise ValueError(f"Nix returned an invalid output path for {drv}")
    return data


def run_build(args: list[str], env: dict | None = None) -> tuple[str, dict]:
    """Run argv as ``nix build`` and return stdout plus measured metrics.

    Raises :class:`NixBuildError` on a non-zero status, malformed internal
    event, or invalid/empty `--json` result. The exception includes the same
    metrics dictionary returned on success, including a prefixed diagnostic
    excerpt that cannot execute GitHub Actions workflow commands.
    """
    argv = _nix_argv(args)
    started = time.monotonic()
    counts = {
        "durationMs": None,
        "exitCode": None,
        "derivationCount": 0,
        "internalJsonEvents": 0,
        "buildActivityStarts": 0,
        "localBuildEvents": 0,
        "substitutePathEvents": 0,
        "substituteAttempts": 0,
        "fileTransferEvents": 0,
        "copiedNarBytes": None,
        "downloadedBytes": None,
        "drvActionPathsObserved": 0,
        "repeatedDrvActions": None,
        "stderrExcerpt": "",
    }
    diagnostics: list[bytes] = []
    diagnostic_size = 0
    stdout_chunks: list[bytes] = []
    activity_ids: dict[int, int] = {}
    drv_activity_counts: dict[str, int] = {}
    build_fields_observed = True
    local_build_fields_observed = True
    local_build_count = 0
    nar_bytes: dict[int, int] = {}
    file_bytes: dict[int, int] = {}
    malformed: str | None = None

    child_env = None if env is None else {str(k): str(v) for k, v in env.items()}
    try:
        process = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                   stderr=subprocess.PIPE, env=child_env, shell=False)
    except OSError as exc:
        counts["durationMs"] = int((time.monotonic() - started) * 1000)
        counts["stderrExcerpt"] = _safe_line(str(exc).encode())
        raise NixBuildError(f"Could not start Nix: {exc}", counts) from exc

    def read_stdout() -> None:
        assert process.stdout is not None
        while chunk := process.stdout.read(64 * 1024):
            stdout_chunks.append(chunk)

    stdout_thread = threading.Thread(target=read_stdout, name="nix-json-reader", daemon=True)
    stdout_thread.start()
    assert process.stderr is not None
    for line in iter(process.stderr.readline, b""):
        if len(line) > MAX_DIAGNOSTIC_BYTES:
            line = line[-MAX_DIAGNOSTIC_BYTES:]
        diagnostic_size += len(line)
        diagnostics.append(line)
        while diagnostic_size > MAX_DIAGNOSTIC_BYTES and diagnostics:
            diagnostic_size -= len(diagnostics.pop(0))
        try:
            event = _parse_internal(line)
        except (ValueError, json.JSONDecodeError) as exc:
            if line.startswith(INTERNAL_PREFIX):
                malformed = f"Nix emitted malformed internal-json: {exc}"
            continue
        if event is None:
            continue
        counts["internalJsonEvents"] += 1
        action = event["action"]
        event_type = event.get("type")
        event_id = event.get("id")
        if action == "start" and type(event_id) is int:
            activity_ids[event_id] = event_type if type(event_type) is int else -1
            fields = event.get("fields")
            if event_type == 105:  # Nix ActivityType::Build (2.34.8).
                counts["buildActivityStarts"] += 1
                if (not isinstance(fields, list) or len(fields) < 2 or
                        not isinstance(fields[0], str) or not isinstance(fields[1], str)):
                    build_fields_observed = False
                    local_build_fields_observed = False
                else:
                    drv = fields[0]
                    if DRV_PATH.fullmatch(drv):
                        drv_activity_counts[drv] = drv_activity_counts.get(drv, 0) + 1
                    else:
                        build_fields_observed = False
                    if fields[1] == "":
                        local_build_count += 1
            elif event_type == 100:  # actCopyPath, including local store copies
                counts["substitutePathEvents"] += 1
            elif event_type == 108:  # Nix ActivityType::Substitute (2.34.8).
                counts["substituteAttempts"] += 1
            elif event_type == 101:  # actFileTransfer
                counts["fileTransferEvents"] += 1
        elif action == "result" and type(event_id) is int:
            fields = event.get("fields")
            parent_type = activity_ids.get(event_id)
            result_type = event.get("type")
            if parent_type in (100, 101) and result_type == 105 and isinstance(fields, list) and fields:
                # resProgress is cumulative per activity. actCopyPath counts
                # uncompressed NAR bytes. actFileTransfer counts file payloads
                # including cache metadata. A local substitution can lack these.
                if type(fields[0]) is int and fields[0] >= 0:
                    progress = nar_bytes if parent_type == 100 else file_bytes
                    progress[event_id] = fields[0]

    exit_code = process.wait()
    stdout_thread.join()
    process.stdout.close()
    process.stderr.close()
    raw_stdout = b"".join(stdout_chunks)
    counts["durationMs"] = int((time.monotonic() - started) * 1000)
    counts["exitCode"] = exit_code
    build_events = sum(drv_activity_counts.values())
    counts["localBuildEvents"] = (
        local_build_count
        if counts["buildActivityStarts"] > 0 and local_build_fields_observed
        else None
    )
    # Do not present a partial total when an activity reported no byte progress.
    if nar_bytes and len(nar_bytes) == counts["substitutePathEvents"]:
        counts["copiedNarBytes"] = sum(nar_bytes.values())
    if file_bytes and len(file_bytes) == counts["fileTransferEvents"]:
        counts["downloadedBytes"] = sum(file_bytes.values())
    counts["drvActionPathsObserved"] = len(drv_activity_counts)
    if (counts["buildActivityStarts"] > 0 and build_fields_observed and
            build_events == counts["buildActivityStarts"]):
        counts["repeatedDrvActions"] = sum(n - 1 for n in drv_activity_counts.values())
    counts["stderrExcerpt"] = "\n".join(_safe_line(line) for line in diagnostics)

    if exit_code != 0:
        raise NixBuildError(f"Nix build exited with status {exit_code}", counts)
    if malformed:
        raise NixBuildError(malformed, counts)
    try:
        built = _validate_build_json(raw_stdout)
    except ValueError as exc:
        raise NixBuildError(str(exc), counts) from exc
    counts["derivationCount"] = len(built)
    return raw_stdout.decode("utf-8"), counts
