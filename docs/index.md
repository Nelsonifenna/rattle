# Rattle project setup

Create an independent Bazel module with one executable and a local copy of the [released toolchain](https://github.com/ever-guild/rattle/releases)

For a Tolk contract, go straight to [the Acton example](#check-a-tolk-contract)

## Choose the workspace

Use the requested directory or the current directory if none was specified

Create it if missing, use it directly if empty or create a fresh `rattle-app` subdirectory if occupied

If `rattle-app` already exists, preserve it and ask for a new path

Run the commands below in Bash from the empty project root, stopping on the first failure

Use x86-64 Linux with AVX2, 16 GiB RAM, network access, Git, [GitHub CLI](https://cli.github.com/), curl, jq, GNU tar, gzip, sha256sum, GCC and [Bazelisk](https://bazel.build/install/bazelisk) on PATH as `bazel`

Allow 12 GiB of free disk space and several minutes for the first build to download dependencies and check the standard library

Use an isolated environment with trusted inputs and private caches for research only

## Install the release

Sign in with `gh auth login` and run the [installer](install)

```bash
curl -fsSL https://ever-guild.github.io/rattle/install | bash
```

[Latest](https://github.com/ever-guild/rattle/releases/latest) may be experimental

For a requested or pinned version, end the pipe with `bash -s -- --tag "$tag"`

The installer checks provenance and checksums, installs the binaries under `~/.local/bin` and keeps each release with its libraries

Link this project to the installed version so a later install leaves the project on its original tag

```bash
export PATH="$HOME/.local/bin:$PATH"
(
  set -euo pipefail
  test -z "$(ls -A)"
  release=$(realpath -e "${RATTLE_PREFIX:-$HOME/.local}/share/rattle/current")
  ln -s "$release/source" .rattle
  basename "$release" > .rattle-version
  git -C .rattle rev-parse HEAD
)
```

Keep `.rattle-version` with the project so other checkouts can request the same release

If an asset is missing or either check fails, stop and report the tag, URL and failed check

Do not mix versions, use intermediate Actions artifacts or bootstrap the compiler as a fallback

## Create the module

Use the [external project example](https://github.com/ever-guild/rattle/tree/1.0.0-alpha.0/rattle/tests/outside) from the checked out tag

```bash
(
  set -euo pipefail
  example=.rattle/rattle/tests/outside
  cp "$example"/{.bazelversion,BUILD.bazel,.gitignore} .
  cp -R "$example/src" .
  echo '/.rattle' >> .gitignore
  cat > MODULE.bazel <<'MODULE'
bazel_dep(name = "rattle")
local_path_override(module_name = "rattle", path = ".rattle/rattle")
MODULE
)
```

The override points to the directory containing Rattle's own `MODULE.bazel`, keeping its sibling `antt` and `x86-model` sources available

Edit `src/main.rt` in the project root and keep the downloaded toolchain unchanged

## Verify

```bash
bazel build //:program && bazel run //:program
```

On a resource limit, retry both commands with `--jobs=2` before the target

Both commands must exit with status 0 and the empty starter should print nothing

Report the project path, tag, revision, checksum result and build and run results, including the first error if blocked

## Continue development

Before editing code, read `.rattle/skills/rattle/SKILL.md`, `.rattle/skills/antt/SKILL.md` and `.rattle/rattle/docs/GUIDE.md` in order

Keep Rattle sources in `src/`, AnTT definitions in `specs/` and proofs in `proofs/`

Use `bazel run //:program.dev` for feedback and `bazel build //:program` for a verdict

Keep proofs enabled and report unresolved goals without weakening contracts or adding axioms

## Check a Tolk contract

Choose a [release](https://github.com/ever-guild/rattle/releases) containing both the prebuilt compiler and `rattle-tolk-linux-x86_64.tar.gz`

Follow the [installation guide](https://github.com/ever-guild/rattle/tree/main/tools/tolk#install-the-release) for prerequisites, the installer and PATH

The installer verifies signed provenance, checksums and the report against one tagged commit before extracting either archive

## Reconcile EVAA positions

```bash
rattle-tolk new evaa-lab --template evaa
cd evaa-lab
rattle-tolk check --json
rattle-tolk replay .rattle-tolk/runs/latest/bundle.json --case positions --json
```

The [demo](https://github.com/ever-guild/rattle/tree/main/tools/tolk/research/evaa) reads the User and Master getters in a local TVM

Both snapshots show 253 net, yet the second overstates supply and borrowing by one each

[Check the net alone](https://github.com/ever-guild/rattle/tree/main/tools/tolk/research/evaa#replay-a-missed-discrepancy) in the demo copy and replay the missed discrepancy after restoring the rule

For an existing project, follow the [Tolk skill](https://github.com/ever-guild/rattle/blob/main/skills/rattle-tolk/SKILL.md) and ask for the expected state change if the tests leave it unclear
