"""Match a saved AVM triple to one actor in the rebuild report."""

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path


def check(driver, bundle):
    def run(status, *args):
        p = subprocess.run([driver, *args], capture_output=True)
        data = json.loads(p.stdout)
        if p.returncode != status or data["exit"] != status:
            raise ValueError((args, p.returncode, p.stderr))
        return data

    with tempfile.TemporaryDirectory() as work:
        root = Path(work)
        build = bundle / "host/build.json"
        report = json.loads(build.read_bytes())
        for name in ("worker", "vault"):
            guest = bundle / "native" / name
            args = ["--target", "acki-avm-v2", "--wasm", guest / "contract.wasm",
                    "--acab", guest / "contract.acab", "--descriptor", guest / "contract.descriptor",
                    "--build-report", build]
            exact = run(0, "inspect", *args)["triple"]
            if exact["buildActor"] != name or exact["buildBinding"] != "matching-supplied-digests":
                raise ValueError("Wrong actor")
            dest = root / name
            saved = run(0, "attach", *args, "--out", dest)
            run(0, "lock", "--update", "--project", dest)
            rebuilt = run(0, "build", "--project", dest)
            if saved["triple"] != exact or rebuilt["triple"] != exact or rebuilt["sourceBinding"] != "missing":
                raise ValueError("Prebuilt binding changed")
            other = "vault" if name == "worker" else "worker"
            args[5] = bundle / "native" / other / "contract.acab"
            if "inventory" not in run(2, "inspect", *args):
                raise ValueError("Lost partial inventory")
            run(2, "attach", *args, "--out", root / "bad")
            args[5] = guest / "contract.acab"
            args[-1] = dest / "artifacts/build.json"
            row = next(r for r in report["actors"] if r["actor"] == name)
            for change in ("ambiguous", "size", "difference"):
                altered = json.loads(json.dumps(report))
                actor = next(r for r in altered["actors"] if r["actor"] == name)
                cmp = actor["comparison"]["contract.acab"]
                if change == "ambiguous":
                    altered["actors"].append(dict(row, actor="another"))
                elif change == "size":
                    cmp["rightSize"] += 1
                else:
                    cmp["firstDifference"] = 0
                args[-1].write_text(json.dumps(altered))
                run(2, "inspect", *args)
            run(0, "lock", "--update", "--project", dest)
            run(2, "build", "--project", dest)
    print("AVM verified two actor bindings, swapped companions, ambiguity and changed rebuild records")


if __name__ == "__main__":
    check(os.environ.get("WC_DRIVER", "target/debug/rattle-contract"), Path(sys.argv[1]))
