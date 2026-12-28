"""Check the read barrier before the first payment without contacting Shellnet."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from shellnet_probe import submit


class FirstPayment(Exception):
    pass


class OpeningTest(unittest.TestCase):
    def test_sender_after_peer_deployment(self):
        for lag in (0, 1, 3):
            with self.subTest(lag=lag), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                (root / "contract.descriptor").write_bytes(b"descriptor")
                code = "ab" * 32
                sender = "01" * 32 + ":" + "02" * 32
                remote = "03" * 32 + ":" + "04" * 32
                balances = {}
                deployed = set()
                reads = []

                def run(cmd, **kwargs):
                    def arg(flag):
                        return cmd[cmd.index(flag) + 1]

                    if cmd[1] == "-I":
                        addr = cmd[-1]
                        active = addr in deployed
                        current = False
                        if addr == sender and len(deployed) == 3:
                            reads.append(addr)
                            self.assertLessEqual(len(reads), lag + 1)
                            current = len(reads) > lag
                        row = dict(state="active" if active else "no_code", code_hash=code,
                                   last_trans_lt=11 if current else 10, data="00" * 48,
                                   storage_bytes=107, storage_last_paid=3,
                                   balances={"2": str(balances[addr] - int(current))})
                    else:
                        row = {"outcome": {"status": "consumed", "message_hash": code}}
                        if cmd[1] == "network-deploy":
                            addr = sender if arg("--key").name == "sender" else remote
                            row.update(address=addr, code_hash=code, selected_code_id=code, package_id=code)
                            if "--quote-address" not in cmd:
                                deployed.add(addr)
                        elif arg("--method") == "shellnet.mint":
                            args = json.loads(arg("--args-json"))
                            balances[args["destination"]] = args["amount"]
                        elif arg("--method") == "route.deploy":
                            deployed.update(balances)
                        else:
                            self.assertEqual(arg("--method"), "route.pay")
                            raise FirstPayment
                    return subprocess.CompletedProcess(cmd, 0, json.dumps(row).encode())

                plan = dict(schema="wc/avm-probe/1", codeHash=code, selectedCodeId=code)
                with patch("shellnet_probe.subprocess.run", run), patch("shellnet_probe.time.sleep"), \
                        patch("builtins.print"), self.assertRaises(FirstPayment):
                    submit(root, root, root, root, plan)
                saved = json.loads((root / "initial.json").read_bytes())["sender"]
                self.assertEqual(saved["last_trans_lt"], 11)
                self.assertEqual(plan["actors"]["sender"]["balance"], "9999999")
                self.assertEqual(len(reads), lag + 1)


if __name__ == "__main__":
    unittest.main()
