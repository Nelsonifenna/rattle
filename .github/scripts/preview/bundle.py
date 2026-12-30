"""Encode a bounded static-site ZIP as data for the untrusted preview frame."""

from __future__ import annotations

import base64
import json
import re
import stat
import sys
import zlib
from io import BytesIO
from pathlib import Path
from zipfile import BadZipFile, ZIP_DEFLATED, ZIP_STORED, ZipFile

MAX_ARCHIVE_BYTES = 16 * 1024 * 1024
MAX_UNPACKED_BYTES = 16 * 1024 * 1024
MAX_FILE_BYTES = 4 * 1024 * 1024
MAX_FILES = 512

_SHA = re.compile(r"[0-9a-f]{40}\Z")
_SAFE_SEGMENT = re.compile(r"[A-Za-z0-9._+()@ -]+\Z")
_EXTENSIONS = frozenset({
    ".css", ".eot", ".gif", ".htm", ".html", ".ico", ".jpeg", ".jpg",
    ".js", ".json", ".map", ".md", ".mjs", ".pdf", ".png", ".svg",
    ".ttf", ".txt", ".wasm", ".webmanifest", ".webp", ".woff", ".woff2",
    ".xml",
})


class PreviewBundleError(ValueError):
    """The archive is not a supported, bounded static site."""


def _safe_name(name: str, *, directory: bool) -> str:
    if not isinstance(name, str) or not name or "\\" in name or "\0" in name:
        raise PreviewBundleError("invalid ZIP entry path")
    value = name[:-1] if directory and name.endswith("/") else name
    if not value or value.startswith("/") or value.endswith("/"):
        raise PreviewBundleError(f"unsafe ZIP entry path {name!r}")
    parts = value.split("/")
    if any(part in {"", ".", ".."} or not _SAFE_SEGMENT.fullmatch(part)
           for part in parts):
        raise PreviewBundleError(f"unsafe ZIP entry path {name!r}")
    if any(part.startswith(".") for part in parts) and value != ".nojekyll" and not value.endswith("/.nojekyll"):
        raise PreviewBundleError(f"hidden ZIP entry is not allowed: {name!r}")
    if not directory:
        leaf = parts[-1]
        suffix = "." + leaf.rsplit(".", 1)[-1].lower() if "." in leaf else ""
        if value not in {"install", ".nojekyll"} and not value.endswith("/.nojekyll") and suffix not in _EXTENSIONS:
            raise PreviewBundleError(f"non-site file is not allowed: {name!r}")
    return value


def _mode_is_regular(info, *, directory: bool) -> bool:
    mode = (info.external_attr >> 16) & 0xFFFF
    kind = stat.S_IFMT(mode)
    if kind == 0:
        return True
    return kind == (stat.S_IFDIR if directory else stat.S_IFREG)


def encode_site(archive: bytes, pr: int, sha: str) -> bytes:
    """Return a JSON data capsule for a bounded, root-indexed static-site ZIP.

    ZIP entries are validated and read in memory. Names are serialized as data
    and are never used as filesystem paths.
    """
    if not isinstance(archive, bytes) or len(archive) > MAX_ARCHIVE_BYTES:
        raise PreviewBundleError("site archive exceeds the compressed size limit")
    if isinstance(pr, bool) or not isinstance(pr, int) or not 1 <= pr <= 999_999_999:
        raise PreviewBundleError("invalid pull request number")
    if not isinstance(sha, str) or not _SHA.fullmatch(sha):
        raise PreviewBundleError("invalid commit SHA")

    files: dict[str, str] = {}
    names: dict[str, str] = {}
    explicit_directories: set[str] = set()
    directory_spellings: dict[str, str] = {}
    total = 0
    try:
        with ZipFile(BytesIO(archive)) as bundle:
            entries = bundle.infolist()
            if len(entries) > MAX_FILES * 2:
                raise PreviewBundleError("site archive has too many ZIP entries")
            for info in entries:
                directory = info.is_dir()
                path = _safe_name(info.filename, directory=directory)
                if not _mode_is_regular(info, directory=directory):
                    raise PreviewBundleError(f"special ZIP entry is not allowed: {path!r}")
                if info.flag_bits & 0x1:
                    raise PreviewBundleError(f"encrypted ZIP entry is not allowed: {path!r}")
                if info.compress_type not in {ZIP_STORED, ZIP_DEFLATED}:
                    raise PreviewBundleError(f"unsupported ZIP compression for {path!r}")

                folded = path.casefold()
                prior = names.get(folded)
                if prior is not None:
                    raise PreviewBundleError(f"duplicate or case-colliding ZIP path {path!r}")
                names[folded] = path

                parts = path.split("/")
                last_directory = len(parts) if directory else len(parts) - 1
                for end in range(1, last_directory + 1):
                    parent = "/".join(parts[:end])
                    parent_folded = parent.casefold()
                    prior_parent = directory_spellings.get(parent_folded)
                    if prior_parent is not None and prior_parent != parent:
                        raise PreviewBundleError(
                            f"case-colliding ZIP directory paths {parent!r} and {prior_parent!r}"
                        )
                    directory_spellings[parent_folded] = parent

                if directory:
                    if info.file_size != 0:
                        raise PreviewBundleError(f"nonempty ZIP directory entry {path!r}")
                    explicit_directories.add(folded)
                    continue

                if len(files) >= MAX_FILES:
                    raise PreviewBundleError("site archive has too many files")
                if info.file_size > MAX_FILE_BYTES:
                    raise PreviewBundleError(f"site file exceeds the size limit: {path!r}")
                total += info.file_size
                if total > MAX_UNPACKED_BYTES:
                    raise PreviewBundleError("site exceeds the unpacked size limit")

                data = bundle.read(info)
                if len(data) != info.file_size:
                    raise PreviewBundleError(f"invalid ZIP entry size for {path!r}")
                files[path] = base64.b64encode(data).decode("ascii")
    except BadZipFile as exc:
        raise PreviewBundleError("invalid site ZIP archive") from exc
    except OSError as exc:
        raise PreviewBundleError("cannot read site ZIP archive") from exc
    except (EOFError, RuntimeError, zlib.error, NotImplementedError) as exc:
        raise PreviewBundleError("invalid or unsupported site ZIP entry") from exc

    if "index.html" not in files:
        raise PreviewBundleError("site archive has no root index.html")

    folded_files = {path.casefold() for path in files}
    for path in files:
        parts = path.split("/")
        for end in range(1, len(parts)):
            parent = "/".join(parts[:end]).casefold()
            if parent in folded_files:
                raise PreviewBundleError(f"file path collides with a directory: {path!r}")

    for directory in explicit_directories:
        if directory in folded_files:
            raise PreviewBundleError(f"file path collides with a directory: {directory!r}")

    landing = base64.b64decode(files["index.html"])
    if re.search(rb"(?i)guide/index\.html", landing):
        if "guide/index.html" not in files:
            raise PreviewBundleError("landing page links to a missing Guide")
        if not any(path.startswith("guide/") and path.lower().endswith(".html")
                   and path.casefold() != "guide/index.html"
                   for path in files):
            raise PreviewBundleError("Guide tree has no rendered chapter pages")

    return json.dumps(
        {"pr": pr, "sha": sha, "files": files},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
    ).encode("ascii")


if __name__ == "__main__":
    # Check the site before upload in the unprivileged PR job. The publisher
    # independently validates the ZIP returned by Actions with its own code.
    site = Path(sys.argv[1])
    stream = BytesIO()
    with ZipFile(stream, "w", compression=ZIP_DEFLATED) as bundle:
        for path in sorted(site.rglob("*")):
            if path.is_symlink():
                raise PreviewBundleError("symlinks are not supported")
            if path.is_file():
                bundle.write(path, path.relative_to(site))
    sys.stdout.buffer.write(encode_site(stream.getvalue(), 1, "a" * 40))
