# Rattle project setup

Create an independent Bazel module with one executable and a local copy of the [released toolchain](https://github.com/ever-guild/rattle/releases)

## Choose the workspace

Use the requested directory or the current directory if none was specified

Create it if missing, use it directly if empty or create a fresh `rattle-app` subdirectory if occupied

If `rattle-app` already exists, preserve it and ask for a new path

Run the commands below in Bash from the empty project root, stopping on the first failure

Use x86-64 Linux with AVX2, 16 GiB RAM, network access, Git, curl, jq, GNU tar, gzip, sha256sum, GCC and [Bazelisk](https://bazel.build/install/bazelisk) on PATH as `bazel`

Allow 12 GiB of free disk space and several minutes for the first build to download dependencies and check the standard library

Use an isolated environment with trusted inputs and private caches for research only

## Install the release

If the user requested a version, set `RATTLE_TAG` to that exact tag, for example `export RATTLE_TAG=1.0.0-alpha.0`

Otherwise select the most recently published stable build with both assets or the most recent complete prerelease if no stable build exists

```bash
(
  set -euo pipefail
  test "$(uname -sm)" = "Linux x86_64"
  grep -qw avx2 /proc/cpuinfo
  test -z "$(ls -A)"
  tag=${RATTLE_TAG:-}
  if [[ -z "$tag" ]]; then
    tag=$(curl -fsSL 'https://api.github.com/repos/ever-guild/rattle/releases?per_page=100' | jq -er '
      [.[] | select(.draft == false)
       | select([.assets[] | select(.state == "uploaded") | .name]
                | index("rattle-linux-x86_64.tar.gz") and index("SHA256SUMS"))]
      | sort_by(.published_at) | reverse
      | (map(select(.prerelease == false))[0] // .[0]).tag_name')
  fi
  [[ $tag =~ ^[0-9]+\.[0-9]+\.[0-9]+(-alpha\.[0-9]+)?$ ]]
  echo "Using Rattle $tag"
  repo=https://github.com/ever-guild/rattle
  git clone --depth 1 --branch "$tag" "$repo.git" .rattle
  mkdir .rattle/rattle/build
  cd .rattle/rattle/build
  base="$repo/releases/download/$tag"
  curl -fsSLO "$base/rattle-linux-x86_64.tar.gz"
  curl -fsSLO "$base/SHA256SUMS"
  sha256sum --check SHA256SUMS
  tar -xzf rattle-linux-x86_64.tar.gz
  test -x rattle
  test "$(cat REVISION)" = "$(git rev-parse HEAD)"
  echo "$tag" > ../../../.rattle-version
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
  echo '/.rattle/' >> .gitignore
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
