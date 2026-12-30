# Verification measurements

Local runs on 30 December 2026 used x86_64 Linux, Nix 2.34.8, a disposable store, sandboxing with no fallback and the locked inputs in this branch. The checkout started at [6f59bbb02](https://github.com/ever-guild/rattle/tree/6f59bbb02c6f68e31d2454cc2518468913fd9143). Timings exclude GitHub queueing, runner startup and checkout. Work on the same host competed for resources.

## Selection

The graph tests apply real historical changes to copies of the graph-enabled tree. The coverage audit independently checks the changed Git blobs and modes on each side.

| Input | Selected Nix checks | Native selections |
|---|---|---|
| [PR 146](https://github.com/ever-guild/rattle/pull/146), one Bash file | `contracts-metered`, `contracts-evidence` | None |
| [PR 152](https://github.com/ever-guild/rattle/pull/152), 23 files | `documentation`, `wc-spec`, `contracts-evidence`, `repo-ci` | No native module suites. The `repo-ci` check also requires the Bazel planner tests. |
| Tolk wire vectors | None | Unit and acceptance |
| Toggle verification BUILD file | None | Acceptance |
| Tolk accounting subject template | None | Accounting |
| Tolk accounting README | `documentation` | None |
| Fallback labels in `tools/ci/src/inputs.rs` | `repo-ci` | Only the attached Bazel planner tests |
| Signed transfer integration test | None | Graph job only |
| Root README or new unreferenced specification | `documentation` | None |
| Schedule fixture | `contracts-schedules` | None |
| Routing shell script, including a mode-only change | `contracts-deliveries`, `contracts-evidence` | None |
| Missing explicit schedule fixture | Evaluation failed | No successful plan |

For the [compiler revert regression](https://github.com/ever-guild/rattle/pull/190#pullrequestreview-6562763808), we ran `rattle-native-ci impact` between [the PR base](https://github.com/ever-guild/rattle/tree/6f59bbb02c6f68e31d2454cc2518468913fd9143) and [the pinned compiler revision](https://github.com/ever-guild/rattle/tree/669308c93895f194ade562d7de490e4549706eea) in both directions. Bazel 9.3.1 and bazel-diff v87 marked the compiler changed and listed the same 4,440 of 4,448 tests each way. Only the return to the pin required those tests to run with the reference binary. The other direction required Tolk's packaged compiler smoke test. These counts measure selection only.

For [PR 188](https://github.com/ever-guild/rattle/pull/188) we applied the [18-file diff](https://github.com/ever-guild/rattle/compare/6f59bbb02c6f68e31d2454cc2518468913fd9143...6882fc4f7ac28c0a00fdf5be965f98723badff1c) to a temporary Git index over the [updated graph](https://github.com/ever-guild/rattle/tree/e2bbf33645660ea921cf405631ea68bc70dcfdec). The coverage audit accounted for both sides. The selection contained 13 Nix checks and the Bazel planner tests attached to `repo-ci`. All 16 native identities stayed unchanged, including Tolk and the full Bazel impact check.

All 13 selected Nix checks passed locally, including five tests from the new inspection module and 161 Rust tests. With the inspection result and the original graph already in the store, realization took 270.134 seconds and started 18 builds including prerequisites. The guest, both SDK replays, routing and router kept their identities. The repeat took 1.285 seconds, started no builds and returned identical output paths, NAR hashes and sizes. These timings exclude planning and the separate Bazel planner tests.

In a local push simulation, [five documentation files](https://github.com/ever-guild/rattle/compare/f353eac71d6fcbfcb05e1437186a34e9c4a11299...d32ae4945477b97c7c6837aa662bbae8070fd728) selected one documentation check and left 36 obligations unchanged. The gate accepted its report and rejected a missing receipt. Under concurrent load the initial implementation spent 138.5 seconds planning and 63.7 seconds in the worker even with zero builds. Separate evaluations of native projections and the documentation derivation took 49.6 and 6.6 seconds respectively. The controller now evaluates both trees concurrently and workers instantiate only their own groups. These individual measurements do not establish a hosted-runner speedup.

These comparisons measure the scope of the functional graph. They make no prediction about how long an independent CodeQL run will take.

## Local execution

All 21 flake checks passed through `python3 -B .github/scripts/nix_ci.py check all`. One run with a populated store took 48.704 seconds including graph evaluation. Nix reported four local build starts and 14.507 seconds for the build invocation. The controller checked 21 outputs and 11 distinct realized intermediate results. Their NAR sizes summed to 16,819,240 and 37,874,240 bytes respectively. These sizes describe local objects. No network byte count was available.

Five warm repeats of the nine AVM and evidence derivations took 2.508, 2.337, 2.229, 2.367 and 2.167 seconds. The median was 2.337 seconds. Nix emitted no build starts in those repeats. This experiment used an already evaluated local module setup. It excludes evaluation of the entire Git flake. No end-to-end cold-run or hosted-runner latency target is claimed.

The signed transfer integration test copied a realized result and its declared intermediate between separate local stores. It rejected a wrong key, a missing signature, a corrupt NAR and conflicting metadata. Both clients ran on one machine. Live Attic publication, independent physical runners and protected-main signing need infrastructure validation.

## Separate stores and hosted checks

At [5d825044](https://github.com/ever-guild/rattle/tree/5d825044e3674fdeb5d2e003e5f472d482df7e4b), the documentation-only comparison took 128.7 seconds locally under load. A worker with a populated store completed in 6.9 seconds. A separate empty store and empty user cache took 106.0 seconds for the same worker. Both returned the same output path, NAR hash and size. These measurements include worker evaluation. They exclude queue time and checkout.

The four signed local transfer bundles contained 21 check results and 11 distinct intermediate paths. Import verified all 32 requested paths. Their combined closure contained 40 paths and 155,573,192 uncompressed NAR bytes. The compressed NAR files across the four bundles occupied 35,632,436 bytes including duplicates between bundles.

Another empty store instantiated the 21 checks in 42.6 seconds with the pinned flake inputs already in the user cache. With local builds disabled and no remote builders, signed file substitution took 2.076 seconds. A repeat took 0.513 seconds. Both runs reported zero build starts and matched the original 21 result paths, NAR hashes and sizes. The client did not need to fetch unused build intermediates.

For two independent loopback HTTP reads, the SDK 0.7.7 replay transferred 77,320 bytes of response bodies including metadata and produced a 14,571,624-byte NAR. The SDK 0.7.4 replay transferred 77,148 bytes and produced a 14,620,392-byte NAR. The measurements exclude network headers and transport overhead.

On GitHub the first [transition job](https://github.com/ever-guild/rattle/actions/runs/52738929175/job/163226956565) took 83 seconds, including 48 seconds to validate the new graph. The [14 selection tests](https://github.com/ever-guild/rattle/actions/runs/52738929175/job/163227710510) passed, including the original metered and specification changes. This run used the previous selector for functional execution because the base lacked the new controller.

## Metered settlement

Both independently built guests compared byte-for-byte, including the ACAB and descriptor. The guest SHA-256 was `b39abc35c694466c3816f6138acb154da4790c0916a5a5c3868ef6ebe028110f`. This is also the digest required by the existing [base checker](https://github.com/ever-guild/rattle/blob/77a03750000126a94c6f75a17d66ec58e6111d60/tools/contracts/acceptance/meter_guest.mjs#L11-L13) and [PR checker](https://github.com/ever-guild/rattle/blob/3c711df70ce9c6b35df00179d353bb24da6f7590/tools/contracts/acceptance/meter_guest.mjs#L11-L13). A separate direct build reproduced it. The research report's guest digest beginning `0a483f21` could not be reproduced for those sources. The repository pin was left intact.

The settlement SHA-256 matched the reported `1d70d2ccdd3a7be1dbceb80c9eb948bfb39e19dca765ccb0645064a87983d21a`. SDK 0.7.4 and 0.7.7 each produced 337 calls, 1,201 executions and 51 results across 24 completion and two withdrawal orders. The V8 checker re-executed 1,201 records per SDK and ran 42 controls. Each constructed suite covered 8,192 ledgers and 32,768 decisions. These are isolated local stands. General implementation equivalence remains unproved. Evidence validation retained all 36 gates, with A06 open.
