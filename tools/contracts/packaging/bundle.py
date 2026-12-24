#!/usr/bin/env python3
"""Stage and activate the offline comparison tools for one local user."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile

TOOLS = ("bin/rattle-contract", "bin/wc-oracle")
SUPPORT = (
    "model/.bazelversion", "model/.rattle-version", "model/BUILD.bazel",
    "model/MODULE.bazel", "model/MODULE.bazel.lock", "model/proofs/Lib.antt",
    "model/specs/Lib.antt", "model/src/main.rt", "schemas/inspect.json",
    "templates/common/domain.rs", "templates/common/interleaved.json",
    "templates/common/observations.json", "templates/acki/avm-contract.toml",
    *(f"templates/{sdk}/{name}" for sdk in ("acki", "near", "worker")
      for name in ("Cargo.lock", "Cargo.toml", "src/lib.rs")),
)
MANIFEST = "MANIFEST.sha256"
PAYLOAD = sorted((*TOOLS, *SUPPORT, "VERSION"))
DIRECTORIES = {str(parent) for path in PAYLOAD for parent in Path(path).parents
               if str(parent) != "."}


def require(condition, detail):
    if not condition:
        raise ValueError(detail)


def version(value):
    require(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}", value), "Invalid version")
    return value


def file_hash(path):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_size <= 128 << 20, f"Invalid file {path}")
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def manifest(folder):
    return "".join(f"{file_hash(folder / name)}  {name}\n" for name in PAYLOAD).encode()


def verify(folder, expected):
    require(not folder.is_symlink() and folder.is_dir(), "Expected an unpacked directory")
    require(file_hash(folder / MANIFEST) == expected, "Manifest digest mismatch")
    for path in folder.rglob("*"):
        name = path.relative_to(folder).as_posix()
        require(not path.is_symlink() and
                (name in DIRECTORIES if path.is_dir() else name in [MANIFEST, *PAYLOAD]),
                f"Unexpected path {name}")
    require((folder / MANIFEST).read_bytes() == manifest(folder), "Payload mismatch")
    for tool in TOOLS:
        require(os.access(folder / tool, os.X_OK), f"Missing executable {tool}")
    return version((folder / "VERSION").read_text().removesuffix("\n"))


def pack(args):
    source, dest = args.source, args.output
    label = version(args.version)
    dest.mkdir()
    for name in sorted(DIRECTORIES):
        (dest / name).mkdir()
    for name in (*TOOLS, *SUPPORT):
        path = (source / "target" / args.profile / Path(name).name
                if name in TOOLS else source / name)
        file_hash(path)
        require(path.resolve().is_relative_to(source.resolve()), f"Outside source {name}")
        shutil.copyfile(path, dest / name)
        (dest / name).chmod(0o755 if name in TOOLS else 0o644)
    (dest / "VERSION").write_text(label + "\n")
    (dest / MANIFEST).write_bytes(manifest(dest))
    digest = file_hash(dest / MANIFEST)
    verify(dest, digest)
    print(digest)


def activate(args):
    root, digest = args.root, args.sha256
    require(re.fullmatch("[0-9a-f]{64}", digest), "Expected an independent SHA-256 digest")
    versions = root / "versions"
    versions.mkdir(parents=True, exist_ok=True)
    require(not versions.is_symlink() and not root.is_symlink(), "Use a private installation root")
    with tempfile.TemporaryDirectory(dir=root) as work:
        staging = Path(work)
        if args.operation == "install":
            label = verify(args.bundle, digest)
            dest = versions / label
            require(not dest.exists() and not dest.is_symlink(), "Version already installed")
            pending = staging / "payload"
            pending.mkdir()
            for name in sorted(DIRECTORIES):
                (pending / name).mkdir()
            for name in [MANIFEST, *PAYLOAD]:
                shutil.copyfile(args.bundle / name, pending / name, follow_symlinks=False)
                require(not (pending / name).is_symlink(), "Source changed while copying")
                (pending / name).chmod(0o555 if name in TOOLS else 0o444)
            require(verify(pending, digest) == label, "Installed version differs")
            pending.rename(dest)
        else:
            label = version(args.version)
            require(verify(versions / label, digest) == label, "Rollback version differs")
        link = staging / "current"
        link.symlink_to(Path("versions") / label)
        link.replace(root / "current")
        print(label)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="operation", required=True)
    stage = modes.add_parser("pack")
    stage.add_argument("source", type=Path)
    stage.add_argument("output", type=Path)
    stage.add_argument("version")
    stage.add_argument("--profile", choices=["release", "debug"], default="release")
    for mode in ["install", "rollback"]:
        sub = modes.add_parser(mode)
        sub.add_argument("root", type=Path)
        if mode == "install":
            sub.add_argument("bundle", type=Path)
        else:
            sub.add_argument("version")
        sub.add_argument("sha256")
    args = parser.parse_args()
    os.umask(0o077)
    try:
        (pack if args.operation == "pack" else activate)(args)
    except (OSError, ValueError) as error:
        parser.exit(2, f"{error}\n")


if __name__ == "__main__":
    main()
