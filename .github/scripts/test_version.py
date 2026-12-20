import unittest

from version import select


class VersionTest(unittest.TestCase):
    def test_alpha(self):
        tags = ["1.0.1-alpha.9", "1.0.0-alpha.01", "1.0.0-rc.3"]
        self.assertEqual(select("alpha", "1.0.0", tags), "1.0.0-alpha.0")
        tags.append("1.0.0-alpha.0")
        self.assertEqual(select("alpha", "1.0.0", tags), "1.0.0-alpha.1")
        tags += ["1.0.0-alpha.11", "1.0.0-alpha.9"]
        self.assertEqual(select("alpha", "1.0.0", tags), "1.0.0-alpha.12")

    def test_stable(self):
        for tags in [[], ["1.0.0-alpha.0"]]:
            self.assertEqual(select("stable", "1.0.0", tags), "1.0.0")

    def test_invalid(self):
        for channel in ["alpha", "stable"]:
            for core in ["1", "1.00.0", "v1.0.0", "1.0.0-rc.1", "1.0.0\n", "1.0.0"]:
                with self.assertRaises(ValueError):
                    select(channel, core, ["1.0.0"])
