#!/usr/bin/env python3
# Copyright 2026 Anthropic PBC
# SPDX-License-Identifier: Apache-2.0

# plant.py SRC LABEL DST : CAN THE INSTRUMENT SEE A FAILURE? One folder of SRC (a set that LABEL has run and sort.py sorted) is copied to DST with LABEL's reports as label 'clean';
# then three faults are planted in DST's texts, each in a family of its own that was clean: (1) an instance's body is changed in set e, in the instance and in its copy: TERM must fail, the controls pass;
# (2) an instance's body is made ill-typed in set v: VERDICT must fail; (3) a witness of σ is made ill-typed in set v: the instance must be VOID. plant.sh then runs label 'planted' and holds the two against each other.
import json
import os
import re
import shutil
import sys
from pathlib import Path

SRC, L, DST = sys.argv[1:4]
meta = json.loads(Path(SRC + "/meta.json").read_text())
with open("%s/fam-%s.tsv" % (SRC, L)) as source:
    fam = {l.split("\t")[0]: l.rstrip("\n").split("\t") for l in source}
good = (
    lambda m: fam[str(m["fid"])][3:6] == ["admitted", "-", "-"]
    and m["form"][0] == "c"
    and " = zero" in m["decl"]
    and len(m["parts"]) > 1
    and m["parts"][1]["sub"][3] == "t"
    and m["parts"][1]["sub"][0] not in ("oi", "oj", "oφ")
)
import collections

cnt = collections.Counter(m["folder"] for m in meta if good(m))
folder = sorted(f for f, n in cnt.items() if n >= 3)[
    0
]  # the first folder with three clean families by clauses
M = [m for m in meta if m["folder"] == folder]
shutil.rmtree(DST, ignore_errors=True)
for k in "ve":
    os.makedirs("%s/%s/%s" % (DST, k, folder))
    for a, b in (
        ("Lib.antt", "Lib.antt"),
        ("antt-project.json", "antt-project.json"),
        (L + ".json", "clean.json"),
        (L + ".err", "clean.err"),
    ):
        shutil.copy(
            "%s/%s/%s/%s" % (SRC, k, folder, a), "%s/%s/%s/%s" % (DST, k, folder, b)
        )
    w = Path("%s/%s/way-%s.txt" % (SRC, k, L)).read_text().split("\n")
    w[2] = "texts (planted on purpose)"
    Path("%s/%s/way-clean.txt" % (DST, k)).write_text("\n".join(w))
with open(DST + "/meta.json", "w") as output:
    json.dump(M, output, ensure_ascii=False)
ok = [m for m in M if good(m)]
assert len(ok) >= 3, len(ok)


def edit(k, pat, old, new, times):
    p = "%s/%s/%s/Lib.antt" % (DST, k, folder)
    ls = Path(p).read_text().split("\n")
    n = 0
    for i, l in enumerate(ls):
        if re.match(pat, l) and old in l and n < times:
            ls[i] = l.replace(old, new)
            n += 1
    assert n == times, (pat, n)
    Path(p).write_text("\n".join(ls))


f1, f2, f3 = ok[0], ok[1], ok[2]
lab = lambda f: f["parts"][1]["label"]
edit("e", r"^  g%d-%s .* = zero$" % (f1["fid"], lab(f1)), " = zero", " = suc zero", 1)
edit("e", r"^  i%d-%s .* = zero$" % (f1["fid"], lab(f1)), " = zero", " = suc zero", 1)
edit("v", r"^  g%d-%s .* = zero$" % (f2["fid"], lab(f2)), " = zero", " = record {}", 1)
edit("v", r"^  w%d-%s = " % (f3["fid"], lab(f3)), " = ", " = kI ", 1)
Path(DST + "/folder.txt").write_text(folder)
print(
    "planted: TERM in family %d at %s; VERDICT in %d at %s; VOID in %d at %s"
    % (f1["fid"], lab(f1), f2["fid"], lab(f2), f3["fid"], lab(f3))
)
