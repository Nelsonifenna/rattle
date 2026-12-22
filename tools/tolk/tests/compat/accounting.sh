#!/usr/bin/env bash
# Compare a full recount with component replacement on the public domain
set -euo pipefail
awk '
function pos(x) { return x>0 ? x : 0 }
function fits(t,old,fresh) { return old<=t && t+fresh<=cap+old }
function check(ok) { if (!ok) exit 1 }
BEGIN {
    cap=3
    for (a=-cap; a<=cap; a++) for (b=-cap; b<=cap; b++) {
        p=pos(a)+pos(b)
        n=pos(-a)+pos(-b)
        if (p>cap || n>cap) continue
        states++
        for (slot=0; slot<2; slot++) for (delta=-6; delta<=6; delta++) {
            if (!delta) continue
            old=slot ? b : a
            other=slot ? a : b
            freshValue=old+delta
            np=pos(other)+pos(freshValue)
            nn=pos(-other)+pos(-freshValue)
            check(np+pos(old)==p+pos(freshValue) && nn+pos(-old)==n+pos(-freshValue))
            accept=fits(p,pos(old),pos(freshValue)) && fits(n,pos(-old),pos(-freshValue))
            check(accept==(np<=cap && nn<=cap))
            if (accept) committed++
            else {
                refused++
                if (pos(freshValue)<=cap && pos(-freshValue)<=cap) shared++
                restored=pos(old)-pos(-old)
                check(restored==old && pos(restored)+pos(other)==p && pos(-restored)+pos(-other)==n)
            }
            if (old*freshValue<0) crossings[accept,freshValue>0]++
        }
    }
    for (t=0; t<=cap; t++) for (old=0; old<=cap; old++) for (freshValue=0; freshValue<=cap; freshValue++) {
        matches=0
        for (r=0; r<=cap; r++) if (old<=t && r+old==t+freshValue) matches++
        check(matches==fits(t,old,freshValue))
    }
    check(states==37 && committed==332 && refused==556 && shared==112)
    for (i=0;i<2;i++) check(crossings[1,i]==54 && crossings[0,i]==70)
    print states " states, " committed " accepted, " refused " refused, " shared " at the shared limit alone"
}'
