# Private builds from GitHub Release

Start [Release](https://github.com/ever-guild/rattle/actions/workflows/release.yml) on `main`, choose `source=private` and follow the public steps through verification and publication

| Source | Result |
|---|---|
| `private` | Reuse a verified build of this commit or request a fresh VM |
| `auto` | Prefer an exact private build, then [build on GitHub](../../CONTRIBUTING.md#releases) with an attested compiler when eligible |
| `github` | Build on GitHub without checking the private repository |

Leave both run IDs empty for normal builds, use `private_run` only to select a completed private run or `stage1_run` for a hosted retry

The [desktop service](bridge.py) checks for requests every minute after login and accepts only a manual Release from the configured owner on public main

It links the private job to the public run ID, attempt and revision, the public workflow reads progress with a read-only token and checks the archive before signing

The public workflow waits up to 15 minutes for the host to accept a request, check `journalctl --user -u rattle-builder.service` if it times out

| Workers | VM | Minimum available host memory |
|---|---|---|
| 5 | 5 vCPU, 32 GiB | 38 GiB |
| 7 | 7 vCPU, 40 GiB | 46 GiB |

After a reboot sign in to Ubuntu to restart an interrupted build from scratch while its public Release is still active

## Prepare the host once

Use Ubuntu 24.04 with AMD64, AVX2, KVM, systemd-resolved on `127.0.0.53` and 54 GiB free on `/arch`

Review the [installer](install-service.sh), [network rules](network.nft), [VM](vm.sh) and [guest](guest.sh) from a trusted checkout before running these commands from the repository root

```sh
sudo apt install qemu-system-x86 qemu-utils cloud-image-utils genisoimage nftables ubuntu-keyring jq
sudo useradd --system --user-group --groups kvm --home-dir /arch/rattle-vm --shell /usr/sbin/nologin rattle-vm
sudo install -d -m 700 -o rattle-vm -g rattle-vm /arch/rattle-vm
gh auth status
.github/runner/init.sh
.github/runner/install-service.sh
```

[Setup](init.sh) creates `YOUR_LOGIN/rattle-builder` with just [build.yml](build.yml) and pins it in the [private-builder environment](https://github.com/ever-guild/rattle/settings/environments) restricted to `main`

Create a short-lived [fine-grained token](https://github.com/settings/personal-access-tokens/new) for that private repository only with Actions read access and default metadata access, then paste it at the hidden prompt

```sh
gh secret set BUILDER_READ_TOKEN -R ever-guild/rattle -e private-builder
```

Use `rattle-build 5` or `rattle-build 7` to dispatch a public build without publishing

## Trust boundary

Keep the [one-job runner](https://docs.github.com/en/actions/reference/runners/self-hosted-runners#ephemeral-runners-for-autoscaling) in a dedicated private repository with no collaborators, extra workflows or secrets

The VM receives a temporary registration token and no shared folders, SSH agent or publishing credentials, only Cargo and Bazel downloads persist in the private Actions cache

The [filter](network.nft) blocks host addresses, private ranges and IPv6, disconnect VPNs and add any publicly routed internal networks before use

The [attestation](https://github.com/ever-guild/rattle/attestations) identifies the release workflow and the digests it signed after verification, a compromised builder can still produce a malicious binary
