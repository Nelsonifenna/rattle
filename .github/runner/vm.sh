#!/usr/bin/env bash
# Run as the dedicated host account, with a registration token on stdin
set -euo pipefail
umask 077
[[ $(id -un) == rattle-vm && -r /dev/kvm && -w /dev/kvm ]]
guest=$(realpath "$(dirname "$0")/guest.sh")
cd /arch/rattle-vm
work=$(mktemp -d "$PWD/job.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
cd "$work"
read -r token
[[ -n $token ]]
printf '%s %s\n' "$1" "$token" > registration
unset token
truncate -s 512 registration

base=https://cloud-images.ubuntu.com/noble/current
image=noble-server-cloudimg-amd64.img
for file in SHA256SUMS SHA256SUMS.gpg "$image"; do
  curl -fsSLO --retry 3 "$base/$file"
done
gpgv --keyring /usr/share/keyrings/ubuntu-cloudimage-keyring.gpg SHA256SUMS.gpg SHA256SUMS
awk -v path="*$image" '$2 == path { print }' SHA256SUMS | sha256sum -c
qemu-img resize -f qcow2 "$image" 48G
cloud-localds seed.img "$guest"
echo "Guest console in $work/console.log until shutdown"
timeout 14h qemu-system-x86_64 -enable-kvm -cpu host -smp "$2" -m "${3}G" \
  -sandbox on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny \
  -no-reboot -display none -monitor none -serial file:console.log \
  -nic user,model=virtio-net-pci,ipv6=off \
  -drive "file=$image,format=qcow2,if=none,id=os" \
  -device virtio-blk-pci,drive=os,bootindex=1 \
  -drive file=registration,id=reg,format=raw,if=none,readonly=on \
  -device virtio-blk-pci,drive=reg,serial=rattle-reg \
  -drive file=seed.img,format=raw,if=virtio,readonly=on
