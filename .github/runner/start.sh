#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
config=/usr/local/lib/rattle-vm
repo=${1:?Usage: start.sh OWNER/REPO REVIEWED_SHA [5|7]}
revision=${2:?Pass the full reviewed main SHA}
jobs=${3:-5}
case $jobs in
  5) ram=32 ;;
  7) ram=40 ;;
  *) echo 'Choose 5 or 7 workers' >&2; exit 2 ;;
esac
if (( $(awk '/^MemAvailable:/ {print $2}' /proc/meminfo) < (ram + 6) * 1024 * 1024 )); then
  echo "Free at least $((ram + 6)) GiB of RAM before starting" >&2
  exit 1
fi
space=$(df -Pk /arch/rattle-vm | awk 'END {print $4}')
if (( space < 54 * 1024 * 1024 )); then
  echo 'Free at least 54 GiB on /arch before starting' >&2
  exit 1
fi
for tool in cloud-localds genisoimage qemu-img qemu-system-x86_64 gpgv; do command -v "$tool"; done
[[ $repo =~ ^[a-zA-Z0-9-]+/[a-zA-Z0-9_.-]+$ && $revision =~ ^[0-9a-f]{40}$ ]]
[[ $repo == "$(gh api user --jq .login)/rattle-builder" ]]
[[ $(gh api repos/ever-guild/rattle/commits/main --jq .sha) == "$revision" ]]
[[ $(gh api "repos/$repo" --jq '.private and .permissions.admin and .default_branch == "main"') == true ]]
[[ $(gh api "repos/$repo/actions/workflows" --jq '.total_count') == 1 ]]
gh api "repos/$repo/contents/.github/workflows/build.yml?ref=main" -H 'Accept: application/vnd.github.raw+json' | cmp - build.yml
if [[ $(gh api "repos/$repo/actions/runs?status=queued" --jq .total_count) != 0 ]]; then
  echo 'Cancel queued private builds before starting another VM' >&2
  exit 1
fi
for file in vm.sh guest.sh network.nft; do cmp "$file" "$config/$file"; done
sudo -u rattle-vm test -w /dev/kvm
sudo nft -f "$config/network.nft"
gh workflow run build.yml -R "$repo" --ref main -f revision="$revision" -f jobs="$jobs"
gh api --method POST "repos/$repo/actions/runners/registration-token" --jq .token |
  sudo -n -H -u rattle-vm "$config/vm.sh" "$repo" "$jobs" "$ram"
echo "Check https://github.com/$repo/actions before importing the build"
