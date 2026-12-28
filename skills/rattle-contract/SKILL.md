---
name: rattle-contract
description: Inspect Rust contract Wasm for NEAR or Acki Nacki, attach a WC/1 sidecar, compare reservation traces and replay saved evidence
license: Apache-2.0
---

# Check contract evidence

Read the [driver guide](../../tools/contracts/README.md) and [acceptance matrix](../../tools/contracts/acceptance/matrix.json). WC/1 is in development. It has no published release bundle

Start with the artifact and the intended claim

- For a saved run use `replay` with its independent index digest and original installed oracle. Keep the network off
- For a binary use `inspect` with the explicit target. Choose `near-wasm-v1` for NEAR or `acki-avm-v2` for AVM. Keep ACAB and descriptor with their exact Wasm. Route a native TVM envelope separately
- For a source tree record package, features, method set and output path. Use `attach` outside the original tree. Review the projection and expectations before updating the lock
- For a provider read use a credential-free endpoint. Retain the receiver, network discriminator and block. Compare code offline with `bind`. Resolve global code again at each receipt. Never join latest-only account reads into a historical snapshot
- For [AVM events](../../tools/contracts/README.md#check-indexed-avm-events) use `capture --project` with the chosen Block Manager, both Unix time bounds and `--events --event-blocks`. Add `--include-block` for known queue entries outside the index
- For [AVM routes](../../tools/contracts/README.md#replay-avm-routes) use `capture --block-count N --before UNIX_SECONDS` or existing event captures. Run `history --routes` and check the open stand journal with `audit avm-history --route-journal`. Report provider labels, simulated routes and missing settlement evidence separately
- For [AVM payments](../../tools/contracts/README.md#check-avm-payments) use `settlement --sdk-run` and `audit avm-settlement` for the local routing fixture. Use `history --expect-payments` and `audit avm-history` for [Shellnet observations](../../tools/contracts/README.md#repeat-the-shellnet-experiment). Check the first mismatch and missing images. Only the explicit `--submit-shellnet` trial sends test messages
- To [link events to a block window](../../tools/contracts/README.md#link-events-to-a-block-window), add `--event-source PATH INDEX_SHA256` for each account and `--require-event-link MESSAGE_ID` for each call. Check the execution role. Several outputs can share one producer. Keep block totals separate from per-call charges
- For [metered jobs](../../tools/contracts/README.md#check-metered-jobs) run `acceptance/avm-metered.sh` with both pinned SDKs. Compare ECC 7 separately from SHELL. Use `audit metered-price` for the body and `acceptance/meter_proof.py` for the AnTT check. Keep constructed guest inputs separate from stand receipts
- For [AVM rent](../../tools/contracts/README.md#check-storage-rent) use `audit resources --evidence rent.json`. Check the recorded callback status separately from the expected status. A stand receipt cannot establish network settlement
- For [AVM history](../../tools/contracts/README.md#replay-avm-history-offline) pin the SDK reader separately. Run `history --project` with each peer capture and its digest. Use `--require-callback` for delivery or `--expect-callback` for the expected remote status and body digest. Take expectations from the application case before reading the reply. Replay with `audit avm-history`. Keep remote status, handler outcome and settlement separate
- For a new local example use `init --target TARGET --reference`. Review the two-ticket scope before accepting it with `--approve-scope`. Run `check` on a fresh isolated host and retain its index digest. Use `reexecute` with the original project for a second host run. Read [Rattle](../rattle/SKILL.md) and [AnTT](../antt/SKILL.md) before changing the model

Report the first difference, missing evidence and scope. Keep arithmetic proofs, matching traces, runtime admission and source identity separate. A failed child can leave a pending obligation after a successful transaction. A matching replay cannot prove implementation equivalence
