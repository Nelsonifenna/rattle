# Run the A06 router offline

Start from three funded accounts and nine signed calls. Change the routing view after the first send. Compare delivery of the same bytes with and without the split

From `tools/contracts` on Linux x86_64, set `SDK_SOURCE` to the extracted [SDK 0.7.7](https://github.com/gosh-sh/avm-sdk/releases/tag/avm-dev-7df503c0d9af-sdk-da280e8cb8c6). Use Rust 1.98.0 for the host, Python 3.10+ and a fresh output directory per run

```sh
acceptance/avm-open.sh --fetch
acceptance/avm-open.sh /tmp/a06
cat /tmp/a06/summary.json
```

Only `--fetch` needs the network. The default run builds the [router](../routing/src/lib.rs) with the SDK builder, Rust 1.99.1 and `wasm32-unknown-unknown`. With a built router, `--wasm` needs only `SHA256SUMS`, `host/` and the Wasmtime profile from the SDK

```sh
acceptance/avm-open.sh /tmp/a06-replay --wasm /tmp/a06/contract.wasm
rattle-contract audit resources --evidence /tmp/a06-replay/split-fee.json
```

`local-router-rules` means the driver reproduced both thread assignments. It hashes the little-endian epoch and each mask, value and thread in journal order. The first matching rule wins. Older fee records without rules report `supplied-view`

Compare `split-fee.json` from the default case with the [saved run](../../../tests/fixtures/avm/router-fee.json). The [installed driver](../../../packaging/smoke.sh) rejects a forged local route even when the fee and refund add up

For an independent control, collect a fresh SDK run or use an existing capture

```sh
acceptance/avm-routing.sh /tmp/control
acceptance/avm-open.sh /tmp/comparison --reference /tmp/control
```

[Capture](capture.py) reads the initial accounts and signed external messages. [Check](check.py) compares the unsplit execution with the SDK after both runs. It checks 23 guest calls, 27 account snapshots, request and callback IDs, balances, rent and the paid guest preview. Each journal must replay byte for byte

| First delivery | Reserve | Compute and pages | Receiver gets |
| --- | ---: | ---: | ---: |
| Same partition | 8 | 0 | 5 + 8 |
| Split after send | 8 | 1 | 5 + 7 |

Both routes transfer 11 units of ECC 7. The sender prepays the reserve once. See `local.json` and `split.json` for the rules, guest bytes, fuel, callbacks and account hashes

## Replay captured calls

Use [saved block windows or account events](../../../README.md#replay-avm-routes). The command checks the input digest, repeats both routes and compares the journals byte for byte

```sh
acceptance/avm-open.sh "$run/stand" --routes "$run/history" "$index"
python3 -B acceptance/avm_routes.py "$run/history" "$index" "$run/stand/routes.json"
```

The [independent checks](../../../acceptance/avm_routes.py) need Python 3 and `jsonschema`. They recompute the SHELL totals, compare both routes with the SDK queues and reject changed evidence

Try `--block-count 1` and `--block-count 2` on Shellnet with `--before 1797789633`. Pass the second window to `history --routes` with `--peer`. Expect two blocks and one call. The driver rejects conflicting copies. The SDK rejects a changed parent or Merkle leaf 9 across all copies

For a reserve of 106 SHELL the local budget is 1,031,871,955 FUEL. The split budget is 106,000,000. At 1,032 SHELL both reach the cap. The journal keeps the rules and budgets. Actual usage, charges and the outcome stay unknown

## Check payment reserves

The [payment guest](../rent/src/lib.rs) sends 1, 5 or 1,000 SHELL to each DApp with and without a callback

Both commands use `target/debug/rattle-contract` unless `WC_DRIVER` points to another build

```sh
acceptance/avm-routing.sh /tmp/payments --reserves
acceptance/avm-open.sh /tmp/replay --reserves /tmp/payments
cat /tmp/replay/summary.json
```

The [collector](../../../acceptance/reserves.py) runs 72 payments on the SDK stand from copies of one funded state

The [replay](payments.py) needs the capture and the same SDK files as `--wasm`

| Reserve in SHELL | Same DApp, one thread | Other DApp | Same DApp after a split, model only |
| ---: | --- | --- | --- |
| 0 | Receiver runs free | Sender stops with status 58 | Payment check stops before Wasm with status 56 |
| 1, 3 or 8 | Receiver gets the whole reserve | Receiver gets the reserve less 1 | Receiver gets the reserve less 1 |
| 1,031 or 1,032 | Free cap | Paid budget reaches the cap at 1,032 | Same paid budget |

For 36 local sends, `payments.json` pairs the original route with a split after enqueue, preserving the message bytes and sender debit

The [SDK previews](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/cli-reference.md#L30-L44) run 30 paid calls and reject six before Wasm without committing effects

With zero reserve the model leaves `settlement` null until a delivery receipt establishes the fate of the transfer

## Scope

This host accepts two pinned Wasm modules and their matching code selections, starts after deployment and uses the signed message time as local block time

The router covers isolated delivery, failed handlers, unpaid rent and frozen rejection

The fixture takes the frozen rejection fee from transferred SHELL

The final callback alone cannot distinguish that allocation from a reserve deduction

The SDK ships host crates from runtime revision `3875e2abc74a`. Wasmtime 48.0.8 uses the release price table. Routing changes and settlement run here. The official stand has no split control. Keep A06 open until the target runtime confirms the split settlement
