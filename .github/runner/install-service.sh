#!/usr/bin/env bash
# Run as the desktop user after reviewing the pinned workflow and service files
set -euo pipefail
cd "$(dirname "$0")"
umask 077
owner=$(gh api user --jq .login)
account=$(id -un)
[[ $owner =~ ^[a-zA-Z0-9-]+$ && $account =~ ^[a-z_][a-z0-9_-]*$ ]]
repo=$owner/rattle-builder
pin=$(gh api "repos/$repo/commits/main" --jq .sha)
gh api "repos/$repo/contents/.github/workflows/build.yml?ref=$pin" \
  -H 'Accept: application/vnd.github.raw+json' | cmp - build.yml
config=$(gh api "repos/$repo" | jq -e --arg pin "$pin" \
  'select(.private and .permissions.admin) | {owner: .owner.login, id, pin: $pin}')
dir=$HOME/.local/share/rattle-service
units=$HOME/.config/systemd/user
mkdir -p "$dir" "$units" "$HOME/.local/bin" "$HOME/.local/state/rattle-builder"
sed "s/@OWNER@/$owner/g" accept-job > "$dir/accept-job"
sed "s/@OWNER@/$account/g" rattle-vm.socket > "$dir/rattle-vm.socket"
sudo -v
sudo install -d /usr/local/lib/rattle-vm
sudo install -m 755 vm.sh "$dir/accept-job" /usr/local/lib/rattle-vm/
sudo install -m 644 guest.sh network.nft /usr/local/lib/rattle-vm/
sudo install -m 644 "$dir/rattle-vm.socket" rattle-vm@.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now rattle-vm.socket
printf '%s\n' "$config" > "$dir/builder.json"
install -m 700 bridge.py "$dir/rattle-build"
ln -sfn "$dir/rattle-build" "$HOME/.local/bin/rattle-build"
install -m 600 rattle-builder.service rattle-builder.timer "$units/"
systemctl --user daemon-reload
systemctl --user enable --now rattle-builder.timer
