#!/usr/bin/env python3
# Copyright 2026 Anthropic PBC
# SPDX-License-Identifier: Apache-2.0

"""twinrun.py PROG OUT.tsv DIR [MORE ARGUMENTS OF 'antt check'...]

Runs PROG on every twin of DIR (twins.py's MANIFEST.tsv), each alone in a scratch project, 16 at a time (JOBS=n). OUT.tsv gets a row a
twin: twin, mode, exit, the first refusal's kind, 'panic', 'internal'. Prints counts by mode. Two
such tables, of two programs, are held together row by row."""

import os
import re
import resource
import subprocess
import sys
import tempfile
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.dont_write_bytecode = True
try:
    from .twins import project_for
except ImportError:  # run by its path
    from twins import project_for

resource.setrlimit(resource.RLIMIT_AS, (8_000_000_000, 20_000_000_000))
prog, out, d = sys.argv[1:4]
extra = sys.argv[4:]
with open(os.path.join(d, "MANIFEST.tsv"), encoding="utf8") as source:
    man = [l.rstrip("\n").split("\t") for l in source]
KIND = re.compile(r"^\S+?:\d+:\d+: (\w+):", re.M)


def one(r):
    with tempfile.TemporaryDirectory() as s:
        text = Path(d, r[0]).read_text(encoding="utf8")
        Path(s + "/Lib.antt").write_text(text, encoding="utf8")
        Path(s + "/antt-project.json").write_text(project_for(text), encoding="utf8")
        c = (
            [
                "nice",
                "-n",
                "19",
                "prlimit",
                "--as=20000000000",
                "timeout",
                "-k",
                "5",
                "90",
                prog,
                "check",
                "--no-cache",
            ]
            + (["--allow-holes"] if r[2].startswith("H") else [])
            + extra
            + ["Lib.antt"]
        )
        q = subprocess.run(c, cwd=s, capture_output=True)
        t = (q.stdout + q.stderr).decode("utf8", "replace")
        kinds = [k for k in KIND.findall(t) if k not in ("note", "goal")]
        return (
            r[0],
            r[2],
            str(q.returncode),
            kinds[0] if kinds else "-",
            "panic" if "panicked at" in t else "",
            "internal"
            if re.search(r"(: Internal:|internal error|internal:)", t)
            else "",
        )


with ThreadPoolExecutor(int(os.environ.get("JOBS", "16"))) as ex:
    rows = list(ex.map(one, man))
Path(out).write_text("".join("\t".join(r) + "\n" for r in rows), encoding="utf8")
for mode in sorted(set(r[1] for r in rows)):
    rs = [r for r in rows if r[1] == mode]
    print(
        mode,
        len(rs),
        "exit 0:",
        sum(1 for r in rs if r[2] == "0"),
        "| else:",
        Counter((r[2], r[3]) for r in rs if r[2] != "0").most_common(9),
        "| panic",
        sum(1 for r in rs if r[4]),
        "internal",
        sum(1 for r in rs if r[5]),
    )
