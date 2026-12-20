"""Check the private build without extracting or running its contents."""

import hashlib
import os
import tarfile
from pathlib import Path, PurePosixPath

ARCHIVE = "rattle-linux-x86_64.tar.gz"


def verify(folder, revision):
    archive = folder / ARCHIVE
    with archive.open("rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    if (folder / "SHA256SUMS").read_bytes() != f"{digest}  {ARCHIVE}\n".encode():
        raise ValueError("Unexpected checksum or filename")

    names = set()
    with tarfile.open(archive, "r|gz") as package:
        for entry in package:
            path = PurePosixPath(entry.name)
            if (not path.parts or str(path) != entry.name or ".." in path.parts
                    or entry.name in names or not (entry.isfile() or entry.isdir())
                    or (entry.name not in {"REVISION", "rattle"} and path.parts[0] != "notices")):
                raise ValueError("Unexpected archive entry")
            names.add(entry.name)
            if entry.name == "REVISION":
                if not entry.isfile() or package.extractfile(entry).read(42) != f"{revision}\n".encode():
                    raise ValueError("Build does not match the release commit")
            if entry.name == "rattle" and not (entry.isfile() and entry.mode & 0o111 and entry.size):
                raise ValueError("Invalid compiler")
            if entry.name == "notices/README.md" and not (entry.isfile() and entry.size):
                raise ValueError("Invalid notices")
    if not {"REVISION", "rattle", "notices/README.md"} <= names:
        raise ValueError("Incomplete compiler archive")


if __name__ == "__main__":
    verify(Path("incoming"), os.environ["GITHUB_SHA"])
