#!/usr/bin/env bash
# Compare the port with the upstream contracts in a fresh local emulator
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
rev=d9138cb24f03b53522774351aceb38c51a047eee
curl --proto '=https' -fsSL --retry 3 "https://codeload.github.com/evaafi/contracts/tar.gz/$rev" -o upstream.tar.gz
echo 'a4d15839ebb894456eaf9ead284b81c0032ffdd366d5d0ad1197cc2c96542980  upstream.tar.gz' | sha256sum --check
tar -xzf upstream.tar.gz --strip-components=1 "contracts-$rev/contracts" "contracts-$rev/LICENSE.md"
cmp LICENSE.md "$root/LICENSE.md"
cp "$root/reference"/package*.json .
npm ci --ignore-scripts --no-audit --no-fund
mkdir -p port/{fixtures,tests}
for name in master user blank; do
    node_modules/.bin/func-js --require-version 0.4.6 --boc "port/fixtures/$name.boc" "contracts/$name.fc"
done
cp -R "$root"/{Acton.toml,contracts,LICENSE.md} port/
cp "$root/tests/books.tolk" port/tests/
cp "$root/reference/positions.tolk.in" port/tests/positions.test.tolk
cd port
acton build --clear-cache
acton test --no-studio-reporting --fuzz-seed 42 --reporter junit --junit-path build/junit
test "$(xmllint --nonet --xpath 'count(//testcase)=2 and not(//failure|//error|//skipped)' build/junit/*.xml)" = true
echo 'Both implementations passed the position and rounding checks'
