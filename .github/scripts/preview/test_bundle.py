import base64
import json
import stat
import unittest
import warnings
from io import BytesIO
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile, ZipInfo

from preview.bundle import (
    MAX_ARCHIVE_BYTES,
    MAX_FILE_BYTES,
    MAX_FILES,
    MAX_UNPACKED_BYTES,
    PreviewBundleError,
    encode_site,
)


SHA = "0123456789abcdef0123456789abcdef01234567"


def site_zip(files, directories=(), *, compression=ZIP_DEFLATED):
    output = BytesIO()
    with ZipFile(output, "w", compression=compression) as archive:
        for directory in directories:
            archive.writestr(directory.rstrip("/") + "/", b"")
        for name, value in files:
            archive.writestr(name, value)
    return output.getvalue()


class PreviewBundleTests(unittest.TestCase):
    def test_round_trips_a_guide_site_and_empty_nojekyll(self):
        files = [
            ("index.html", b'<a href="guide/index.html">Guide</a>'),
            (".nojekyll", b""),
            ("guide/index.html", b"<a href='credit.html'>Credit</a>"),
            ("guide/credit.html", b"<script src='credit.js'></script>"),
            ("guide/credit.js", b"globalThis.credit = true"),
            ("guide/fonts/open-sans.woff2", b"font-data"),
            ("ci/trust.md", b"review text"),
        ]
        capsule = encode_site(site_zip(files, ("guide", "guide/fonts")), 192, SHA)
        self.assertNotIn(b'<a href="guide/index.html">Guide</a>', capsule)
        result = json.loads(capsule)
        self.assertEqual(result["pr"], 192)
        self.assertEqual(result["sha"], SHA)
        self.assertEqual(set(result["files"]), {name for name, _ in files})
        for name, data in files:
            self.assertEqual(base64.b64decode(result["files"][name]), data)

    def test_accepts_generic_static_docs_without_a_guide(self):
        files = [("index.html", b"Docs"), ("install", b"#!/bin/sh\n"),
                 ("images/logo.svg", b"<svg/>")]
        result = json.loads(encode_site(site_zip(files, ("images",), compression=ZIP_STORED), 7, SHA))
        self.assertEqual(set(result["files"]), {name for name, _ in files})

    def test_guide_link_requires_index_and_rendered_chapters(self):
        for files in (
            [("index.html", b'<a href="guide/index.html">Guide</a>')],
            [("index.html", b"guide/index.html"), ("guide/index.html", b"index")],
        ):
            with self.subTest(files=[name for name, _ in files]):
                with self.assertRaises(PreviewBundleError):
                    encode_site(site_zip(files), 192, SHA)

    def test_rejects_bad_identifiers(self):
        valid = site_zip([("index.html", b"ok")])
        for pr, sha in ((0, SHA), (True, SHA), (-1, SHA), (192, "a" * 39),
                        (192, "A" * 40), (192, "g" * 40), (192, "a" * 40 + "0")):
            with self.subTest(pr=pr, sha=sha):
                with self.assertRaises(PreviewBundleError):
                    encode_site(valid, pr, sha)

    def test_rejects_missing_or_invalid_archives(self):
        for archive in (b"", b"not a ZIP", site_zip([("other.html", b"page")])):
            with self.subTest(size=len(archive)):
                with self.assertRaises(PreviewBundleError):
                    encode_site(archive, 192, SHA)
        with self.assertRaises(PreviewBundleError):
            encode_site(b"x" * (MAX_ARCHIVE_BYTES + 1), 192, SHA)

    def test_rejects_unsafe_paths(self):
        for name in ("../index.html", "/index.html", "a/../index.html",
                     "a//index.html", "a\\index.html", "./index.html",
                     "guide/.hidden.html", "C:/index.html", "index.php"):
            with self.subTest(name=name):
                with self.assertRaises(PreviewBundleError):
                    encode_site(site_zip([(name, b"bad"), ("index.html", b"ok")]), 192, SHA)

    def test_rejects_duplicate_and_case_colliding_paths(self):
        output = BytesIO()
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            with ZipFile(output, "w") as archive:
                archive.writestr("index.html", b"first")
                archive.writestr("index.html", b"second")
        with self.assertRaises(PreviewBundleError):
            encode_site(output.getvalue(), 192, SHA)

        with self.assertRaises(PreviewBundleError):
            encode_site(site_zip([("index.html", b"ok"), ("Guide/a.html", b"a"),
                                  ("guide/b.html", b"b")]), 192, SHA)

    def test_rejects_special_files(self):
        output = BytesIO()
        with ZipFile(output, "w") as archive:
            archive.writestr("index.html", b"ok")
            link = ZipInfo("link.html")
            link.create_system = 3
            link.external_attr = (stat.S_IFLNK | 0o777) << 16
            archive.writestr(link, b"index.html")
        with self.assertRaisesRegex(PreviewBundleError, "special ZIP entry"):
            encode_site(output.getvalue(), 192, SHA)

    def test_rejects_file_directory_collisions(self):
        with self.assertRaises(PreviewBundleError):
            encode_site(site_zip([("index.html", b"ok"), ("guide", b"file"),
                                  ("guide/index.html", b"page")]), 192, SHA)

    def test_rejects_oversized_entries_and_expansion(self):
        with self.assertRaises(PreviewBundleError):
            encode_site(site_zip([("index.html", b"x" * (MAX_FILE_BYTES + 1))]), 192, SHA)

        with self.assertRaises(PreviewBundleError):
            encode_site(site_zip([("index.html", b"x" * (MAX_UNPACKED_BYTES + 1))]), 192, SHA)

    def test_rejects_too_many_site_files(self):
        files = [("index.html", b"ok")] + [(f"assets/{i}.js", b"x")
                                                   for i in range(MAX_FILES)]
        with self.assertRaises(PreviewBundleError):
            encode_site(site_zip(files), 192, SHA)

    def test_rejects_unsupported_compression(self):
        raw = bytearray(site_zip([("index.html", b"ok")]))
        local = raw.index(b"PK\x03\x04")
        central = raw.index(b"PK\x01\x02")
        raw[local + 8:local + 10] = (99).to_bytes(2, "little")
        raw[central + 10:central + 12] = (99).to_bytes(2, "little")
        with self.assertRaises(PreviewBundleError):
            encode_site(bytes(raw), 192, SHA)

    def test_rejects_corrupt_entry_crc(self):
        archive_bytes = bytearray(site_zip([("index.html", b"valid html")]))
        with ZipFile(BytesIO(archive_bytes)) as archive:
            info = archive.getinfo("index.html")
            offset = info.header_offset + 30 + len(info.filename.encode()) + len(info.extra)
        archive_bytes[offset] ^= 0x20
        with self.assertRaises(PreviewBundleError):
            encode_site(bytes(archive_bytes), 192, SHA)


if __name__ == "__main__":
    unittest.main()
