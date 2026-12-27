#!/usr/bin/env bash
# Check build-time manifests in a temporary copy of the committed sources.
set -euo pipefail

tmp=$(mktemp -d "${RUNNER_TEMP:-/tmp}/cargo-workspaces.XXXXXXXX")
if [[ ${1:-} == --codeql ]]; then
    # CodeQL reads the manifests after this step. Keep the SDK in RUNNER_TEMP
    # and edit only the disposable checkout of this job.
    [[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
    [[ $PWD == "${GITHUB_WORKSPACE:?}" ]]
else
    trap 'rm -rf -- "$tmp"' EXIT
    mkdir "$tmp/source"
    git archive HEAD antt rattle/bootstrap/image rattle/compiler/antt-facade \
        tools/contracts/adapters/acki tools/contracts/templates | tar -x -C "$tmp/source"
    cd "$tmp/source"
fi

archive=avm-sdk-linux-x86_64.tar.gz
release=avm-dev-7df503c0d9af-sdk-da280e8cb8c6
curl -fsSL --retry 3 "https://github.com/gosh-sh/avm-sdk/releases/download/$release/$archive" -o "$tmp/$archive"
echo "3f82897bcf56c8c97090d4897e97eb14724dd800f81890ac3a907173a4409d37  $tmp/$archive" | sha256sum --check
tar -xzf "$tmp/$archive" -C "$tmp" avm-sdk-linux-x86_64/{Cargo.toml,Cargo.lock,LICENSE.md,crates,host}
sdk="$tmp/avm-sdk-linux-x86_64"

# Resolve the same sources as lay_out_image without building the compiler.
# Stable Cargo cannot parse the nightly release-only trim-paths setting.
image=rattle/bootstrap/image
sed -i -e '/^cargo-features = \["trim-paths"\]$/d' -e '/^trim-paths = "all"$/d' \
    -e 's|"antt/crates/|"../../../antt/crates/|g' \
    -e 's|"facade/src/lib.rs"|"../../compiler/antt-facade/src/lib.rs"|' "$image/Cargo.toml"
printf '\n[workspace]\n' >> "$image/for-antt/Cargo.toml"
for manifest in "$image"/{,for-antt/}Cargo.toml; do
    echo "Checking $manifest"
    cargo metadata --format-version 1 --manifest-path "$manifest" > /dev/null
done

# Resolve the guest and stand dependencies against the verified SDK.
for manifest in tools/contracts/{adapters/acki/{batch,boundary,escrow,memory,rent,routing,stand},templates/{acki,acki-worker}}/Cargo.toml; do
    sed -i -e "s|\.\./\.\./crates/avm-contract-sdk|$sdk/crates/avm-contract-sdk|" \
        -e "s|\.\./host/node/libs/|$sdk/host/node/libs/|" "$manifest"
    echo "Checking $manifest"
    cargo metadata --format-version 1 --locked --manifest-path "$manifest" > /dev/null
done
