# Contributing to the Rattle research fork

Target [ever-guild/rattle main](https://github.com/ever-guild/rattle/tree/main) when opening a pull request

1. [Report a bug or propose an experiment](https://github.com/ever-guild/rattle/issues/new/choose) before changing language semantics, proof assumptions or public interfaces
2. Keep each pull request focused on one result and include a minimal example or regression test
3. Run the relevant [Rattle tests](rattle/README.md#testing) or [AnTT checks](antt/README.md), share the commands and results and list any checks you skipped
4. Record user-visible changes under [Unreleased](CHANGELOG.md#unreleased) and explain any change to the [trusted base](rattle/docs/THREAT_MODEL.md)

[Checks](.github/workflows/checks.yml) run on pull requests, a full bootstrap is optional for contributors

## Releases

[Release](https://github.com/ever-guild/rattle/actions/workflows/release.yml) runs on [main](https://github.com/ever-guild/rattle/tree/main) with a [SemVer](https://semver.org/) core such as `1.0.0`

| Mode | Result |
|---|---|
| `build` | Downloadable compiler artifact without a tag |
| `alpha` | Next alpha for this core, starting at `1.0.0-alpha.0` |
| `stable` | The exact core, with or without a prior alpha |

Both channels publish regular GitHub releases marked [Latest](https://github.com/ever-guild/rattle/releases/latest) with `-alpha.N` reserved for experimental builds

Set `expected` to the exact tag for publication, e.g. `1.0.0-alpha.2`, or leave it empty for `build`

`auto` prefers a completed [private build](.github/runner/) of this commit

For hosted builds and alphas, `auto` verifies the attestation for both files from Latest when its tag is an ancestor of main

- Unchanged `antt`, `rattle` and `x86-model` – test and repackage the same compiler
- Changed sources – [trust that compiler for stage 1](rattle/bootstrap.sh) and compare stages 4 and 5

A failed attestation stops the run

Stable hosted builds and builds without an eligible release start from source

Choose `github` for a full bootstrap on GitHub or `private` to start a VM when no matching archive exists, follow the build, tests and attestation in the same public Release run

To retry packaging within two days, set `stage1_run` to an earlier Release run ID from main with unchanged compiler inputs

Use a patch for compatible fixes, a minor version for compatible additions and a major version for breaking changes to the language or CLI

Move the release notes from Unreleased to the version heading before publishing

## Upstream

[Sync upstream](.github/workflows/sync.yml) checks [Anthropic Rattle](https://github.com/anthropics/rattle) weekly and on demand, keeping one pull request open while changes are pending

Review the diff, run the relevant checks and use a merge commit to preserve upstream ancestry
