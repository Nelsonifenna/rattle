#!/usr/bin/env bash
set -euo pipefail

cd rattle
bazel test --jobs=2 --define checked=off //tests/programs/cat:cat_test
cd build
git rev-parse HEAD > REVISION
tar -czf rattle-linux-x86_64.tar.gz rattle notices REVISION
sha256sum rattle-linux-x86_64.tar.gz > SHA256SUMS
