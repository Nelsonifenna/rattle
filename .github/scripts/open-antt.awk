# Print only row IDs from the release checkout. A row can share its cause with another row.
BEGIN {
    kind["F"] = "AnTT accepted a false statement or missed an assumption"
    kind["S"] = "The result was stale or the text had another meaning"
    kind["N"] = "AnTT missed a rule"
    kind["Q"] = "A query gave a wrong answer"
}

/^\| / && match($0, / \| [FSNQ] \| /) {
    id = $2
    key = substr($0, RSTART + 3, 1)
    if (id !~ /^[A-Z][0-9][0-9a-z-]*$/ || seen[id]++) invalid = 1
    rows[key]++
    if (substr($0, RSTART + RLENGTH) ~ /^open([ (]|$)/) {
        ids[key] = ids[key] (count[key]++ ? ", " : "") id
    }
}

END {
    for (key in kind) {
        if (!rows[key]) invalid = 1
    }
    if (invalid) {
        print "Check the row IDs and kinds in antt/docs/soundness-record.md" > "/dev/stderr"
        exit 1
    }
    print "<details>"
    print "<summary>Open AnTT rows by kind</summary>"
    for (i = 1; i <= 4; i++) {
        key = substr("FSNQ", i, 1)
        if (!count[key]) continue
        printf "\n- **%s** (%d) %s\n\n  %s\n", key, count[key], kind[key], ids[key]
    }
    print "\n</details>"
}
