#!/usr/bin/env bash
# Install a verified Linux SDK into a fresh directory.
set -euo pipefail
case "${1:?SDK version}" in
  0.7.7)
    tag=avm-dev-7df503c0d9af-sdk-da280e8cb8c6
    digest=3f82897bcf56c8c97090d4897e97eb14724dd800f81890ac3a907173a4409d37 ;;
  0.7.4)
    tag=avm-dev-3875e2abc74a-sdk-54ec233286ad
    digest=07d2b82c9252e67ff20e9438aa147bfd9b2cc3b6e628928a9ac6214a8c543342 ;;
  *) exit 2 ;;
esac
mkdir "${2:?SDK directory}"
cd "$2"
curl -fsSL --retry 3 "https://github.com/gosh-sh/avm-sdk/releases/download/$tag/avm-sdk-linux-x86_64.tar.gz" -o sdk.tar.gz
echo "$digest  sdk.tar.gz" | sha256sum --check
tar -xzf sdk.tar.gz --strip-components=1
