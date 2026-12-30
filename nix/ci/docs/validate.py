#!/usr/bin/env python3
"""Check WC specification links, evidence references, and skill examples."""
from __future__ import annotations

import html
import json
import posixpath
import re
import subprocess
import sys
import unicodedata
from pathlib import Path
from urllib.parse import unquote, urlsplit

TICK = chr(96)
FENCE = re.compile(r"^\s*(?:" + re.escape(TICK) + r"{3,}|~{3,})")
HEADING = re.compile(r"^ {0,3}(#{1,6})[ \t]+(.+?)\s*#*\s*$")
INLINE_LINK = re.compile(r"!?\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))[^)]*\)")
REFERENCE_DEF = re.compile(r"^\s*\[([^]]+)\]:\s*<?([^\s>]+)>?")
REFERENCE_USE = re.compile(r"!?\[([^]]+)\]\[([^]]*)\]")
HTML_TARGET = re.compile(r"""\b(?:href|src)\s*=\s*["']([^"']+)["']""", re.I)
ANCHOR = re.compile(r"""<(?:a|span)\b[^>]*\b(?:id|name)\s*=\s*["']([^"']+)["']""", re.I)


def strip_fences(source: str) -> str:
    lines = []
    fence_char = None
    fence_size = 0
    for line in source.splitlines():
        match = FENCE.match(line)
        if match:
            marker = match.group().lstrip()
            char = marker[0]
            size = len(marker) - len(marker.lstrip(char))
            if fence_char is None:
                fence_char, fence_size = char, size
            elif char == fence_char and size >= fence_size:
                fence_char, fence_size = None, 0
            lines.append("")
        elif fence_char is None:
            lines.append(line)
        else:
            lines.append("")
    return "\n".join(lines)


def heading_slug(text: str) -> str:
    text = re.sub(r"!?\[([^]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"<[^>]*>", "", text)
    text = text.replace(TICK, "")
    text = html.unescape(text).lower().strip()
    out = []
    for char in text:
        category = unicodedata.category(char)
        if char.isspace():
            out.append("-")
        elif category[0] in "LN" or char == "-":
            out.append(char)
    return re.sub(r"-+", "-", "".join(out)).strip("-")


def anchors_for(source: str) -> set[str]:
    anchors = set()
    counts = {}
    for line in strip_fences(source).splitlines():
        anchors.update(unquote(item) for item in ANCHOR.findall(line))
        match = HEADING.match(line)
        if match:
            slug = heading_slug(match.group(2))
            if slug:
                count = counts.get(slug, 0)
                anchors.add(slug if count == 0 else f"{slug}-{count}")
                counts[slug] = count + 1
    return anchors


def links_for(source: str) -> list[str]:
    visible = strip_fences(source)
    definitions = {}
    for line in visible.splitlines():
        match = REFERENCE_DEF.match(line)
        if match:
            definitions[match.group(1).strip().lower()] = match.group(2)
    result = [left or right for left, right in INLINE_LINK.findall(visible)]
    for label, ref in REFERENCE_USE.findall(visible):
        key = (ref or label).strip().lower()
        if key in definitions:
            result.append(definitions[key])
    result.extend(HTML_TARGET.findall(visible))
    return result


def resolve_links(root: Path, sources: list[Path], tracked: set[str]) -> list[str]:
    errors = []
    root = root.resolve()
    for path in sources:
        rel = path.relative_to(root)
        source = strip_fences(path.read_text(encoding="utf-8"))
        definitions = {match.group(1).strip().lower() for line in source.splitlines()
                       if (match := REFERENCE_DEF.match(line))}
        for label, ref in REFERENCE_USE.findall(source):
            key = (ref or label).strip().lower()
            if key not in definitions:
                errors.append(f"{rel}: unresolved Markdown reference [{key}]")
        for raw in links_for(source):
            parsed = urlsplit(html.unescape(raw.strip()))
            if parsed.scheme or parsed.netloc or raw.startswith("//"):
                continue
            target_path = unquote(parsed.path)
            if target_path.startswith("/"):
                name = posixpath.normpath(target_path.lstrip("/"))
            elif target_path:
                name = posixpath.normpath(posixpath.join(rel.parent.as_posix(), target_path))
            else:
                name = rel.as_posix()
            if name == ".":
                name = rel.as_posix()
            if name.startswith("../") or name == "..":
                errors.append(f"{rel}: link escapes repository: {raw}")
                continue
            target = root / name
            fragment = unquote(parsed.fragment)
            is_directory = name + "/" in tracked or any(item.startswith(name + "/") for item in tracked)
            if name not in tracked and not is_directory:
                errors.append(f"{rel}: missing local target: {raw}")
                continue
            if is_directory:
                if fragment:
                    errors.append(f"{rel}: directory link cannot have an anchor: {raw}")
                continue
            try:
                target.resolve().relative_to(root)
            except ValueError:
                errors.append(f"{rel}: symlink target escapes repository: {raw}")
                continue
            if target.is_symlink():
                errors.append(f"{rel}: symlink target must be projected explicitly: {raw}")
                continue
            if fragment and target.suffix.lower() in {".md", ".markdown"}:
                if not target.is_file():
                    errors.append(f"{rel}: Markdown anchor target was not projected: {raw}")
                elif fragment not in anchors_for(target.read_text(encoding="utf-8")):
                    errors.append(f"{rel}: missing anchor #{fragment} in {name}")
    return errors


def validate_wc(root: Path, manifest: Path) -> list[str]:
    errors = []
    tracked = {line for line in manifest.read_text(encoding="utf-8").splitlines() if line}
    matrix_path = root / "tools/contracts/acceptance/matrix.json"
    try:
        matrix = json.loads(matrix_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        return [f"cannot load acceptance matrix: {error}"]
    declared = matrix.get("spec")
    if not isinstance(declared, str) or "#" not in declared:
        errors.append("matrix.spec must identify a Markdown section")
    else:
        name, fragment = declared.split("#", 1)
        target = (root / name).resolve()
        if not target.is_file():
            errors.append(f"matrix.spec target is missing: {name}")
        elif fragment not in anchors_for(target.read_text(encoding="utf-8")):
            errors.append(f"matrix.spec anchor is missing: {name}#{fragment}")

    rows = matrix.get("rows")
    expected = [f"{family}{i:02}" for family in "CAN" for i in range(1, 13)]
    if not isinstance(rows, list) or [row.get("id") for row in rows] != expected:
        errors.append("matrix IDs/order must be C01-C12, A01-A12 and N01-N12 exactly once")
        rows = rows if isinstance(rows, list) else []
    for row in rows:
        ident = row.get("id", "<missing id>")
        for field in ("requirement", "scope"):
            if not isinstance(row.get(field), str) or not row[field].strip():
                errors.append(f"{ident}: missing {field}")
        status = row.get("gate_status")
        evidence = row.get("evidence", [])
        if status not in {"blocked", "partial", "verified"}:
            errors.append(f"{ident}: invalid gate_status {status!r}")
        if status != "blocked" and not evidence:
            errors.append(f"{ident}: {status} row has no evidence")
        if not isinstance(evidence, list):
            errors.append(f"{ident}: evidence must be an array")
            continue
        for ref in evidence:
            if not isinstance(ref, str) or "#" not in ref:
                errors.append(f"{ident}: evidence requires file#selector: {ref!r}")
                continue
            name, selector = ref.split("#", 1)
            target = (root / name).resolve()
            try:
                target.relative_to(root.resolve())
            except ValueError:
                errors.append(f"{ident}: evidence path escapes repository: {name}")
                continue
            if name not in tracked:
                errors.append(f"{ident}: evidence file is not tracked: {name}")
                continue
            if not selector.strip():
                errors.append(f"{ident}: evidence selector is empty: {ref}")
                continue

    main = root / "spec/wasm-contracts.spec.md"
    if "spec/wasm-contracts.spec.md" not in tracked or not main.is_file():
        errors.append("missing tracked spec/wasm-contracts.spec.md")
        return errors
    profile_names = set(re.findall(
        r"\]\((wasm\.[a-z0-9-]+\.spec\.md)(?:#[^)]+)?\)",
        strip_fences(main.read_text(encoding="utf-8")),
    ))
    if not profile_names:
        errors.append("WC specification does not link profile documents")
    profiles = [root / "spec" / name for name in sorted(profile_names)]
    for name, profile in zip(sorted(profile_names), profiles):
        if f"spec/{name}" not in tracked or not profile.is_file():
            errors.append(f"missing linked WC profile: spec/{name}")
    sources = [main] + [path for path in profiles if path.is_file()]
    errors.extend(resolve_links(root, sources, tracked))
    print(f"WC: {len(rows)} rows, {len(profile_names)} profiles")
    return errors


def validate_markdown(root: Path) -> list[str]:
    errors = []
    for path in sorted(root.rglob("*.md")):
        content = path.read_text(encoding="utf-8")
        if "\0" in content:
            errors.append(f"{path.relative_to(root)}: NUL byte in Markdown")
            continue
        opening = None
        for number, line in enumerate(content.splitlines(), 1):
            match = FENCE.match(line)
            if not match:
                continue
            marker = match.group().lstrip()
            char = marker[0]
            size = len(marker) - len(marker.lstrip(char))
            if opening is None:
                opening = (char, size, number)
            elif char == opening[0] and size >= opening[1]:
                opening = None
        if opening:
            errors.append(
                f"{path.relative_to(root)}:{opening[2]}: unclosed Markdown fence"
            )
    return errors


def validate_skills(root: Path) -> list[str]:
    errors = []
    for path in sorted((root / "skills").glob("*/SKILL.md")):
        content = path.read_text(encoding="utf-8")
        lines = content.splitlines()
        if not lines or lines[0] != "---":
            errors.append(f"{path.relative_to(root)}: missing front matter")
            continue
        try:
            end = lines.index("---", 1)
        except ValueError:
            errors.append(f"{path.relative_to(root)}: unterminated front matter")
            continue
        name = next((line[5:].strip() for line in lines[1:end] if line.startswith("name:")), None)
        if name != path.parent.name:
            errors.append(f"{path.relative_to(root)}: expected name: {path.parent.name}")
        fence = None
        language = ""
        body = []
        for line in lines[end + 1:]:
            match = FENCE.match(line)
            if match:
                marker = match.group().lstrip()
                char = marker[0]
                size = len(marker) - len(marker.lstrip(char))
                if fence is None:
                    fence = (char, size)
                    language = line[match.end():].strip().lower()
                    body = []
                    continue
                if char == fence[0] and size >= fence[1]:
                    example = "\n".join(body)
                    if language == "json":
                        try:
                            json.loads(example)
                        except json.JSONDecodeError as error:
                            errors.append(f"{path.relative_to(root)}: invalid JSON example: {error}")
                    elif language in {"sh", "bash"}:
                        result = subprocess.run([language, "-n"], input=example, text=True, capture_output=True)
                        if result.returncode:
                            errors.append(f"{path.relative_to(root)}: invalid {language}: {result.stderr.strip()}")
                    fence = None
                    continue
            if fence is not None:
                body.append(line)
        if fence is not None:
            errors.append(f"{path.relative_to(root)}: unclosed code fence")
    return errors


def main() -> int:
    if len(sys.argv) not in {3, 4} or sys.argv[1] not in {"wc", "skills", "docs"}:
        print(f"usage: {sys.argv[0]} wc|skills|docs REPOSITORY_ROOT [TRACKED_PATHS]", file=sys.stderr)
        return 2
    root = Path(sys.argv[2]).resolve()
    errors = validate_wc(root, Path(sys.argv[3])) if sys.argv[1] == "wc" and len(sys.argv) == 4 else (
        ["wc check requires a tracked path manifest"] if sys.argv[1] == "wc" else (
            validate_skills(root) if sys.argv[1] == "skills" else validate_markdown(root) + validate_skills(root)
        )
    )
    if errors:
        print("\n".join(f"FAIL: {error}" for error in errors), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
