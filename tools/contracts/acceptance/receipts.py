#!/usr/bin/env python3
"""Check deposit and gas refund paths in the saved reservation transactions."""
from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys
import tempfile

DRIVER = Path(__file__).resolve().parents[1] / "target/debug/rattle-contract"


def audit(path, expected=0):
    run = subprocess.run([DRIVER, "audit", "near-rpc", "--evidence", path],
                         capture_output=True, check=False)
    if run.returncode != expected:
        raise RuntimeError((run.returncode, run.stdout, run.stderr))
    return json.loads(run.stdout)


def main(root):
    for case, failures, gas in [
        ("attached-deposit", 1, 1), ("second-action-failed", 1, 1),
        ("success", 0, 3), ("refusal", 0, 3), ("fail", 2, 3),
        ("malformed", 1, 3), ("oversized", 1, 3),
    ]:
        observed = audit(root / f"{case}-rpc.json")["findings"]
        assert len(observed["failures"]) == failures
        assert sum(r["kind"] == "gas" for r in observed["refunds"]) == gas
        deposits = [r for r in observed["refunds"] if r["kind"] == "deposit"]
        assert len(deposits) == int(case == "attached-deposit")
        if deposits:
            assert deposits[0]["yocto"] == "1"
        if case == "second-action-failed":
            assert observed["final"]["Failure"]["ActionError"]["index"] == 1
        if case == "fail":
            assert "SuccessValue" in observed["final"]
            assert observed["root"] not in observed["failures"]
            assert sum(bool(row["inputs"]) for row in observed["graph"]) == 1

    doc = json.loads((root / "attached-deposit-rpc.json").read_bytes())
    receipts = doc["result"]["receipts"]
    refund = next(r for r in receipts if r["receipt"]["Action"]["signer_id"] == "system")
    with tempfile.TemporaryDirectory() as work:
        path = Path(work) / "mutation.json"
        missing = deepcopy(doc)
        missing["result"]["receipts"].remove(refund)
        path.write_text(json.dumps(missing))
        assert refund["receipt_id"] in audit(path, 5)["error"]["message"]
        refund["receipt"]["Action"]["actions"][0]["Transfer"]["deposit"] = "2"
        path.write_text(json.dumps(doc))
        assert audit(path, 4)["error"]["code"] == "RECEIPT_CONTRADICTION"
        late = json.loads((root / "fail-rpc.json").read_bytes())
        late["result"]["receipts_outcome"] = [
            row for row in late["result"]["receipts_outcome"] if "Failure" not in row["outcome"]["status"]
        ]
        path.write_text(json.dumps(late))
        assert "Missing outcome" in audit(path, 5)["error"]["message"]
    print("Checked seven transactions, missing refunds, wrong amounts and missing child failures")


if __name__ == "__main__":
    if not __debug__:
        sys.exit("Run the mutation checks with assertions enabled")
    main(Path(sys.argv[1]))
