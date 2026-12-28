# Reconcile a lending pool

One account supplied 254 units of asset 42 and another borrowed 1

Both pool snapshots show 253 net, but only the first agrees with the two accounts

| Snapshot | Supplied | Borrowed | Net | Consistent |
|---|---:|---:|---:|---|
| User positions | 254 | 1 | 253 | Reference |
| First pool snapshot | 254 | 1 | 253 | Yes |
| Second pool snapshot | 255 | 2 | 253 | No |

## Run the check

Install the [release prerequisites](https://github.com/ever-guild/rattle/tree/main/tools/tolk#install-the-release) first, including Node.js 24 and Acton 1.2.1, and put the release tools on PATH

Then from this project directory

```bash
rattle-tolk check --json
rattle-tolk replay .rattle-tolk/runs/latest/bundle.json --case positions --json
```

The first check also verifies the standard library and can take several minutes

`bundle.json` indexes the files in its run directory. Replay also needs the matching `.rattle-tolk/models/<key>/` directory, so keep the whole run directory and that model directory together rather than copying `bundle.json` alone.

Expect `modelProof=proved` and `traceCheck=matched` for two steps

A match means the [reconciliation contract](contracts/Reconciliation.tolk) accepted the first snapshot and flagged the second

[Acton](tests/reconcile.test.tolk) loads the Tolk ports of User and Master into a local TVM with [synthetic storage](tests/books.tolk)

It reads two signed principals with `get_asset_principal` and both pool components with `get_asset_total_principals`

The contract receives the four unsigned magnitudes

[Rattle](verification/model/src/lib.rt) checks the result against the [AnTT rule](verification/model/specs/Lib.antt) for one supplier, one borrower and one asset

## Replay a missed discrepancy

Run this in a fresh demo copy

```bash
(
  set -euo pipefail
  src=contracts/Reconciliation.tolk
  original=$(mktemp)
  cp "$src" "$original"
  trap 'cp "$original" "$src"; unlink "$original"' EXIT
  sed -i 's/m.supplied == m.poolSupply \&\& m.borrowed == m.poolBorrow/m.supplied - m.borrowed == m.poolSupply - m.poolBorrow/' "$src"
  rc=0
  rattle-tolk test --json > mismatch.json || rc=$?
  test "$rc" = 4
  jq '{case, traceIndex, error}' mismatch.json
)
rattle-tolk test --json
run=$(jq -er .runId mismatch.json)
rc=0
rattle-tolk replay ".rattle-tolk/runs/$run/bundle.json" --case positions --json || rc=$?
test "$rc" = 4
```

The net check misses both differences, so test and replay exit with `4` at `/audit/consistent` with expected `false` and actual `true`

The restored check matches while replay still reproduces the saved failure

## Compare the port with FunC

[Master](contracts/master.tolk), [User](contracts/user.tolk) and [Blank](contracts/blank.tolk) come from [evaafi/contracts at d9138cb](https://github.com/evaafi/contracts/tree/d9138cb24f03b53522774351aceb38c51a047eee/contracts) under the [Business Source License 1.1](LICENSE.md)

Use the ports for local research only and keep the license with every copy

The port started with [Acton 1.2.1](https://github.com/ton-blockchain/acton/releases/tag/v1.2.1) and [`@ton/convert-func-to-tolk` 1.0.0](https://www.npmjs.com/package/@ton/convert-func-to-tolk/v/1.0.0)

The Tolk 1.5 sources use explicit imports, TVM dictionary operations and explicit IDs for the legacy upgrade header

Run the optional reference check with npm, curl, GNU tar and xmllint

```bash
bash reference/check.sh
```

The [runner](reference/check.sh) checks the pinned archive, compiles all three originals with FunC 0.4.6 and runs [the same checks](reference/positions.tolk.in) on both builds

It covers the base workchain, principal lookup including an absent asset, supply and borrow rounding and both aggregate principals

## Scope

The second snapshot and the net check are deliberate controls and provide no evidence of an incident on the network

The driver checks two messages to Reconciliation and the proof covers the comparison rule

The test harness supplies the snapshots, calls the getters and converts signed values

The full storage layout uses dictionaries and references outside the flat profile

The exercise leaves lending transitions, upgrades, address compatibility, rollback and equivalence of the ports unverified
