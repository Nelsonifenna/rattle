import unittest

from link import BINDS


class ClauseBinders(unittest.TestCase):
    def test_named_arguments(self):
        match = BINDS.match("f {x = y} ⦃a = b⦄ z = result")
        self.assertEqual(match[match.lastindex], "{x = y} ⦃a = b⦄ z")

    def test_missing_clause_body(self):
        self.assertIsNone(BINDS.match("f " + "{x}⦃y⦄" * 10000))

    def test_unclosed_argument(self):
        self.assertIsNone(BINDS.match("f {x = y\nother z = result"))
