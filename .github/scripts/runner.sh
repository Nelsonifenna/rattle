#!/usr/bin/env bash
set -euo pipefail

grep -qw avx2 /proc/cpuinfo
# Resolving std alone takes 17 GB on a 16 GB hosted runner
if (( $(awk '/^MemTotal:|^SwapTotal:/ { sum += $2 } END { print sum }' /proc/meminfo) < 28000000 )); then
  # Leave room for Bazel and Cargo on the disposable GitHub VM
  [[ ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
  # Avoid deleting large toolchains when the runner already has space for swap and build outputs.
  if (( $(df -Pk / | awk 'NR == 2 { print $4 }') < 32 * 1024 * 1024 )); then
    sudo rm -rf /usr/local/lib/android/sdk /usr/share/dotnet
  fi
  sudo fallocate -l 12G /rattle.swap
  sudo chmod 600 /rattle.swap
  sudo mkswap /rattle.swap
  sudo swapon /rattle.swap
fi
free -h
df -h . /mnt
(cd antt && rustup target add x86_64-unknown-linux-musl)
