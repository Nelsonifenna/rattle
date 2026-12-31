# How Rattle selects functional checks

[Checks](../../.github/workflows/checks.yml) runs for every PR targeting main, every push to main, a weekly reconciliation and manual dispatch. The `changes` job publishes the decision for each check in its summary. The final job is `CI / verified`. The landing page audit reports independently. Release authorization stays with the release workflow.

[CodeQL](../../.github/workflows/codeql.yml) scans `main` every Tuesday at 04:27 UTC. Pull requests and pushes do not trigger it. For an earlier scan, open [CodeQL in Actions](https://github.com/ever-guild/rattle/actions/workflows/codeql.yml), choose **Run workflow** and select the branch. Both modes analyze all seven categories. A change can reach `main` before CodeQL reports a new alert.

## Read the plan

The locked [flake](../../flake.nix) exports `ciPlan` for x86_64 Linux. Its [graph](../../nix/ci/graph.nix) contains two kinds of work.

| Inventory | Identity | Evidence required for new work |
|---|---|---|
| 21 Nix checks | Derivation of the check and its declared inputs | Successful realization of the expected output, NAR hash and size |
| 16 native checks | Derivation of source projections and the GitHub job recipe | The selected native job and its applicable suite, compiler, archive or test results |

Nix checks cover the contracts driver, SDK replays, packaging, evidence, data fixtures, repository tools, documentation and WC specification. Native execution covers graph regressions, Cargo workspace resolution, Bazel impact, the installer, caller contracts, TVM, AnTT kernels, three Tolk checks and six WASM suites. A native projection describes inputs only. Building it never counts as passing a native test.

Tolk acceptance and public accounting share the compiler job. Both the pinned compiler and a newly packaged compiler run only the selected model suites. Each suite reports its own outcome to the compiler cache check and the final gate. The release workflow always requires both. An accounting-only run cannot produce an acceptance report for a release.

The [native helper](../../tools/ci/src/native.rs) compiles the compiler input predicates separately from the functional planner. Editing the fallback labels in `tools/ci/src/inputs.rs` selects `repo-ci` and the Bazel planner tests. Changes to the shared compiler predicates in `native_inputs.rs` also reach their native consumers.

Bazel reports compiler impact relative to the base. Both Bazel and Tolk compare the tested compiler inputs with the [same release revision](../../tools/ci/src/common.rs). A revert to those inputs runs the impacted Bazel tests with the reference binary and skips Tolk's packaged compiler smoke test. An incremental compiler change away from the reference requires the packaged compiler smoke test. A fresh baseline always runs the full Bazel test inventory.

For PRs the controller verifies both parents of the merge commit and compares the first parent with the tested merge tree. For a push it uses the previous tip and the new tip. A missing predecessor, a non-ancestor update, a schedule or a manual dispatch selects the complete inventory. See [trust and recovery](trust.md) for what can be inherited.

The controller evaluates the two locked graphs concurrently. An error on either side stops planning. The [coverage audit](../../.github/scripts/nix_coverage.py) compares Git blob IDs and modes with actual source inputs reachable from changed derivations. It considers both paths of a rename, deleted files, symlinks and executable bits. Only known policy files have an explicit exemption. An unowned input stops planning with its path. Add it to the relevant fileset and a regression test. Keep Markdown that supplies fixtures or programs in the filesets of its actual consumers.

The Rust command `rattle-ci nix-plan` receives the two identities per obligation. The controller checks that it returned exactly one valid decision per key. A changed recipe and a changed source can require both the approved and proposed Nix checks. The plan binds the resulting groups to the event, tested tree, controller digest, run and attempt. Groups share prerequisites where possible, with at most 32 matrix entries and four concurrent groups. Each worker checks the tested tree and both complete inventories. It asks Nix to instantiate only its assigned derivations and compares their paths, outputs and intermediates to the plan before building them together. There is no assumption that a derivation on the planning runner already exists on another runner.

The gate checks the expected job set and the result of every selected job. It verifies group membership, nonempty receipts, exact output paths, NAR metadata and suite identity. Failed, skipped or cancelled required work fails the gate. A valid comparison can have zero changed targets. The summary distinguishes unchanged inputs from inherited evidence. Nix may substitute a signed output while realizing a selected check. A cache lookup alone can never satisfy the gate.

The worker records uncompressed store copies as `copiedNarBytes` and file transfer progress as `downloadedBytes`. File transfers include cache metadata. They exclude transport overhead. The worker leaves a count unset when Nix supplies no byte progress for an activity. The two totals overlap and must not be added.

## Run locally

Use Git, Cargo, Python 3, Bash, jq and Nix 2.34.8 with `nix-command flakes`. The graph pins nixpkgs and rust-overlay in [flake.lock](../../flake.lock). Enable sandboxing and disable sandbox fallback. Stage new source files so that Git flakes can see them. Run from the repository root.

```bash
export NIX_CONFIG='experimental-features = nix-command flakes
sandbox = true
sandbox-fallback = false
accept-flake-config = false
allow-import-from-derivation = false'
python3 -B .github/scripts/nix_ci.py validate .
nix eval --no-update-lock-file --json .#ciGraph | jq 'map_values(keys)'
python3 -B .github/scripts/nix_ci.py explain HEAD | jq .
python3 -B .github/scripts/nix_ci.py check contracts-evidence,contracts-schedules
```

`explain` compares the current tracked checkout with a commit that already contains this graph. It previews derivation differences without claiming a verified baseline. Use `check all` for all 21 Nix checks, including real AVM SDK execution. This does not run the 16 native jobs. The first run downloads pinned dependencies and may take substantial disk space and time.

```bash
cargo test --locked --offline --manifest-path tools/ci/Cargo.toml
python3 -B -m unittest discover .github/scripts
python3 -B -m unittest discover nix/ci/docs
bash nix/ci/tests/metered.sh tools/contracts/acceptance/avm-metered.sh
python3 -B -m unittest -v nix/ci/tests/graph.py
python3 -B nix/ci/tests/test_signed_transfer.py -v
```

The [mutation suite](../../nix/ci/tests/graph.py) needs the Git history for PRs 146 and 152. It accepts the landed change for PR 146 only with the same two script blob IDs. It overlays those changes on the graph-enabled source and evaluates the resulting derivations with the same locked tools. It makes no commits. See the [measurements](benchmarks.md) and [implementation references](upstreams.md).
