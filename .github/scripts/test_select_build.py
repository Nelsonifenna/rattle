import unittest

from select_build import select


class SelectBuildTest(unittest.TestCase):
    def setUp(self):
        self.repo = "owner/builder"
        self.pin = "a" * 40
        self.sha = "b" * 40
        self.artifact = dict(id=11, name=f"compiler-{self.sha}", expired=False,
                             size_in_bytes=10, workflow_run={"id": 27})
        self.run = dict(id=27, repository=dict(private=True, full_name=self.repo, id=1),
                        head_repository=dict(id=1), head_branch="main", head_sha=self.pin,
                        path=".github/workflows/build.yml", event="workflow_dispatch",
                        conclusion="success")

    def find(self, requested="", *extra):
        def fetch(path):
            if "artifacts?" in path:
                prefix = "runs/27/" if requested else ""
                self.assertEqual(path, f"repos/{self.repo}/actions/{prefix}artifacts?name=compiler-{self.sha}&per_page=100")
                return {"artifacts": [self.artifact, *extra]}
            if path.endswith("/runs/28"):
                return dict(self.run, id=28, conclusion="failure")
            self.assertTrue(path.endswith("/runs/27"))
            return self.run
        return select(self.repo, self.pin, self.sha, requested, fetch)

    def test_auto_and_explicit(self):
        self.assertEqual(self.find(), "27")
        self.assertEqual(self.find("27"), "27")
        with self.assertRaises(ValueError):
            self.find("27/../29")

    def test_newer_failed_build(self):
        self.assertEqual(self.find("", dict(self.artifact, id=12, workflow_run={"id": 28})), "27")

    def test_unavailable_artifact(self):
        for change in (dict(expired=True), dict(name="compiler-old"), dict(size_in_bytes=0)):
            with self.subTest(change):
                original = self.artifact
                self.artifact = dict(original, **change)
                self.assertEqual(self.find(), "")
                self.artifact = original

    def test_untrusted_run(self):
        for change in (dict(head_sha=self.sha), dict(head_branch="dev"), dict(event="pull_request"),
                       dict(path="other.yml"), dict(conclusion=None), dict(head_repository={"id": 2}),
                       dict(repository=dict(self.run["repository"], private=False))):
            with self.subTest(change):
                original = self.run
                self.run = dict(original, **change)
                self.assertEqual(self.find(), "")
                self.assertEqual(self.find("27"), "")
                self.run = original
