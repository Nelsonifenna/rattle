# Rattle project setup

Use the [prebuilt toolchain](https://github.com/ever-guild/rattle/releases) for a native program, a [WASM library](#run-a-wasm-library) or a [Tolk check](#check-a-tolk-contract)

For existing projects keep the release pin and follow the [project instructions](llms.txt)

## Install the release

Use Linux x86-64 with AVX2, Node.js 24, Git, curl, jq, GNU tar, gzip, sha256sum and [GitHub CLI](https://cli.github.com/)

Reuse a matching installation or sign in with `gh auth login` and run the [installer](install)

```bash
curl -fsSL https://ever-guild.github.io/rattle/install | bash
```

[Latest](https://github.com/ever-guild/rattle/releases/latest) may be experimental

For a requested or pinned version set `tag` to the exact release and end the pipe with `bash -s -- --tag "$tag"`

The installer checks provenance, checksums and verification reports and keeps each release with its libraries

| Command | Use |
|---|---|
| `rattle` | Build native programs and check their contracts |
| `rattle-wasm` | Compile one Rattle source file for a browser, Node.js, WASI or another host |
| `rattle-tolk` | Compare Tolk state with a Rattle model or replay a saved transaction |

The WASM archive also contains a [prebuilt AnTT checker](#check-an-antt-library) for standalone proofs

Add `$HOME/.local/bin` to PATH for the default installation

Set `RATTLE_PREFIX` to choose another prefix. With a pin use the release's own `bin` directory even if another tag is current

For older pins check the [release assets](https://github.com/ever-guild/rattle/releases) before installing. If a tool is missing, report its archive name and tag and leave the project unchanged

Keep one release throughout. Use [source builds](https://github.com/ever-guild/rattle/tree/main/rattle#building-from-source) only on explicit request

## Choose the workspace

Use the requested directory or the current directory if none was specified

Create it if missing, use it directly if empty or create a fresh `rattle-app` subdirectory if occupied

If `rattle-app` already exists, preserve it and ask for a new path

Run the commands below in Bash from the empty project root, stopping on the first failure

For a native project allow 16 GiB RAM and put GCC and [Bazelisk](https://bazel.build/install/bazelisk) on PATH as `bazel`

Allow 12 GiB of free disk space and several minutes for the first build to download dependencies and check the standard library

Use an isolated environment with trusted inputs and private caches for research only

Link the new Bazel project to the installed version so a later install leaves the project on its original tag

```bash
export PATH="${RATTLE_PREFIX:-$HOME/.local}/bin:$PATH"
(
  set -euo pipefail
  test -z "$(ls -A)"
  release=$(realpath -e "${RATTLE_PREFIX:-$HOME/.local}/share/rattle/${tag:-current}")
  test -x "$release/bin/rattle"
  ln -s "$release/source" .rattle
  basename "$release" > .rattle-version
  git -C .rattle rev-parse HEAD
)
```

Keep `.rattle-version` with the project so other checkouts can request the same release

If a check fails, report the tag, URL and first error

## Create the module

Use the [external project example](https://github.com/ever-guild/rattle/tree/main/rattle/tests/outside) from the installed tag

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

## Check an AnTT library

Use the project's own checker when pinned. Otherwise run the checker bundled with the matching WASM adapter from the directory containing `antt-project.json`

```bash
(
  set -euo pipefail
  release=$(realpath -e "${RATTLE_PREFIX:-$HOME/.local}/share/rattle/${tag:-current}")
  ANTT="$release/wasm/support/antt"
  test -x "$ANTT/target/debug/antt"
  "$ANTT/target/debug/antt" check --no-cache src
)
```

The [AnTT skill](https://github.com/ever-guild/rattle/blob/main/skills/antt/SKILL.md) explains the library mounts, proof goals and diagnostics

Keep the project's existing mounts. For a new library the archive includes `std` in `$ANTT/lib` and `native` in `$ANTT/lib/native`

Check the result for rejected declarations, holes and assumptions before reporting what the proof establishes

## Run a WASM library

Try the [credit rule](https://github.com/ever-guild/rattle/tree/main/tools/wasm/examples/credit) in JavaScript and Go with one compiled module

Use the [installed release](#install-the-release), WABT including `wasm-objdump` and Go 1.24 or later

Start where `credit` does not exist. Set `tag` for a pinned version or use the current installation

```bash
(
  set -euo pipefail
  release=$(realpath -e "${RATTLE_PREFIX:-$HOME/.local}/share/rattle/${tag:-current}")
  tag=$(basename "$release")
  if [[ ! -x "$release/bin/rattle-wasm" ]]; then
    echo "$tag has no rattle-wasm-linux-x86_64.tar.gz" >&2
    exit 1
  fi
  unset RATTLE_WASM_STAGE
  export PATH="$release/bin:$PATH"
  mkdir credit
  cd credit
  cp -R "$release"/wasm/examples/credit/. .
  printf '%s\n' "$tag" > .rattle-version
  rattle-wasm build --library
  rattle-wasm prove
  rattle-wasm verify
  module="$PWD/.rattle-wasm/program.wasm"
  sha256sum "$module"
  node main.mjs "$module"
  (cd go && go run . "$module")
)
```

Both hosts print `60, 60, 100, 0` on separate lines

Account 7 starts at zero and accepts 60. Adding 50 would exceed its limit of 100, so it keeps 60 and accepts the next 40. Account 8 has a limit of zero

The certificate covers this rule under its host assumptions. Report the scope and the translation verdict separately

AnTT checks [time conversions](https://github.com/ever-guild/rattle/tree/main/tools/wasm#check-your-own-u32-exports) for every `u32` input and [packet sequence numbers](https://github.com/ever-guild/rattle/tree/main/tools/wasm#track-a-packet-sequence-across-zero) for every pair of inputs

For a call in the other direction, [check Echo](https://github.com/ever-guild/rattle/tree/main/tools/wasm#check-a-call-to-javascript). Rattle passes `1.0` to JavaScript, gets the same bits back and returns zero

See the [WASM skill](https://github.com/ever-guild/rattle/blob/main/skills/rattle-wasm/SKILL.md) for browsers, shared memory, WASI, FFI and other hosts

## Check a Tolk contract

Use the prebuilt compiler and `rattle-tolk` from the [same installation](#install-the-release)

Follow the [installation guide](https://github.com/ever-guild/rattle/tree/main/tools/tolk#install-the-release) for prerequisites, the installer and PATH

For a pinned project put `"${RATTLE_PREFIX:-$HOME/.local}/share/rattle/$tag/bin"` first on PATH

## Reconcile a lending pool

One account supplied 254 units and another borrowed 1

| Pool snapshot | Supplied | Borrowed | Net |
|---|---:|---:|---:|
| Matches both accounts | 254 | 1 | 253 |
| Overstates both amounts | 255 | 2 | 253 |

[Create the local Tolk example](https://github.com/ever-guild/rattle/tree/main/tools/tolk#reconcile-a-lending-pool) and run the checks inside `pool-audit`

```bash
rattle-tolk check --json
rattle-tolk replay .rattle-tolk/runs/latest/bundle.json --case positions --json
```

The reconciliation contract accepts the first snapshot and flags the second

Follow `Replay a missed discrepancy` in the generated `README.md` to see why comparing only the net balance accepts both

The example uses synthetic balances and the proof covers only the reconciliation rule

For an existing project, follow the [Tolk skill](https://github.com/ever-guild/rattle/blob/main/skills/rattle-tolk/SKILL.md) and ask for the expected state change if the tests leave it unclear

## Compare a saved TON account

Use the installed driver in a trusted project with `snapshot.json`, the saved account data, decoder and model

Work in a project copy and run one transaction per request with the [snapshot profile](https://github.com/ever-guild/rattle/tree/main/tools/tolk#compare-a-saved-ton-account)

```bash
rattle-tolk snapshot run --manifest snapshot.json --dev --json > run.json
```

Compare the selected fields and outgoing messages. The development model stays `unproved` and the recipient's final state is outside the comparison

Use the report's replay command with its bundle digest and keep the original model and decoder for offline checks

The [Moon example](https://github.com/ever-guild/rattle/tree/main/tools/tolk/research/moon) shows how the check distinguishes a refund from a transfer request. Reproducing that experiment requires the four original account captures, kept outside the release
