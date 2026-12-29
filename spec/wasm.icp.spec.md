# Internet Computer canister contracts

Proposed WC/1 profile · `icp-wasm-v1` · [Shared requirements](wasm-contracts.spec.md)

## Artifact and admission

Start with a Rust CDK canister, then lock the target, CDK, build and postprocessing recipe, final Wasm, Candid service description and install arguments

Inventory `ic0` imports, update, query and composite query exports, and lifecycle hooks

Bind typed arguments and results against the reviewed Candid interface, export names alone identify no argument types

Retain the installed module, including gzip encoding if used, and the decoded Wasm separately

For a chunked install, reconstruct the ordered payload and verify its aggregate digest

Bind network, subnet, canister principal, certified state time and `/canister/<canister_id>/module_hash` to the SHA-256 of the installed module

Verify the certificate against the chosen trust root for a deployed claim

A hash alone cannot supply code, private memory or message history

## Execution and evidence

Use a pinned PocketIC server and client, then fix subnet topology, time, initial cycles, controllers, installation mode and scheduling steps

Keep non-replicated query observations separate from committed updates

A local schedule witnesses only the explored order

Model one message execution per step, then link each outgoing call to its response and callback while retaining caller and callee principals, raw payloads, wait mode, attached and refunded cycles, execution charges and any cleanup

Other updates can intervene before the callback

A trap rolls back that execution’s application changes while earlier commits survive

Record cleanup effects independently

A reject alone cannot establish that the peer made no changes

Track heap and stable memory separately through upgrades, record persistence options, hooks and version boundaries, and mark unavailable memory deltas incomplete for properties that require them

Account for unresolved peer effects even when the ingress request has ended

## Acceptance

| ID | Fixture | Required observation |
|---|---|---|
| IC01 | From 10 credits reserve 4, let the peer succeed and commit the callback | Free 6, done 4, no pending ticket · Record separate send, peer and callback executions |
| IC02 | Repeat with a callback that writes then traps and no cleanup changing the ledger | Free 6, pending 4, done 0 · The peer commit survives and no automatic reimbursement occurs |
| IC03 | A bounded-wait call yields `SYS_UNKNOWN` | Keep the outcome unresolved until independent evidence establishes disposition · Infer no refusal or duplicate credit |

## Sources

- [Rust testing](https://docs.internetcomputer.org/languages/rust/testing/) and [PocketIC](https://docs.internetcomputer.org/guides/testing/pocket-ic/)
- [Canister ABI](https://docs.internetcomputer.org/references/ic-interface-spec/canister-interface/), [state tree](https://docs.internetcomputer.org/references/ic-interface-spec/) and [large modules](https://docs.internetcomputer.org/guides/canister-management/large-wasm/)
- [Message execution](https://docs.internetcomputer.org/references/message-execution-properties/) and [upgrade semantics](https://docs.internetcomputer.org/references/ic-interface-spec/abstract-behavior/)
