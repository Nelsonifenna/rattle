# Build Rattle in a disposable VM

[Release](https://github.com/ever-guild/rattle/actions/workflows/release.yml) selects a compiler by the exact main commit

| Source | Result |
|---|---|
| `auto` | Reuse the newest eligible private build or build on GitHub if none is available |
| `github` | Build on GitHub without checking the private repository |
| `private` | Require an eligible private build and stop if none is available |

Only a dedicated private repository can queue work on this [one-job runner](https://docs.github.com/en/actions/reference/runners/self-hosted-runners#ephemeral-runners-for-autoscaling), keep it private with no collaborators, extra workflows or secrets

## Prepare the host once

Use Ubuntu 24.04 with AMD64, AVX2, KVM, systemd-resolved on `127.0.0.53` and 54 GiB free on `/arch`

Review [the launcher](start.sh), [network rules](network.nft), [VM](vm.sh) and [guest](guest.sh) from a trusted checkout of main before running these commands from the repository root

```sh
sudo apt install qemu-system-x86 qemu-utils cloud-image-utils genisoimage nftables ubuntu-keyring
sudo useradd --system --user-group --groups kvm --home-dir /arch/rattle-vm --shell /usr/sbin/nologin rattle-vm
sudo install -d -m 700 -o rattle-vm -g rattle-vm /arch/rattle-vm
sudo install -d /usr/local/lib/rattle-vm
sudo install -m 755 .github/runner/vm.sh /usr/local/lib/rattle-vm/
sudo install -m 644 .github/runner/{guest.sh,network.nft} /usr/local/lib/rattle-vm/
gh auth status
.github/runner/init.sh
```

[Setup](init.sh) creates `YOUR_LOGIN/rattle-builder` with just [build.yml](build.yml) and pins its repository and commit in the [private-builder environment](https://github.com/ever-guild/rattle/settings/environments) restricted to the `main` branch

Create a short-lived [fine-grained token](https://github.com/settings/personal-access-tokens/new) for that private repository only with **Actions → Read-only** and the default metadata access, then paste it at the hidden prompt

```sh
gh secret set BUILDER_READ_TOKEN -R ever-guild/rattle -e private-builder
```

## Run one build

Review the exact public main commit, including the scripts it runs, and cancel any stale jobs in the private repository before starting

| Workers | VM | Minimum available host memory |
|---|---|---|
| 5 | 5 vCPU, 32 GiB | 38 GiB |
| 7 | 7 vCPU, 40 GiB | 46 GiB |

```sh
git log -1
.github/runner/start.sh "$(gh api user --jq .login)/rattle-builder" "$(git rev-parse HEAD)" 5
```

Keep the terminal open and the host awake until the VM exits, then check the private Actions run for success

Within two days run [Release](https://github.com/ever-guild/rattle/actions/workflows/release.yml) on the same main commit with `source=private` and both run IDs empty, try `build` before `alpha` or `stable`

Set `private_run` only to select a specific run in `auto` or `private`, use `stage1_run` separately for hosted retries

Release checks available artifacts once and leaves VM startup to the local launcher

## Trust boundary

The dedicated host account can reach the system DNS stub and public IPv4 web ports, the [filter](network.nft) blocks host addresses, private ranges and IPv6, disconnect VPNs and add any publicly routed internal networks before use

The VM receives a temporary registration token and no shared folders, SSH agent or publishing credentials, only Cargo and Bazel downloads persist in the private Actions cache

GitHub checks the pinned workflow, source revision, checksum and archive layout before publishing, a compromised builder can still produce a malicious binary

If setup fails, cancel the queued job, check the private repository for [stale runners](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/remove-runners) and inspect any leftover `/arch/rattle-vm/job.*` directories after QEMU stops

To disable imports revoke the token and remove `BUILDER_READ_TOKEN`, keep the public repository free of [self-hosted runners](https://docs.github.com/en/actions/reference/security/secure-use#hardening-for-self-hosted-runners)
