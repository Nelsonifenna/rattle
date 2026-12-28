#!/usr/bin/env bash
set -euo pipefail

tools="$RUNNER_TEMP/tolk-tools"
mkdir -p "$tools"
cd "$tools"
if [[ ${1:-} != bazel ]]; then
    if ! command -v xmllint >/dev/null; then
        sudo apt-get update
        sudo apt-get install -y libxml2-utils
    fi
    curl -fsSL https://github.com/ton-blockchain/acton/releases/download/v1.2.1/acton-x86_64-unknown-linux-gnu.tar.gz -o acton.tgz
    echo '490d6763dcfe148e9c8346e3d56c398e950552d329a768b7e9168d4dd54afe3f  acton.tgz' | sha256sum --check
    tar -xzf acton.tgz ./acton
fi
curl -fsSL https://releases.bazel.build/9.3.1/release/bazel-9.3.1-linux-x86_64 -o bazel
echo '7f775b54bbec487efaf0f49ccda1d2ed02cd34f582edfdd6aeeec76e39ef585c  bazel' | sha256sum --check
chmod +x bazel
echo "$tools" >> "$GITHUB_PATH"
