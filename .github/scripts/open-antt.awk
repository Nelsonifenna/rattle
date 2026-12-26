# Print only row IDs from the release checkout. A row can share its cause with another row.
BEGIN {
    FS = " [|] "
    kinds = "FSNQ-"
    kind["-"] = "No kind assigned in the record"
    kind["F"] = "AnTT accepted a false statement or missed an assumption"
    kind["S"] = "The result was stale or the text had another meaning"
    kind["N"] = "AnTT missed a rule"
    kind["Q"] = "A query gave a wrong answer"
}

/^\| / {
    open_row = ($NF ~ /^open([ (]|$)/)
    id = substr($1, 3)
    # The summary table has a heading called open. The old kernel rows have no kind.
    if (id !~ /^[A-Z][0-9]/ && !(open_row && NF == 5)) next
    if (!open_row && NF == 4) next
    key = $(NF - 1)
    if (NF != 5 || id !~ /^[A-Z][0-9][0-9a-z-]*$/ || seen[id]++ || !(key in kind)) {
        invalid = 1
        next
    }
    rows[key]++
    if (open_row) ids[key] = ids[key] (count[key]++ ? ", " : "") id
}

END {
    for (key in kind) {
        if (key != "-" && !rows[key]) invalid = 1
    }
    if (invalid) {
        print "Check the row IDs and kinds in antt/docs/soundness-record.md" > "/dev/stderr"
        exit 1
    }
    print "<details>"
    print "<summary>Open AnTT rows by kind</summary>"
    for (i = 1; i <= length(kinds); i++) {
        key = substr(kinds, i, 1)
        if (!count[key]) continue
        printf "\n- **%s** (%d) %s\n\n  %s\n", key, count[key], kind[key], ids[key]
    }
    print "\n</details>"
}
