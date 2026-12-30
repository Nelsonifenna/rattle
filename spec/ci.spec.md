# Incremental verification for the whole Rattle repository

Decision proposal, 30 December 2026. Baseline [7f423a6f3](https://github.com/ever-guild/rattle/tree/7f423a6f3f8c12a3b658689e225209dc52625f78). This specifies the target design. See the [implemented checks](../docs/ci/architecture.md), [trust boundaries](../docs/ci/trust.md) and [measured results](../docs/ci/benchmarks.md) for current behavior and remaining infrastructure dependencies.

## Outcome

Every PR targeting main gets a functional verdict named `CI / verified`, including documentation, empty changes, forks and edits to CI. The verdict lists what ran, which previous results apply, and why. Users can read it while CodeQL runs. Code scanning and authorization to merge remain separate decisions.

Replace the root CI-only Bazel graph, manually maintained job selectors, workflow path filters for functional checks and reuse by job name with one locked Nix graph and a durable verification record. Keep native Bazel execution for Rattle targets and tests. Keep Rust for Git event identity, validating plans and results, diagnostics and reporting. Keep GitHub for events, fresh measurements, protected side effects and status reporting.

A cold machine, an empty binary cache and a missing verification record are three distinct cases. Removing cached binaries cannot by itself turn a documentation change into a full run. Losing all trustworthy evidence can require rebuilding the baseline. Account for that operation explicitly.

## Observations that fix the scope

* [PR 146](https://github.com/ever-guild/rattle/actions/runs/52595794602) changed the metered orchestrator. Evidence and metered ran, with the driver and SDK as prerequisites. Contracts took 450 seconds versus 680 in the earlier run. These are two observations on different bases. Preserve the selection even with an empty worker store.
* [PR 152](https://github.com/ever-guild/rattle/actions/runs/52636665448/job/162888349793) at `6f59bbb02` changed 21 Markdown files, `ci.bzl` and two test cases in `tools/ci/src/plan.rs`. All nine contract components depend on the same `contract` source in [ci.bzl](../ci.bzl). With evidence, ten steps were selected. The contract checkout excludes `spec/`. The matrix refers to the general specification, but [audit.py](../tools/contracts/acceptance/audit.py) checks row evidence and does not resolve the top-level specification anchor. Introduce that missing check.
* [PR 112](https://github.com/ever-guild/rattle/runs/161066190309) lost six baseline categories during selective CodeQL analysis. A functional graph cannot resolve that discrepancy.

## Operating model

```mermaid
flowchart TD
    E[GitHub event] --> P[Trusted event policy and pinned evaluator]
    P --> B[Base graph and signed verification record]
    P --> H[Tested tree graph]
    B --> D[Compare obligations and derivations]
    H --> D
    D --> R[Validate applicable receipts]
    D --> F[Fresh obligations]
    R -->|Missing or changed| W[Bounded groups of Nix builds]
    R -->|Valid| G[CI / verified]
    W --> G
    F --> G
    G -->|Protected main only| M[Publish verified baseline]
    E --> Q[CodeQL and GitHub code scanning]
```

### Trusted entry point

Use a protected organization-required workflow pinned outside the PR's control, or an independently installed GitHub App that owns the required check. Choose the required workflow when available. If unavailable, provision the App before switching protection. A job name in PR-editable YAML alone cannot establish trust. The trusted controller loads the approved policy revision and the locked evaluator from a protected source, records their digests, and binds results to the tested repository, event, base, head, merge tree, run and attempt. Never execute PR code in a privileged `pull_request_target` job. PR builds get read-only source access, ephemeral workers and no signing credentials.

For a PR, verify both parents of the generated merge commit against the event, compare its first parent B with its tree T, and record the PR tip H separately. A stale base, missing parent or conflict requires a new plan or an explicit blocked status. For main push use the actual before and after commits. For initial pushes, non-ancestor updates or unavailable history, require a clean protected baseline for the new tree. Manual full and scheduled reconciliation exercise all obligations. Close events cancel the PR's work. Dispatch, publish and scheduled runs use separate concurrency groups. Only superseded attempts for the same PR are cancelled.

Evaluate both the protected graph projected onto T and the proposed graph when graph definitions, evaluator, locks or policy change. Run the union of obligations, retaining distinct recipe identities. The old policy remains authoritative until a protected promotion. Record removals and renames by stable ID. A removed mandatory check needs a reviewed migration mapping or explicit retirement in protected policy. If the old recipe no longer evaluates, stop with the affected ID and require that mapping. A PR cannot authorize its own exemption.

### What changes in the repository

| Surface | Destination and responsibility |
|---|---|
| `flake.nix`, `flake.lock` | Export `checks.x86_64-linux`, reusable packages and pinned development tools. Pin nixpkgs, Crane, Rust overlay, evaluator and builder. Keep future platforms in separate namespaces. |
| `nix/ci/{sources,tools,verify}.nix` | Filesets, immutable fetches, sandbox environment, shared report interface. Each family exports its obligations and package outputs from the same expressions. |
| `nix/ci/{contracts,compiler,proofs,tolk,tvm,wasm,docs,repository}.nix` | Own the computations enumerated below. Use individual derivations for independently reusable operations. |
| `tools/ci/src/{event,plan,receipt,gate,metrics}.rs` | Resolve Git identities, consume the evaluated graph, compare both versions, verify receipts, assign groups, reconcile results and write summaries. No parallel file-to-job table. |
| `tools/ci/src/{inputs,impact}.rs`, `ci.bzl`, root BUILD | Retire synthetic CI labels and path selection after parity. Retain native project discovery and real build targets. Check all consumers before removing any exported label. |
| `.github/workflows/checks.yml` | One functional entry with plan, execute, fresh observations, gate and protected main publication. No top-level path filters. Preserve the exact check name selected in branch protection. |
| `.github/scripts/pr-results.sh` | Replace reuse of entire jobs with receipt validation. Keep the existing base and tip checks until the final switch. |
| Infrastructure | Pin a Nix installer and actions by immutable revision. Use ephemeral Ubuntu workers initially, a signed Attic substituter and separately retained verification records. NixOS is optional for isolated worker pools. No persistent shared writable store across trust domains. |

No second YAML graph. Export stable identifiers from the same Nix values that register the checks. The protected policy constrains required families, minimum inventories, allowed producers and freshness. A generated inventory cannot authorize shrinking itself.

### Source projection

Use `lib.fileset.toSource` per leaf with a stable root, preserving consumer-relative paths. Filter before materialization. Explicitly include generated manifests, templates, fixture data, imported modules, executable bits and tool closures. Include directory membership for discovery. Reject symlinks escaping the projection and unsupported submodules. Capture both link and allowed target identities. For Git changes use NUL-delimited paths, both sides of renames, deletions and mode changes. Never inject checkout location, SHA, event number, attempt, timestamps or branch names into a deterministic builder. Pass release identity to the wrapper that actually embeds it.

Derive filesets from package and workspace metadata, declared resources, import closures, evidence references and actual target inventories. Reconcile Rust dep-info, sandbox access failures and mutation tests with the projections. Use each projection for execution and identity. Sandboxing cannot detect a missing optional read that silently changes program behavior. Every tracked file must have a consumer or an explicit reviewed disposition. Unknown inputs block with the uncovered paths and proposed owner. Running the previous broad suite may aid diagnosis but cannot establish ownership. Never exclude all Markdown. New prose belongs to the documentation inventory. Executable examples, specifications, fixtures and embedded text have additional consumers.

For native Bazel packages, export the complete reviewed target inventory with configuration, aspects, toolchains, build definitions, external locks and generated dependencies. Derive a per-target or coherent suite source projection from native analysis in a pinned offline preparation step. Verify the projection against the locked tree before evaluation. Resolve new and deleted labels in both revisions. If dynamic analysis cannot give a complete projection, include the owning package closure and report the broad dependency. Do not select fewer tests from a partial query. Keep nested workspaces including `tools/contracts/model` visible. Run Bazel inside isolated writable output roots with declared offline repositories. Require complete BEP, successful exit, every expected configured test and aspect, plus all evidence outputs.

## Selection and execution protocol

Store a complete signed baseline inventory per protected main tree. Each record maps a stable obligation to its exact derivation, required outputs and verified receipt. Publish an immutable snapshot including inherited records after every successful main gate. Retain snapshots beyond cache GC and while referenced by open PR bases or candidates. Store normalized reports independently of binary closures. Reconcile expired or revoked records before adoption.

For each obligation, identity includes ID, system, configuration, aspect, derivation path, output names, policy digest, subject, checker, assumptions and freshness class. Include toolchain and environment through the derivation. Keep event provenance outside the deterministic result. Ordinary input-addressed derivations can change when a dependency recipe changes despite identical output bytes. Permit a second stage keyed by verified artifact digest only for consumers explicitly certified to depend on those bytes alone. Never apply this optimization to a changed trusted kernel or new assumptions.

```text
expected = protected obligations for this event and both graphs
for each id in expected
    if fresh for this event                       -> execute fresh
    else if identical to B and B receipt applies  -> inherit
    else if trusted receipt for T identity exists -> reuse
    else                                          -> realize and verify
reject unexplained removals or unknown additions
assert disjoint union(inherit, reuse, realize, fresh) == expected
```

1. Materialize locked snapshots in clean directories. Disable registry fallbacks, implicit lock updates, impure evaluation, import from derivation and unapproved flake configuration. Fetch pinned inputs separately. Evaluate `nix-eval-jobs --check-cache-status --flake .#checks.x86_64-linux` for each tree. Capture stdout separately from diagnostics. Require successful exit, valid complete JSON lines, unique IDs, all required outputs and exact agreement with a separately enumerated attribute set and protected inventory. Reject nulls, error records, unknown status, missing fields, duplicate configurations and truncated streams. An empty inventory is invalid.
2. The documented [cacheStatus](https://github.com/NixOS/nix-eval-jobs#how-can-i-check-if-my-package-already-have-been-uploaded-in-the-binary-cache) values are `local`, `cached` and `notBuilt`. All three are location hints. A malformed record must never disappear through a filter. On substituter outage evaluate offline from pinned inputs, mark availability unknown in the controller and realize unresolved work locally. A broken evaluator fails the gate.
3. For an inherited result, require a verified baseline record and an available independently retained report. For a cached artifact needed by another derivation, realize and verify its closure, signatures and digests before use. If metadata exists without a blob, retry from a clean local store without the faulty substituter. Quarantine unexpected bytes and fail the integrity check. A missing trusted receipt requires fresh execution of the check even if its output exists. Disable substitution of that check and use a clean store for fresh work. Never retry a failing assertion as a cache outage.
4. Sign or attest the canonical plan digest from the protected controller. The plan includes event binding, graph digests, sorted obligations, dispositions with reasons, expected result identities, group IDs and policy version. Keep large payloads in immutable run artifacts. Send only plan digest and bounded group IDs to Actions. Group by platform, trust, shared expensive dependencies, memory and measured duration. Use at most 32 groups initially, with per-pool concurrency limits. A 500-target miss still creates at most 32 jobs. Put common producers before consumers and pass verified outputs by digest. No single-flight guarantee from Attic.
5. Every worker checks out T, validates its tree and lock, recreates the exact derivations and compares paths and outputs with the plan. A path from another machine is insufficient. Use a fixed launcher and validated attr paths passed as argv. Build groups with pinned nix-fast-build or Nix build and collect every output and return code. Keep logs and reports even on failure. Reject missing group results and conflicting duplicates. A privileged verifier records provenance independently of the untrusted build process.
6. Gate runs with `always()` and no PR checkout. Validate the plan signature, current event, attempt, successful evaluation and complete coverage. A skipped matrix is valid exactly when its assigned set is empty. Failed, timed-out, cancelled, skipped-required, stale or unresolved results fail. Verify each expected receipt including its scope. Require exact set equality for assigned and returned IDs, configurations, output names and suite members. Account separately for inherited and fresh evidence. An explicitly empty work list with a fully covered inventory succeeds. A cancelled workflow cannot publish a success. Report missing IDs even if a matrix job failed.

### Controller interfaces

The following commands are the required implementation contract. They are not installed by this proposal.

```sh
rattle-ci plan --event event.json --base base.jsonl --tested tested.jsonl \
  --policy protected.json --baseline snapshot.json --out plan.json
rattle-ci explain --plan plan.json
rattle-ci execute --plan plan.json --group 3 --out results/
rattle-ci gate --plan plan.json --jobs jobs.json --results results/ --out verdict.json
rattle-ci metrics --plan plan.json --verdict verdict.json --out metrics.json
```

Retain `affected` as a read-only compatibility view over the plan during migration. The controller obtains event, job and attestation data from the authenticated control plane. Paths above represent validated inputs, never unchecked PR attachments. Reject incompatible major schema versions. Serialize canonical UTF-8 JSON with sorted object keys, unique IDs and integer timings. Use a standard signed attestation envelope with an approved signer identity. Hash the exact payload bytes and verify before parsing.

| Record | Mandatory fields |
|---|---|
| plan.v1 | repository, event, base, head, testedTree, run, attempt, controllerDigest, policyDigest, baseGraphDigest, testedGraphDigest, expected[], groups[], removals[], expiresAt |
| expected entry | id, system, configuration, aspect, drvPath, outputs[], subjectDigest, checkerDigest, assumptionsDigest, policyDigest, freshness, disposition, reason, receiptRef or groupId |
| result.v1 | planDigest, groupId, identity, status, outputs with store paths and NAR hashes, reportDigest, scope, suites[], producer, exitCode, evidenceRefs[] |
| producer | repository, workflow revision, source revision, ref, run, attempt, pool, trust domain and attestation reference |
| snapshot.v1 | repository, protected revision, testedTree, inventoryDigest, policyDigest, verifiedAt, validity interval, entries with complete identity, receipt digest and immutable report reference |
| verdict.v1 | current planDigest, authenticated jobs, accepted IDs by disposition, missing[], rejected[], failed[], conclusion, evidence index digest |

Reuse keeps the original producer and plan digest intact. A new binding links that original receipt digest to the current obligation and records which policy authorized reuse. Require the current plan digest on fresh group results. Prevent loops by referencing original receipts directly. The controller may issue a new snapshot only after verifying the complete set of bindings. Publish snapshots under immutable tree and policy keys. Update the main pointer only if the protected branch still names the tested revision. Late runs cannot replace a newer snapshot.

## Migration ledger

Each row names one original workflow and its job IDs. Preserve the commands, negative controls, artifacts and event-specific obligations of every listed job. Reusable calls are expanded through their own rows. This ledger is for reconciliation at cutover and is never read by the scheduler.

| Workflow | Job IDs | Destination |
|---|---|---|
| antt | kernels | Build both kernels once per toolchain and source identity. Pass verified kernel identities to proof consumers. |
| cargo-workspaces | metadata | Enumerate Cargo workspaces, manifests, locks, bootstrap image, facade, adapter and template sources. Validate each offline metadata closure, including SDK preparation. |
| checks | changes | Protected controller, both graph evaluations, coverage audit, plan and explanation. |
| checks | checks | Separate actionlint and shell lint, Rust CI formatting/tests and graph verification, Python script tests, Python helpers, Java demo and bootstrap isolation/generated sources. |
| checks | antt | Locked AnTT package check, separate from kernel production. |
| checks | contracts | Contract graph below. One failed child blocks the aggregate. |
| checks | caller-contracts | Node diagnostics and upgrade decisions, verify installed reference compiler, original callers and wider contracts in order. Retain per-caller reports. |
| checks | installer | Release notes, assets, actual install and rollback on a clean prefix. Pin downloaded inputs. |
| checks | bazel | Native configured target closure and evidence. Keep real Bazel tests and fixture isolation guarantees. |
| checks | tolk, tolk-fallback | Request required Tolk suites. A fixture-only substitution needs affirmative isolation evidence. If unavailable, run full applicable Tolk obligations. |
| checks | kernels, wasm, tvm | Share kernels without sharing mutable proof state. Keep PR WASM scope, TVM main qualification and manual coverage distinct. |
| codeql | scope, analyze | Independent security workflow with category continuity and actual SARIF for the tested revision. |
| documentation | documentation | Render and check documents, links, skill front matter and executable snippets. Emit preview links from the event wrapper. |
| lighthouse | lighthouse | Always report the landing decision on PR. Fresh measurements only for changed inputs or explicitly requested audits. |
| pages | build, deploy | Build deterministic site inputs in the graph. Publish only through the authorized main or manual environment. |
| release | prepare, import, collect, mir, assemble, compiler | Protected manual candidate construction, archive and compiler checks. Keep release provenance and worker identity. |
| release | tolk-verify, wasm-package, wasm-test, verified | Test installed archives and reconcile full signed suites for the candidate. |
| release | promote, attest, publish | Protected effects with separate permissions. No substitutable publication. |
| sync | compare | Keep weekly and manual upstream comparison and authorized PR creation outside functional workers. |
| tolk | compiler, native, models, verify, unit | Compiler package, native cat, models, accounting, unit and exact coverage verification. Retain manual invocation. |
| wasm | prepare, test, verify | Reviewed source and signed reference, one verified candidate, six separately enumerated suites and exact aggregate. Retain manual invocation. |

### Contracts and specification ownership

Split the common `contract` input. Each line below defines a family of leaf computations and its consumer boundary.

| Family | Required inputs and outputs |
|---|---|
| Documentation and WC conformance | Parse the WC index, profile references, anchors, requirements and matrix links. Resolve `matrix.spec` and every profile actually referenced. Validate ID coverage and report changed normative obligations. Prose edits only affect documentation. A changed normative obligation requires its mapped validators or an explicit reviewed disposition. Unknown normative changes block. |
| Evidence | Derive the path list from matrix rows, validate tracked membership against a projected Git manifest, include referenced bytes and selectors. Never synthesize a Git index that treats all copied files as tracked. Preserve 36 gates, 112 distinct paths at the reference revision and A06 open. |
| Rust | Crane dependency outputs per lock, target, toolchain and profile. Driver, oracle, unit, integration, format, Clippy and packaging smoke consume only their actual sources, resources, nested model, templates and binaries. Compare against dep-info. |
| Inspection | Bash syntax, ShellCheck, Python compilation and JSON schema sanity for the existing offline inspectors. |
| Schedules | Generate from the fixture, run interruption separately and assert partial execution exits 5 with 2 explored and 13 omitted. |
| Probes | Separate Shellnet opening and AVM probe tests with all imported modules and fixtures. |
| Metered | Two independent guest builds, byte comparison, inspection, price audit, two host replays, settlement and independent recomputation as specified below. |
| Deliveries | Routing output, native open router output and settlement comparison. Reuse a standalone router build with the same profile when Shellnet runs alone. |
| Shellnet | Probe and boundary guests, payment vectors, both pinned checksums and comparisons against the standalone router. No dependency on delivery execution. |
| Limits | Six limit scenarios with their own guest, stand, profile and vectors. |

Pin the actual SDK archives and manifest hashes from [avm-sdk.sh](../.github/scripts/avm-sdk.sh) and [avm-metered.sh](../tools/contracts/acceptance/avm-metered.sh). Verify manifests before running host binaries. Pin Rust 1.99.1 with wasm32, Rust 1.98.0 where required, Python and blake3 1.0.8. Include target platform, locale, time zone and Python hash seed. Forbid optimized Python where assertions validate results. Only fixed-output acquisition may access external dependencies. Keep ephemeral loopback stands isolated. If an operation needs a live network or mutable state, require a fresh execution outside the reusable set.

Guest uses SDK 0.7.7. Build twice in distinct writable roots with independent execution, disabled result substitution and separate logs. Compare WASM, descriptor and ACAB bytes before either replay. Both hosts consume the verified guest and manifest. Each has its own journal, profile, controls and overlap vectors. An SDK 0.7.4 change affects that replay and downstream comparison. A 0.7.7 change can also affect the shared guest and therefore both replays. Include `routing.py` in the checker closure. Do not introduce a dependency on the routing shell scenario. Preserve CLI compatibility, failure of either child, reversed completion order, waiting for both and cleanup. A freshly required independent comparison must not be satisfied by two references to one result.

### Other expensive consumers

* Tolk consumes the pinned reference and actual changed compiler inputs. Materialize a single compiler archive, verify its digest per consumer and exercise native, model, delivery, accounting, negative and unit checks independently. A compiler recipe change invalidates its verification even when a byte-only client can reuse a previous result.
* WASM binds each of integration, linked, finite, orders, execution and counter to the exact candidate and host closure. Include Node, wabt, Swift, Go and Rust tools where consumed. Enforce suite identity rather than a count. Keep the release snapshot obligation in addition to the applicable installed suites.
* AnTT separates elaboration, certificate generation and independent clean-kernel checking. Record theorem, certificate, kernel, assumptions, checker and policy digests. A changed trust basis forces revalidation. Keep negative controls and verify the reason for rejection. The mutable AnTT cache cannot satisfy an independent check.
* TVM preserves inventory, unit tests, signed arithmetic, rounding, P01–P09, 280 concrete programs on both kernels, changed-rule rejection, cell reads and both translated successors. Pin reference builds separately from qualification. Retain main-only independent runner tests, offline receipt verification and evidence upload.
* Documentation owns rendered pages and examples, including generated inputs. Landing identity includes page assets, configuration, tooling and the audit recipe. Preserve three runs, CSP checks and failure reports. Until protection explicitly changes, keep the exact existing `Audit the landing page` context and explain an exclusion without claiming measurements.

## Security, publication and operations

**Trust domains.** PRs can read public validated outputs and write only ephemeral private work. Separate Attic namespaces and server ACLs enforce isolation. Forks cannot write trusted objects. Main publishes through a separate protected publisher after provenance and complete output validation. The publisher imports only verified objects from the designated producer and never executes candidate code. Pin trusted keys and endpoints outside PR control. Store signed receipt indexes separately, with revocation by producer, key and policy epoch. Restore the last verified snapshot after an outage. If none applies, rebuild the missing obligations under protected execution. Log retention misses separately from invalid signatures.

**Fast-forward.** Keep signed commit and range verification. For main reuse of a PR run require the same repository, approved workflow, event, successful latest attempt, exact checked first parent, PR tip, tested tree and permitted producer. Preserve the restrictions of [pr-results.sh](../.github/scripts/pr-results.sh). A PR-only receipt cannot establish a trusted main result. A protected verifier may attest work executed under a matching trusted policy. Otherwise main realizes missing work itself. Rebase can reuse matching input identities from trusted receipts while producing fresh event status. Never wait on unrelated work. If identical trusted work is in flight, attach only with matching trust and execution policy. Without a coordinator, account for duplicates and allow independent execution.

**CodeQL.** Keep genuine analyses, existing seven categories for ordinary code and CI changes, supported documentation and landing policy, schedule, manual dispatch, cancellation and pinned actions. Verify baseline consistency against GitHub after all categories finish. Report temporary missing categories separately from final comparison failures. Preserve independent protection. No empty SARIF, cross-SHA upload or Code Quality activation. Removing a language requires a separate baseline and merge-policy decision. Functional latency and time to merge must be reported separately.

**Release.** Keep manual Build and `candidate_run` in [release.yml](../.github/workflows/release.yml). Preserve the source revision, producer repository, workflow, main ref, successful run, installed files and modes, compiler/runtime fingerprints and exact suite coverage. Require all eight attestations, deny self-hosted release producers, validate signed reports against the exact run and archive digests. Move the permitted release tag to a reviewed protected allowlist initialized with the existing restriction. A new tag needs explicit authorization. Promote unchanged bytes without rebuilding, compare published digests, reject changed subjects. PR state and cache content never grant publication authority.

**Capacity.** Start with GitHub-hosted Linux and a protected cache service. Keep the release builder hosted. Only schedule KVM-dependent VM tests on a pool advertising that capability. No NixOS migration is necessary for ordinary checks. Introduce ephemeral NixOS workers only after measuring queue time, transfer costs and duplicate work. Separate untrusted and trusted pools, bound CPU, memory, disk, wall time and network access. No shared writable daemon between PRs.

**Observability.** The summary and JSON export report expected, inherited, reused, built, fresh, failed and unresolved IDs with reasons. Include per-group queue, checkout, evaluation, dependency fetch, execution, evidence verification, bytes transferred, cache errors, duplicate derivations and cancellation. Record a separate CodeQL timeline. Redact settings and credentials. Compare cold-duration-weighted savings with download and verification cost. Never attribute all time differences between unrelated runners to selection.

## Cutover and rollback

1. Freeze the migration ledger above. Map every command and matrix member to an obligation, prerequisite, independently retained workflow or explicitly retired orchestration detail. Establish the protected controller, signed storage, pinned toolchains and immutable worker environment. Verify actual branch and organization settings with the owner. An empty rules API response is insufficient evidence of an unprotected branch.
2. Implement all families in one release train. Build the graph, controller and receipt verifier as separate reviewable changes. Keep the current workflow authoritative until the whole replacement meets the acceptance suite. No per-family production selector or permanent dual graph.
3. Produce the first complete signed main snapshot under the intended production trust policy. Reconcile all 42 job definitions, 237 declared steps, reusable calls and expanded suites. Independently compare every required outcome with legacy evidence and investigate every discrepancy. Full compiler bootstrap requires separate permission. Do not publish a release as a test.
4. Switch functional execution once. Verify the new check appears on documentation, fork, code and CI edits before any authorized protection change. Preserve old required contexts until replacements are active. Retire duplicated workflows, root path tables and legacy cache restores together. An owner must separately authorize ruleset updates. Keep release, Pages, sync and CodeQL independent.
5. Roll back via a signed revert of the orchestration change, preserving a compatible always-reported gate and old contexts. Restore the prior selector and execution from the pinned baseline, disable new cache reads and writes, revoke affected receipts and rerun unresolved work. Rehearse rollback before activation. A failed gate must stay failed while rollback is pending.

## Acceptance matrix

All tests use real inputs or isolated fixtures for failures. Run at least five repetitions for timing claims. Record exact trees, locks, selected IDs, results, execution logs and runner identity. Treat performance targets as unverified until measured on hosted runners.

| Scenario | Required observation |
|---|---|
| Empty worker and cold binaries, valid baseline | A prose edit runs only applicable documentation checks. No compiler, contracts or proof worker. Empty change admits zero builds with a nonempty verified inventory. |
| No valid baseline | Explicitly rebuild missing evidence or block. An empty JSON stream, missing root, failed evaluator or broken lock cannot turn green. |
| #145 and #152 | Prose specification classified, WC anchors and requirements checked. #152 also verifies CI changes. No blanket AVM replay from the shared Markdown path. A changed formal obligation selects its real consumers. |
| #146 historical pair | Compare `77a03750000126a94c6f75a17d66ec58e6111d60` and `3c711df70ce9c6b35df00179d353bb24da6f7590`. Verify evidence, orchestration, real dual replay and independent settlement. Exclude unrelated tests. Check failure of either SDK and reversed completion. |
| Metered reference | The research report lists guest SHA-256 `0a483f21f4ceecbf9543f679b2885f458e0c61a4d06945b02dbd687a505ee1da`. See the [discrepancy with the pinned checker](../docs/ci/benchmarks.md#metered-settlement) before comparing guest bytes. Settlement SHA-256 `1d70d2ccdd3a7be1dbceb80c9eb948bfb39e19dca765ccb0645064a87983d21a`. Per SDK 337 calls, 1201 executions, 51 results, 24 completion and 2 withdrawal orders. Investigate drift before changing fixtures. |
| Source coverage | Mutate isolated and shared Python, Rust resources, lock, SDK, generator, executable bit, symlink, nested model, optional file and recipe. Delete, move and rename across packages. Block undeclared reads, wrong SDK digest and unowned additions. |
| Reuse | Empty commit, independent rebase, fast-forward, different checkout and independent physical worker reuse matching trusted identities. Changed bytes invalidate real consumers. Identical bytes cut off propagation only at approved boundaries. |
| Cache failures | Test server outage, GC, missing closure, damaged object, rejected key, untrusted writer, invalid producer and policy rotation. Verify a clean execution or explicit failure, never inferred success. |
| Controller | Inject duplicate, missing, stale, errored and truncated records, a skipped required group, cancelled run, missing suite, incomplete BEP and edits to the planner itself. Gate rejects each. A 500-target miss stays within group limits. |
| Concurrency | Two clients, same absent derivation. Measure duplicates and cancel one client while the other completes. Test worker loss and rescheduling if a coordinator is enabled. |
| Proof and release | Changed assumptions, kernel or certificate invalidate formal receipts. Reject wrong rejection reason, swapped archive, missing report, wrong tag and wrong producer. Rehearse promotion without publication. |
| Service objectives | Hosted medians for docs and unchanged functional graph ≤30 s, independent rebase ≤60 s, selection ≤15 s, landing ≤120 s. Warm local selection ≤2 s. Independent Rust functional checks ≤5 min. Report queue and CodeQL separately. |

Reference workflow tree `68f3995712256a649b3683ca97fd0edb74cefec7`. Recompute the ledger against the actual cutover base. Any added or modified job requires an explicit mapping before activation.
