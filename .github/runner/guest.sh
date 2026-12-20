#!/bin/bash
# Ubuntu cloud-init runs this once in the disposable guest
set -euo pipefail
trap 'systemctl poweroff --no-block' EXIT
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y --no-install-recommends build-essential ca-certificates curl git libicu74 libssl3t64 python3 rustup unzip zip zstd

cd /tmp
curl -fsSLo bazel https://github.com/bazelbuild/bazelisk/releases/download/v1.31.0/bazelisk-linux-amd64
echo '37c6c243a5a0d2cb6a16a74012c108c47ae9eb5c0455251881e66e7f393a4ce1  bazel' | sha256sum -c
install bazel /usr/local/bin/bazel
curl -fsSLo runner.tar.gz https://github.com/actions/runner/releases/download/v2.339.1/actions-runner-linux-x64-2.339.1.tar.gz
echo '54f810059f43463d2caf9d57fec2fc04fab8f57fd207c6d77be57ff7f07ba11f  runner.tar.gz' | sha256sum -c

useradd -m -s /bin/bash builder
cd /home/builder
runuser -u builder -- tar -xzf /tmp/runner.tar.gz
read -r repo token < /dev/disk/by-id/virtio-rattle-reg
runuser -u builder -- ./config.sh --unattended --ephemeral --url "https://github.com/$repo" \
  --token "$token" --name "rattle-$(cat /proc/sys/kernel/random/uuid)"
unset token
runuser -u builder -- timeout 13h ./run.sh
