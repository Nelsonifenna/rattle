#!/usr/bin/env bash
# Build and reinstall the CLI in a disposable workspace with a matching compiler checkout
set -euo pipefail

work=$1
destination=$2
revision=$(cat "$work/source/rattle/build/REVISION")
mkdir -p "$work/tool/fixtures" "$work/install"
cp -R tools/tolk/{schemas,src,README.md,ACCEPTANCE.md,UPSTREAM.md,package.json,package-lock.json} LICENSE NOTICE "$work/tool/"
cp tools/tolk/fixtures/{baseline.json,MODULE.bazel} "$work/tool/fixtures/"
tar -C tools/tolk --exclude=.rattle-tolk --exclude=.rattle --exclude='bazel-*' --exclude=MODULE.bazel.lock -cf - examples | tar -xf - -C "$work/tool"
cp "$work/source/rattle/build/REVISION" "$work/tool/"
bin_hash=$(sha256sum "$work/source/rattle/build/rattle" | cut -d' ' -f1)
(
    cd "$work/tool"
    for lock in examples/*/verification/toolchain.lock.json; do
        jq --arg rev "$revision" --arg hash "$bin_hash" '.revision=$rev | .compiler=$hash' "$lock" > "$lock.tmp"
        mv "$lock.tmp" "$lock"
    done
    npm ci --omit=dev --no-bin-links --ignore-scripts --no-audit --no-fund
)
mkdir -p "$destination"
asset=rattle-tolk-linux-x86_64.tar.gz
tar -czf "$destination/$asset" -C "$work/tool" .
(
    cd "$destination"
    sha256sum "$asset" > SHA256SUMS.tolk
    sha256sum --check SHA256SUMS.tolk
    tar -xzf "$asset" -C "$work/install"
    cmp "$work/install/REVISION" "$work/source/rattle/build/REVISION"
)
