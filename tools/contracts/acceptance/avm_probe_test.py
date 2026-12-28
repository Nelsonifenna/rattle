import unittest

from avm_probe import schedule
from partition_candidates import candidates


class ScheduleTests(unittest.TestCase):
    def test_v1_schedule_keeps_existing_eight_shell_reserve(self):
        self.assertEqual(schedule("wc/avm-probe/1"), [
            (peer, mode, 8)
            for peer in ("local", "remote")
            for mode in range(1, 5)
        ])

    def test_v2_schedule_uses_boundary_reserves(self):
        self.assertEqual(schedule("wc/avm-probe/2"), [
            ("local", 1, 0), ("local", 2, 1), ("local", 3, 1031), ("local", 4, 1032),
            ("remote", 1, 1), ("remote", 2, 1), ("remote", 3, 1031), ("remote", 4, 1032),
        ])

    def test_unknown_schema_is_rejected(self):
        with self.assertRaises(ValueError):
            schedule("wc/avm-probe/3")


class CandidateTests(unittest.TestCase):
    def setUp(self):
        self.route = dict(messageId="id", originBlock="a", deliveryBlock="b",
                          differentProviderThreads=True)
        self.call = dict(messageId="id", source="from", destination="to", sameDapp=True,
                         deploy=False, callback=None, reserveShells="8", value=[],
                         evidence=[dict(block="a", location="produced", providerThread="first"),
                                   dict(block="b", location="consumed", providerThread="second")])
        self.report = dict(indexSha256="digest", network="test", genesis="fixture",
                           findings=dict(routes=dict(cases=[self.route], unpaired=[]),
                                         links=dict(calls=[self.call])))

    def test_candidate_cannot_certify_split(self):
        result = candidates(self.report)
        self.assertEqual(len(result["candidates"]), 1)
        self.assertEqual(result["targetSplit"], "unobserved")
        self.assertEqual(result["settlement"], "unknown")

    def test_same_thread_and_inconsistent_projection(self):
        self.call["evidence"][1]["providerThread"] = "first"
        with self.assertRaises(ValueError):
            candidates(self.report)
        self.route["differentProviderThreads"] = False
        self.assertEqual(candidates(self.report)["candidates"], [])

    def test_missing_or_duplicate_delivery(self):
        delivery = self.call["evidence"].pop()
        with self.assertRaises(ValueError):
            candidates(self.report)
        self.call["evidence"].extend([delivery, delivery])
        with self.assertRaises(ValueError):
            candidates(self.report)


if __name__ == "__main__":
    unittest.main()
