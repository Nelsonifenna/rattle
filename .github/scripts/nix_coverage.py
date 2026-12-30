#!/usr/bin/env python3
"""Fail closed when changed files have no Nix verification owner.

Usage: nix_coverage.py BASE HEAD GRAPH.json [--repo PATH] [--nix-store PATH]

GRAPH.json is the combined graph exported by the protected flake evaluator:
{
  "storeDir": "/nix/store",
  "base": {"checks": {"id": "/nix/store/...drv"}, "native": {}},
  "head": {"checks": {"id": "/nix/store/...drv"}, "native": {}},
  "dispositions": {"path": {"owner": "...", "reason": "..."}}
}
Both graphs are required to demonstrate that a changed file invalidated a
real consumer. Equal derivation IDs cannot serve as coverage for a changed blob.

Only changed paths are read from each recursive Nix source closure. Projection
owners are reported with Git executable and symlink modes. Unmaterialized
external fetches are skipped. A repository projection that cannot be found in
the active store leaves its changed paths uncovered and fails the audit.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import stat
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
from dataclasses import dataclass
from typing import Any, Iterator


class CoverageError(Exception):
    pass


@dataclass(frozen=True)
class Change:
    status: str
    old_path: str | None
    new_path: str | None
    old_mode: str | None
    new_mode: str | None


def run(args: list[str], cwd: Path, *, check: bool = True) -> bytes:
    result = subprocess.run(args, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if check and result.returncode:
        message = result.stderr.decode("utf-8", "replace").strip()
        raise CoverageError(f"command failed ({result.returncode}): {args!r}: {message}")
    return result.stdout


def parse_raw_diff(data: bytes) -> list[Change]:
    """Parse git diff --raw -z with renames disabled, including file modes."""
    fields = data.split(b"\0")
    if fields and fields[-1] == b"":
        fields.pop()
    changes: list[Change] = []
    i = 0
    while i < len(fields):
        meta = fields[i]
        i += 1
        match = re.fullmatch(rb":([0-7]{6}) ([0-7]{6}) [0-9a-f]{1,64} [0-9a-f]{1,64} ([A-Z])", meta)
        if not match or i >= len(fields):
            raise CoverageError(f"malformed NUL-delimited raw diff record {meta!r}")
        status = match.group(3).decode("ascii")
        path = fields[i].decode("utf-8", "surrogateescape")
        i += 1
        old_mode, new_mode = (m.decode("ascii") for m in match.group(1, 2))
        if status == "A":
            changes.append(Change(status, None, path, None, new_mode))
        elif status == "D":
            changes.append(Change(status, path, None, old_mode, None))
        elif status in {"M", "T"}:
            changes.append(Change(status, path, path, old_mode, new_mode))
        else:
            raise CoverageError(f"unsupported diff status {status!r} for {path!r}")
    return changes


def safe_repo_path(value: Any) -> str:
    if not isinstance(value, str) or not value or "\0" in value:
        raise CoverageError(f"invalid repository path {value!r}")
    path = PurePosixPath(value)
    if path.is_absolute() or any(part in {"", ".", ".."} for part in path.parts):
        raise CoverageError(f"unsafe repository path {value!r}")
    return path.as_posix()


def load_graph(path: Path) -> tuple[dict[str, dict[str, str]], dict[str, Any], str]:
    try:
        raw = json.loads(path.read_text())
    except (OSError, json.JSONDecodeError) as exc:
        raise CoverageError(f"cannot read graph JSON {path}: {exc}") from exc
    if not isinstance(raw, dict):
        raise CoverageError("graph JSON must be an object")
    dispositions = raw.get("dispositions", {})
    store_dir = raw.get("storeDir", "/nix/store")
    if not isinstance(store_dir, str) or not store_dir.startswith("/"):
        raise CoverageError("graph storeDir must be an absolute path")
    if not isinstance(dispositions, dict):
        raise CoverageError("graph dispositions must be an object")
    for path_name, disposition in dispositions.items():
        safe_repo_path(path_name)
        if not isinstance(disposition, dict) or not all(
            isinstance(disposition.get(key), str) and disposition[key].strip()
            for key in ("owner", "reason")
        ):
            raise CoverageError(f"disposition for {path_name!r} requires nonempty owner and reason")

    def graph(value: Any, label: str) -> dict[str, dict[str, str]]:
        if not isinstance(value, dict):
            raise CoverageError(f"{label} graph must be an object")
        combined: dict[str, dict[str, str]] = {}
        for family in ("checks", "native"):
            targets = value.get(family)
            if not isinstance(targets, dict):
                raise CoverageError(f"{label}.{family} must be an object")
            if not targets:
                raise CoverageError(f"{label}.{family} is empty")
            for target, drv in targets.items():
                if not isinstance(target, str) or not target or not isinstance(drv, str):
                    raise CoverageError(f"invalid {label}.{family} target {target!r}")
                if not drv.startswith("/") or not drv.endswith(".drv"):
                    raise CoverageError(f"{label} target {target!r} has invalid derivation path {drv!r}")
                combined[f"{family}.{target}"] = {"drv": drv}
        return combined

    if "base" in raw or "head" in raw:
        if not isinstance(raw.get("base"), dict) or not isinstance(raw.get("head"), dict):
            raise CoverageError("graph must include both base and head graphs")
        return ({"base": graph(raw["base"], "base"),
                 "head": graph(raw["head"], "head")}, dispositions, store_dir)
    flat = graph(raw, "graph")
    return {"base": flat, "head": flat}, dispositions, store_dir


def derivation_sources(targets: dict[str, str], nix_store: str, cwd: Path,
                       store_dir: str) -> Iterator[tuple[str, set[Path]]]:
    """Yield each target's realized requisite paths without decoding drv JSON.

    ``nix-store -q --requisites`` reports the transitive inputs of a drv. In
    particular, do not add ``--include-outputs``: output closures can contain
    unrelated files that are not inputs to the target. Query one root at a
    time to keep target ownership while avoiding the full recursive JSON graph
    emitted by ``nix derivation show --recursive``.
    """
    if not targets:
        raise CoverageError("derivation graph has no roots")
    unavailable: set[str] = set()
    for target, root_drv in targets.items():
        output = run([nix_store, "-q", "--requisites", root_drv], cwd)
        sources: set[Path] = set()
        for line in output.splitlines():
            try:
                logical_path = line.decode("utf-8", "surrogateescape")
                parsed = Path(logical_path)
            except (UnicodeDecodeError, ValueError) as exc:
                raise CoverageError(f"nix-store returned invalid requisite path {line!r}") from exc
            if not parsed.is_absolute() or parsed.name in {"", ".", ".."}:
                raise CoverageError(f"nix-store returned invalid requisite path {logical_path!r}")
            store_path = parsed
            logical_store = Path("/nix/store")
            if store_dir != str(logical_store) and parsed.parent == logical_store:
                store_path = Path(store_dir) / parsed.name
            if not (store_path.exists() or store_path.is_symlink()):
                # External inputs can be in the store database but not realized.
                unavailable.add(str(store_path))
                continue
            # Derivation records are requisite paths too, but cannot be source
            # projections. Excluding them also avoids reading their metadata.
            if not store_path.name.endswith(".drv"):
                sources.add(store_path)
        yield target, sources
    if unavailable:
        print(f"nix-coverage: {len(unavailable)} external source inputs are not realized locally",
              file=sys.stderr)


def projected_paths(sources: set[Path], repo: Path,
                    tracked: dict[str, tuple[str, str]],
                    candidates: set[str], object_format: str) -> dict[str, set[str]]:
    """Map source projections back to tracked paths using Git blob identity.

    Nix stores are immutable and may remove executable bits in representations
    made by non-fileset builders. Content match is necessary here; Git mode is
    checked independently against the source path when available.
    """
    projected: dict[str, set[str]] = {}
    for source in sources:
        if source.is_file() or source.is_symlink():
            rel_candidates = {rel for rel in candidates if rel == source.name}
            roots = [(rel, source) for rel in rel_candidates]
        elif source.is_dir():
            roots = [(rel, source.joinpath(*PurePosixPath(rel).parts)) for rel in candidates]
        else:
            raise CoverageError(f"unsupported source projection type {source}")
        for rel, item in roots:
            entry = tracked.get(rel)
            if entry is None or not (item.exists() or item.is_symlink()):
                continue
            mode, blob_oid = entry
            # Do not let a projection traverse through a symlink outside its
            # declared root. A final symlink is itself an input and is hashed.
            if source.is_dir() and len(PurePosixPath(rel).parts) > 1:
                root_real = source.resolve()
                parent = item.parent.resolve()
                if parent != root_real and root_real not in parent.parents:
                    raise CoverageError(f"projected input escapes source root: {rel}")
                if item.is_symlink():
                    link_target = item.resolve(strict=False)
                    if link_target != root_real and root_real not in link_target.parents:
                        raise CoverageError(f"projected symlink escapes source root: {rel}")
            if source_git_blob(item, object_format) == blob_oid:
                projected.setdefault(rel, set()).add(source_git_mode(item))
    return projected


def tracked_paths(repo: Path, git_tree: str) -> dict[str, tuple[str, str]]:
    """Read one tree's Git modes and blob IDs for projection checks."""
    tracked_raw = run(["git", "ls-tree", "-r", "-z", "--full-tree", git_tree], repo)
    tracked: dict[str, tuple[str, str]] = {}
    for record in tracked_raw.split(b"\0"):
        if not record:
            continue
        meta, path_b = record.split(b"\t", 1)
        mode, kind, oid = meta.decode("ascii").split(" ", 2)
        if kind != "blob":
            continue
        path = path_b.decode("utf-8", "surrogateescape")
        tracked[path] = (mode, oid)
    return tracked


def git_object_format(repo: Path) -> str:
    result = run(["git", "rev-parse", "--show-object-format"], repo)
    object_format = result.decode("ascii").strip()
    if object_format not in {"sha1", "sha256"}:
        raise CoverageError(f"unsupported Git object format {object_format!r}")
    return object_format


def source_git_blob(path: Path, object_format: str) -> str:
    """Compute Git's blob ID without starting one Git process per source file."""
    if path.is_symlink():
        data = os.fsencode(os.readlink(path))
    elif path.is_file():
        data = path.read_bytes()
    else:
        return ""
    digest = hashlib.new(object_format)
    digest.update(f"blob {len(data)}\0".encode("ascii"))
    digest.update(data)
    return digest.hexdigest()


def source_git_mode(path: Path) -> str:
    if path.is_symlink():
        return "120000"
    return "100755" if path.stat().st_mode & stat.S_IXUSR else "100644"


def changed_sides(repo: Path, base: str, head: str) -> list[Change]:
    raw = run(["git", "diff", "--no-renames", "--raw", "-z", base, head, "--"], repo)
    return parse_raw_diff(raw)


def audit(repo: Path, base: str, head: str, graphs: dict[str, dict[str, str]],
          dispositions: dict[str, Any], nix_store: str,
          store_dir: str) -> tuple[list[Change], dict[str, dict[str, set[str]]]]:
    changes = changed_sides(repo, base, head)
    projected_by_side: dict[str, dict[str, set[str]]] = {"base": {}, "head": {}}
    for side, tree in (("base", base), ("head", head)):
        side_changes = {path_name for change in changes for path_name in
                        ((change.old_path,) if side == "base" else (change.new_path,))
                        if path_name is not None}
        if not side_changes:
            continue
        tracked = tracked_paths(repo, tree)
        object_format = git_object_format(repo)
        # A changed blob or Git mode must change its owner's derivation.
        # Inspect only invalidated roots, even on a runner with an empty store.
        other = graphs["head" if side == "base" else "base"]
        targets = {key: item["drv"] for key, item in graphs[side].items()
                   if other.get(key) != item}
        if not targets:
            continue
        for owner, sources in derivation_sources(targets, nix_store, repo, store_dir):
            for path_name, modes in projected_paths(
                sources, repo, tracked, side_changes, object_format
            ).items():
                projected_by_side[side].setdefault(path_name, set()).update(
                    f"{owner}[{mode}]" for mode in modes
                )
    uncovered: list[str] = []
    for change in changes:
        for side, path_name in (("base", change.old_path), ("head", change.new_path)):
            if path_name is None:
                continue
            if path_name in projected_by_side[side]:
                expected_mode = change.old_mode if side == "base" else change.new_mode
                if any(owner.endswith(f"[{expected_mode}]") for owner in projected_by_side[side][path_name]):
                    continue
                uncovered.append(f"{side}:{path_name} (projected mode does not match Git mode {expected_mode})")
                continue
            if path_name in dispositions:
                continue
            mode = change.old_mode if side == "base" else change.new_mode
            suffix = " (executable)" if mode == "100755" else ""
            uncovered.append(f"{side}:{path_name}{suffix}")
    if uncovered:
        raise CoverageError("changed paths have no Nix input projection or explicit disposition:\n  " +
                            "\n  ".join(sorted(set(uncovered))))
    return changes, projected_by_side


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base", help="Git base commit")
    parser.add_argument("head", help="Git tested commit")
    parser.add_argument("graph", type=Path, help="JSON from nix eval .#ciGraph")
    parser.add_argument("--repo", type=Path, default=Path.cwd())
    parser.add_argument("--nix-store", default="nix-store",
                        help="nix-store executable used to query derivation requisites")
    parser.add_argument("--store-dir", help="physical store directory for logical /nix/store paths")
    args = parser.parse_args(argv)
    try:
        graphs, dispositions, store_dir = load_graph(args.graph)
        if args.store_dir:
            if not args.store_dir.startswith("/"):
                raise CoverageError("--store-dir must be absolute")
            store_dir = args.store_dir
        changes, projected = audit(args.repo.resolve(), args.base, args.head,
                                   graphs, dispositions, args.nix_store, store_dir)
    except CoverageError as exc:
        print(f"nix-coverage: ERROR: {exc}", file=sys.stderr)
        return 2
    for change in changes:
        paths = ", ".join(p for p in (change.old_path, change.new_path) if p is not None)
        modes = ""
        if change.old_mode != change.new_mode:
            modes = f" modes={change.old_mode}->{change.new_mode}"
        sides = []
        for side, path_name in (("base", change.old_path), ("head", change.new_path)):
            if path_name is None:
                continue
            if path_name in projected[side]:
                owners = sorted(owner.rsplit("[", 1)[0] for owner in projected[side][path_name]
                                if owner.endswith(f"[{change.old_mode if side == 'base' else change.new_mode}]"))
                sides.append(f"{side}=projected({', '.join(owners)})")
            else:
                d = dispositions[path_name]
                sides.append(f"{side}=disposition({d['owner']})")
        print(f"{change.status} {paths}{modes}: {', '.join(sides)}")
    print(f"Nix input coverage verified for {len(changes)} changed paths")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except CoverageError as exc:
        print(f"nix-coverage: ERROR: {exc}", file=sys.stderr)
        raise SystemExit(2)
