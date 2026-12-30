#!/usr/bin/env bash
# Package the reviewed CLI against the exact compiler that the release job selected
set -euo pipefail

# Release verification always uses both suites. The reusable CI workflow
# supplies its two reviewed booleans explicitly, including on manual runs.
acceptance=true
accounting=true
if (($#)); then
    [[ $# == 3 && $1 == --checks && ${RECORD_RELEASE_CHECKS:-false} == false ]] || exit 2
    case "$2/$3" in
        true/true|true/false|false/true) acceptance=$2; accounting=$3 ;;
        *) echo "Invalid Tolk check selection" >&2; exit 2 ;;
    esac
fi

revision=$(git rev-parse HEAD)
test "$revision" = "$GITHUB_SHA"
source docs/install
verify_archive incoming "$revision" "$compiler" SHA256SUMS REVISION
work=$(mktemp -d)
mkdir -p "$work/source/rattle/build"
compiler="$PWD/incoming/rattle-linux-x86_64.tar.gz"
git archive "$revision" | tar -xf - -C "$work/source"
tar -xzf "$compiler" -C "$work/source/rattle/build"
asset=rattle-tolk-linux-x86_64.tar.gz
bash tools/tolk/package.sh "$work" "$PWD/candidate"
unset RATTLE_SOURCE
export RATTLE_TOLK_HOME="$work/install"
export RATTLE_ARCHIVE="$compiler" TOLK_ARCHIVE="$PWD/candidate/$asset"
accepted=skipped
accounted=skipped
if [[ $acceptance == true ]]; then
    bash tools/tolk/tests/compat/installer.sh
    snapshot=run
    if [[ ${RECORD_RELEASE_CHECKS:-} == true ]]; then
        snapshot=$(python3 .github/scripts/release_evidence.py tolk "$work/install" "$work/source/rattle/build/rattle")
    fi
    if [[ $snapshot == reuse ]]; then
        (cd tools/tolk && node tests/acceptance.ts)
    else
        npm --prefix tools/tolk run acceptance
    fi
fi
if [[ $accounting == true ]]; then
    (cd tools/tolk && node tests/compat/settlement.ts)
    jq -e --arg rev "$revision" --arg digest "$(sha256sum < "$work/source/rattle/build/rattle" | cut -d' ' -f1)" '
        .packaged == true and .revision == $rev and .compiler == $digest and .status == "pass"
    ' tools/tolk/accounting-summary.json
    accounted=success
fi
if [[ $acceptance == true ]]; then
    if [[ ${RECORD_RELEASE_CHECKS:-} == true ]]; then
        jq --slurpfile evidence "$RUNNER_TEMP/extended-checks/tolk.json" '.extendedChecks=$evidence[0]' \
            tools/tolk/verification-summary.json > candidate/verification-summary.json
    else
        cp tools/tolk/verification-summary.json candidate/
    fi
    cp incoming/{SHA256SUMS,rattle-linux-x86_64.tar.gz} "$work/"
    cp candidate/{SHA256SUMS.tolk,rattle-tolk-linux-x86_64.tar.gz,verification-summary.json} "$work/"
    bash tools/tolk/tests/compat/installer.sh "$work" "$revision"
    jq -e --arg rev "$revision" '
        .revision==$rev and .status=="pass" and .skipped==[] and
        (.tests|length)==20 and all(.tests[]; .status=="pass")
    ' candidate/verification-summary.json
    accepted=success
fi
if (($#)); then
    printf 'acceptance=%s\naccounting=%s\n' "$accepted" "$accounted" >> "${GITHUB_OUTPUT:?}"
fi
