# Contributing to the Rattle research fork

Target [ever-guild/rattle main](https://github.com/ever-guild/rattle/tree/main) when opening a pull request

1. [Report a bug or propose an experiment](https://github.com/ever-guild/rattle/issues/new/choose) before changing language semantics, proof assumptions or public interfaces
2. Keep each pull request focused on one result and include a minimal example or regression test
3. Run the relevant [Rattle tests](rattle/README.md#testing) or [AnTT checks](antt/README.md), share the commands and results and list any checks you skipped
4. Record user-visible changes under [Unreleased](CHANGELOG.md#unreleased) and explain any change to the [trusted base](rattle/docs/THREAT_MODEL.md)

[Checks](.github/workflows/checks.yml) runs on every pull request targeting `main`. The [locked Nix graph](docs/ci/architecture.md) compares the inputs on both sides of the tested change. `CI / verified` checks that every selected job reported a successful result

An edit to the root README alone selects documentation. Landing page changes also trigger the separate Lighthouse audit. Markdown can supply inputs to other checks, including Tolk packages and contract evidence

Once your base contains the graph, stage new files and run `python3 -B .github/scripts/nix_ci.py explain origin/main` to preview selection. The migration PR and the explicit fallback use the [Bazel job graph](ci.bzl), which you can preview with `bazel run //tools/ci -- affected origin/main HEAD`

The [installer](docs/install) and [Tolk spec](spec/tolk.spec.md) have their own tests

Run [Checks](https://github.com/ever-guild/rattle/actions/workflows/checks.yml) manually for the full suite, a local bootstrap is optional

## Preview the documentation

When a pull request changes the public site, open **View deployment** for `docs-preview-<number>`. Check the short commit ID in the toolbar before sharing a link to a chapter

See [documentation previews](docs/ci/previews.md) for the local browser check and how previews expire

## Check the landing page

[Lighthouse CI](.github/workflows/lighthouse.yml) runs three mobile audits in Chrome when a pull request or push to `main` changes [the landing page](docs/index.html), [its icon](docs/rattle.svg), [the audit configuration](lighthouserc.js) or the workflow itself

Chrome applies [Slow 4G and a 4× CPU slowdown](https://github.com/GoogleChrome/lighthouse/blob/main/docs/throttling.md) during each page load

Each run must score 100 for Performance, Accessibility, Best Practices and SEO

Run the same checks from the repository root with Node.js 24 and Chrome

```bash
npm exec --yes --ignore-scripts --no-audit --no-fund --package=@lhci/cli@0.18.0 -- lhci autorun
node lighthouserc.js
```

The [checks](lighthouserc.js) compare the inline script and style with their hashes in the Content Security Policy

After editing either block, review the change and copy the new directive from the error into `docs/index.html`

Lighthouse treats the CSP audit as informational, so the second command checks the findings in all three reports

The check accepts only the suggestions to move the policy to an HTTP header and to allow inline scripts in older browsers

Local reports stay in `.lighthouseci/`

The job summary shows all four scores for each run and links to a temporary public report

GitHub keeps all three HTML and JSON reports for seven days, including failed checks

## Releases

[Release](https://github.com/ever-guild/rattle/actions/workflows/release.yml) runs on [main](https://github.com/ever-guild/rattle/tree/main) with a [SemVer](https://semver.org/) core such as `1.0.0`

Fetch main and run `bazel run //tools/ci -- release --inspect` to find an active or successful build with matching compiler, Tolk and WASM sources. The default `release` command avoids another dispatch when it finds one. Matching sources on a different revision do not authorize publication

For a new release candidate run `bazel run //tools/ci -- release --full` or select `build` with `full_checks`. After the installed checks and rollback pass, select `alpha` with `source=auto`, `version=1.0.0`, `expected=1.0.0-alpha.3` and the successful `candidate_run` ID on that same main revision

[Alpha.3](https://github.com/ever-guild/rattle/milestone/1) covers [browser execution, threads, WASI and declared host calls](spec/wasm.spec.md#required-for-alpha3). The workflow rejects every other tag

[Alpha.4](https://github.com/ever-guild/rattle/milestone/2) tracks [translation correctness](https://github.com/ever-guild/rattle/issues/62), [independent proof checks](https://github.com/ever-guild/rattle/issues/82) and [cross-account reconciliation](https://github.com/ever-guild/rattle/issues/47)

[PR #9](https://github.com/ever-guild/rattle/pull/9) preserved the [four upstream revisions](spec/wasm.spec.md#evidence-from-the-fork-imports) as second parents of the import commits

| Mode | Result |
|---|---|
| `build` | Downloadable compiler, Tolk and WASM archives with both verification reports and no tag |
| `alpha` | Next alpha for this core, currently limited to `1.0.0-alpha.3` |
| `beta` | Planned after alpha review. The first beta closes the alpha channel |
| `stable` | Planned after a beta and explicit approval for `1.0.0` |

Published releases carry the [Latest](https://github.com/ever-guild/rattle/releases/latest) badge, including experimental builds

Select a stable release by its exact tag, for example `--tag 1.0.0` once published

Leave `expected` empty for an untagged `build`

The [installed Tolk check](.github/scripts/tolk-package.sh) requires both archives from the selected commit and all twenty acceptance results before publication

The [release workflow](.github/workflows/release.yml) signs three archives, their checksum files and both reports together after the installed checks pass

The [WASM check](.github/scripts/wasm-package.sh) builds and runs an external project from the installed archive and checks 41 cases, including three expected refusals, with `proof: unchecked`

Untagged builds on different revisions have separate queues. Publishing stays serialized. An automatic build can reuse the Tolk snapshot tests and the WASM linked, finite, execution and counter checks from a successful main run. Each tool has its own key. The [evidence check](.github/scripts/release_evidence.py) verifies the previous report attestation and compares the sources, installed payload, compiler and runner environment. Each new signed report records the input key and the revision that ran those checks in `extendedChecks`. Older reports without a key require a full run

New archives still go through installation, Tolk acceptance and settlement, WASM integration, comparison and rollback. Publication without a candidate ID runs the full suites again

The [extended checks](.github/scripts/wasm-check.sh) exercise the installed source profiles, Chromium, Firefox, shared workers, WASI, five library hosts and the AnTT checks

Publication requires the same eight files that passed attestation verification

For `1.0.0-alpha.2`, the published [`1.0.0-alpha.1` tag](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.1) must be an ancestor of the candidate

The workflow repeats version selection before creating the tag and checks that the tag points to the tested commit before publishing

If publication stops after tag creation, rerun the failed job or start [Release](.github/workflows/release.yml) again at the same commit with the same `expected` tag

Both `prepare` and `publish` reuse the tag only if it points to the tested commit, no published release uses it and the [version selector](.github/scripts/version.py) still chooses it after checking every other tag

`auto` prefers a completed [private build](.github/runner/) of this commit

For hosted builds, alphas and betas, `auto` verifies the attestation for both files from Latest when its tag is an ancestor of main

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
