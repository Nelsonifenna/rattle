# Moon.cx: check swaps and refunds from four saved accounts

Two USDT requests start with the same pool data and both return compute exit `0`

The [regression](check.mjs) checks whether the pool returned the input or asked its Jetton wallet to make a transfer

| USDT step | Minimum in raw units | Expected message | Pool data |
|---|---:|---|---|
| 2 | 880263 | Refund 1234567891 nanograms | Unchanged |
| 3 | 880262 | Request a transfer of 880262 USDT units | Both reserves change |

## Original captures

Set `CAPTURES` to the pilot’s `snapshots` directory with the [22 December 2026 TON Center responses](https://github.com/ever-guild/rattle/issues/14) for `USDT.json`, `CELL.json`, `LONG.json` and `KABAN.json`

The [preparation script](prepare.mjs) checks the response digests, masterchain sequence numbers and root hashes of code and data for the four addresses selected from the [Moon pool list](https://gw.moon.cx/v1/pools/cpmm)

The reference run remains `BLOCKED` without the original captures because a new RPC query can return different reserves

Keep the output directory private and use a fresh copy for each experiment

The repository excludes pool bytecode, RPC responses, trace bundles and SDK sources

## Prepare the requests

From [`tools/tolk`](../../), use Node.js 24 to install the [locked dependencies](../../package-lock.json) and unpack [Moon SDK 3.0.0](https://www.npmjs.com/package/@moon-cx/sdk/v/3.0.0) beside them so both use the same TON library

```bash
npm ci --ignore-scripts
work=$(mktemp -d)
curl -fsSL https://registry.npmjs.org/@moon-cx/sdk/-/sdk-3.0.0.tgz -o "$work/sdk.tgz"
echo "8c02274e43a13757fa3fc4ddbc2e285533439ef38f28f3302e1609af54552fef  $work/sdk.tgz" | sha256sum -c -
mkdir -p node_modules/moon10
tar -xzf "$work/sdk.tgz" -C node_modules/moon10 --strip-components=1
node research/moon/prepare.mjs "$CAPTURES" "$work/project"
```

The SDK sets the minimum output for each request and checks the encoded message before execution

The [Rattle model](main.rt) computes the quote independently by rounding the remaining output reserve up and subtracting it from the previous reserve

It rounds each fee down separately and computes Q128 growth in two 64-bit limbs

The [decoder](decoder.mjs) reads both reserves, both 256-bit accumulators, protocol fee balances, fee rates, LP supply and the pool’s Jetton wallet

It reads the transfer recipient from the body and keeps the refund amount separate from the native value sent

## Run offline

Follow the [checkout instructions](../../ACCEPTANCE.md#run-the-driver-from-a-checkout) for the pinned compiler

For an installed candidate set `RATTLE_TOLK_CLI` to the absolute path of [`tool/src/cli.ts`](../../src/cli.ts) and `RATTLE_SOURCE` to the matching release source directory

The published [alpha.2 driver](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.2) predates the snapshot command

```bash
node research/moon/check.mjs "$work/project"
```

The [runner](check.mjs) starts with a clean project and temporarily edits files in it, including the cached development executable

It restores each changed file and replays the saved comparison with an empty `PATH` and no compiler source

| Check | Expected result |
|---|---|
| Six requests per pool | Each query appears once per pool, with 20 transfer requests and four refunds across all pools |
| Refund | The data root before step 2 equals the data root before step 3 |
| Change `>=` to `>` | Exit `4` at USDT step 3 on `/moon/x`, expected `939485891297` and observed `940715520918` |
| Change the transfer amount | Exit `4` on `/sends/0/amount` |
| Flip the lowest bit of the growth increment | Exit `4` on `/moon/growth` |
| Damage the saved evidence or remove a required step | Exit `5` before comparison |

## Check the minimum output rule

Use [Bazel 9.3.1](https://github.com/bazelbuild/bazel/releases/tag/9.3.1) to run the [rule check](check-rule.sh) separately

```bash
bash research/moon/check-rule.sh
```

To include the result in the regression report, append `--prove-rule` to the [runner](check.mjs) command

The runner checks that the rule source digest matches the project and records the theorem and typing digests under `checkedProperties`

The [specification](rule/specs/Lib.antt) for [`accepts(paid, minimum)`](rule/src/lib.rt) takes two `u64` values and requires a positive quote at least as large as the minimum

The compiler must accept equality for a positive quote, reject the strict control against the same specification and accept the restored source

The script prints the directory containing the proof logs

The proof assumes a supplied quote and covers only the minimum output decision

Quote arithmetic, sender identity, gas sufficiency, field decoding and the deployed implementation remain outside the proof

A match reports `modelProof=unproved` and `tolkEquivalence=not-proved` and establishes no result for the recipient wallet
