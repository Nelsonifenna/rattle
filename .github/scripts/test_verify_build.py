import hashlib
import io
import tarfile
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

from seed import fetch
from verify_build import ARCHIVE, verify


class BuildTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.revision = "a" * 40
        self.entries = {"rattle": b"compiler", "notices/README.md": b"licenses",
                        "REVISION": f"{self.revision}\n".encode()}

    def write(self, extra=None):
        archive = self.folder / ARCHIVE
        with tarfile.open(archive, "w:gz") as tar:
            for name, data in self.entries.items():
                entry = tarfile.TarInfo(name)
                entry.mode = 0o755
                entry.size = len(data)
                tar.addfile(entry, io.BytesIO(data))
            if extra:
                tar.addfile(extra)
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        (self.folder / "SHA256SUMS").write_text(f"{digest}  {ARCHIVE}\n")

    def test_seed_extracts_only_the_verified_compiler(self):
        self.write()
        destination = self.folder / "seed"
        def download(args, check):
            if args[1] == "release":
                for name in (ARCHIVE, "SHA256SUMS"):
                    (self.folder / name).rename(destination / name)
        with patch("seed.subprocess.run", side_effect=download):
            fetch("owner/repo", "1.0.0-alpha.1", self.revision, destination)
        self.assertEqual((destination / "rattle").read_bytes(), self.entries["rattle"])
        self.assertFalse((destination / "notices").exists())
        self.assertFalse((destination / "REVISION").exists())

    def test_revision(self):
        self.write()
        verify(self.folder, self.revision)
        with self.assertRaises(ValueError):
            verify(self.folder, "b" * 40)

    def test_extra_checksum(self):
        self.write()
        with (self.folder / "SHA256SUMS").open("a") as out:
            out.write("unexpected\n")
        with self.assertRaises(ValueError):
            verify(self.folder, self.revision)

    def test_missing_notices(self):
        del self.entries["notices/README.md"]
        self.write()
        with self.assertRaises(ValueError):
            verify(self.folder, self.revision)

    def test_unsafe_members(self):
        link = tarfile.TarInfo("notices/link")
        link.type = tarfile.SYMTYPE
        link.linkname = "/etc/passwd"
        for entry in [link, tarfile.TarInfo("notices/../../file"), tarfile.TarInfo("REVISION")]:
            with self.subTest(entry.name), self.assertRaises(ValueError):
                self.write(entry)
                verify(self.folder, self.revision)
