import json
import tempfile
import unittest
from pathlib import Path

import validate


class MarkdownLinks(unittest.TestCase):
    def test_heading_slugs_duplicate_suffix_and_explicit_anchor(self):
        source = """# Decision
# Decision
<a name="legacy-anchor"></a>

```md
# This does not create an anchor
```
"""
        anchors = validate.anchors_for(source)
        self.assertIn("decision", anchors)
        self.assertIn("decision-1", anchors)
        self.assertIn("legacy-anchor", anchors)
        self.assertNotIn("this-does-not-create-an-anchor", anchors)

    def test_links_resolve_files_and_anchors(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "spec").mkdir()
            (root / "spec/target.md").write_text("# Acceptance matrix\n", encoding="utf-8")
            source = root / "spec/source.md"
            source.write_text("[matrix](target.md#acceptance-matrix)\n", encoding="utf-8")
            self.assertEqual(validate.resolve_links(root, [source], {"spec/source.md", "spec/target.md"}), [])
            source.write_text("[matrix](target.md#missing)\n", encoding="utf-8")
            self.assertTrue(any("missing anchor" in error for error in validate.resolve_links(root, [source], {"spec/source.md", "spec/target.md"})))

    def test_link_escape_is_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / "root"
            root.mkdir()
            source = root / "source.md"
            source.write_text("[outside](../outside.md)\n", encoding="utf-8")
            self.assertTrue(any("escapes repository" in error for error in validate.resolve_links(root, [source], {"source.md"})))


    def test_unclosed_fence_in_general_markdown_is_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "spec").mkdir()
            (root / "spec/broken.md").write_text("# Topic\n\n```sh\necho open\n", encoding="utf-8")
            self.assertTrue(any("unclosed Markdown fence" in error for error in validate.validate_markdown(root)))


class WCIntegrity(unittest.TestCase):
    def make_tree(self, root):
        (root / "spec").mkdir()
        (root / "tools/contracts/acceptance").mkdir(parents=True)
        (root / "fixtures").mkdir()
        (root / "fixtures/evidence.txt").write_text("expected-marker\n", encoding="utf-8")
        (root / "spec/wasm-contracts.spec.md").write_text(
            "# WC\n\n[AVM](wasm.avm.spec.md#acceptance)\n[NEAR](wasm.near.spec.md#acceptance)\n",
            encoding="utf-8",
        )
        for profile in ("avm", "near"):
            (root / f"spec/wasm.{profile}.spec.md").write_text("# Acceptance\n", encoding="utf-8")
        rows = []
        for family in "CAN":
            for number in range(1, 13):
                rows.append({
                    "id": f"{family}{number:02}",
                    "requirement": "A stated requirement",
                    "scope": "A defined scope",
                    "gate_status": "verified",
                    "evidence": ["fixtures/evidence.txt#expected-marker"],
                })
        matrix = {
            "spec": "spec/wasm-contracts.spec.md#wc",
            "rows": rows,
        }
        (root / "tools/contracts/acceptance/matrix.json").write_text(
            json.dumps(matrix), encoding="utf-8"
        )
        self.manifest = root / "tracked.txt"
        self.manifest.write_text(
            "\n".join(path.relative_to(root).as_posix() for path in root.rglob("*") if path.is_file()),
            encoding="utf-8",
        )

    def test_complete_wc_fixture_passes(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.make_tree(root)
            self.assertEqual(validate.validate_wc(root, self.manifest), [])

    def test_evidence_paths_are_checked_without_projecting_evidence_bytes(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.make_tree(root)
            (root / "fixtures/evidence.txt").unlink()
            self.assertEqual(validate.validate_wc(root, self.manifest), [])

    def test_missing_profile_target_is_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.make_tree(root)
            (root / "spec/wasm.near.spec.md").unlink()
            self.manifest.write_text(
                "\n".join(path.relative_to(root).as_posix() for path in root.rglob("*") if path.is_file()),
                encoding="utf-8",
            )
            errors = validate.validate_wc(root, self.manifest)
            self.assertTrue(any("missing linked WC profile" in error for error in errors))

    def test_missing_matrix_row_is_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.make_tree(root)
            matrix_path = root / "tools/contracts/acceptance/matrix.json"
            matrix = json.loads(matrix_path.read_text(encoding="utf-8"))
            matrix["rows"].pop()
            matrix_path.write_text(json.dumps(matrix), encoding="utf-8")
            errors = validate.validate_wc(root, self.manifest)
            self.assertTrue(any("matrix IDs/order" in error for error in errors))

    def test_missing_matrix_anchor_is_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.make_tree(root)
            matrix_path = root / "tools/contracts/acceptance/matrix.json"
            matrix = json.loads(matrix_path.read_text(encoding="utf-8"))
            matrix["spec"] = "spec/wasm-contracts.spec.md#nonexistent"
            matrix_path.write_text(json.dumps(matrix), encoding="utf-8")
            self.assertTrue(any("matrix.spec anchor is missing" in error for error in validate.validate_wc(root, self.manifest)))

    def test_untracked_evidence_and_profile_anchor_are_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.make_tree(root)
            matrix_path = root / "tools/contracts/acceptance/matrix.json"
            matrix = json.loads(matrix_path.read_text(encoding="utf-8"))
            matrix["rows"][0]["evidence"] = ["fixtures/untracked.txt#selector"]
            matrix_path.write_text(json.dumps(matrix), encoding="utf-8")
            errors = validate.validate_wc(root, self.manifest)
            self.assertTrue(any("evidence file is not tracked" in error for error in errors))
            profile = root / "spec/wasm.avm.spec.md"
            profile.write_text("# Acceptance\n\n[bad](wasm.near.spec.md#missing)\n", encoding="utf-8")
            errors = validate.validate_wc(root, self.manifest)
            self.assertTrue(any("missing anchor" in error for error in errors))


if __name__ == "__main__":
    unittest.main()
