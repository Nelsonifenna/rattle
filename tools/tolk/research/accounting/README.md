# Follow a refused update

A holds +254 and B holds −1

A request to add 3 to B fits in one position, but the positive total would reach 256

[Register](register/contracts/Register.tolk) checks both totals before writing and returns 405

[Desk](pair/contracts/Desk.tolk) can see the positions, while [Totals](pair/contracts/Totals.tolk) owns the shared limit

Desk writes +2 provisionally and sends a Record

Totals refuses the Record with 405 and the emulator returns it to Desk

| After delivery | B | Positive | Negative | Desk ID | Totals ID | Busy | Failed |
|---|---:|---:|---:|---:|---:|---|---|
| Second Ack | −1 | 254 | 1 | 2 | 2 | No | No |
| Shift 3 | +2 | 254 | 1 | 3 | 2 | Yes | No |
| Refused Record | +2 | 254 | 1 | 3 | 2 | Yes | No |
| Returned Record | −1 | 254 | 1 | 3 | 2 | No | Yes |
| Ack 4 | 0 | 254 | 0 | 4 | 4 | No | No |
| Ack 5 | +1 | 255 | 0 | 5 | 5 | No | No |

## Run both checks

Use the [pinned compiler and tools](../../ACCEPTANCE.md#run-the-driver-from-a-checkout) and run from `tools/tolk`

```bash
node tests/compat/settlement.ts
```

The [test](../../tests/compat/settlement.ts) runs the subject assertions separately, checks each model and compares every application step in the capture tests

It removes a write to the negative total in a copy of Register and breaks restoration of B in a copy of Desk

The run and offline replay must both return `4` at `/book/N` and `/desk/bN` respectively

A missing return in the evidence gives exit `5`

When Totals actually omits the Ack, the complete trace gives exit `4` at `/totals/actions`

Changing Ack to bounce gives exit `4` at `/totals/actions/0/bounce` in the run and replay

After deployment, all three contracts reject empty and one-bit messages with `400` before checking the sender

Only deployment carries [StateInit](https://docs.ton.org/tvm/instructions) in this profile, the driver checks its code, data and address

Restoring each contract must recover the original observations

The [proof controls](../../tests/compat/settlement-proof.ts) change the Ack flag, refuse a valid Record and give a waiting Ack 99 deliveries

Each edit first trips the lock

With only the reviewed definition digest updated, `ack-message`, `record-priority` and `completion` respectively fail with exit `3`

After each restoration the executable hash and the observations must match the clean run

Set `KEEP_ACCOUNTING_RUNS=1` to keep the projects and their original bundles in the printed directory

To keep the traces for inspection, run the driver in each project

```bash
cd research/accounting/register
../../../src/cli.ts check --json
../../../src/cli.ts replay .rattle-tolk/runs/latest/bundle.json --case public-register

cd ../pair
../../../src/cli.ts check --json
../../../src/cli.ts replay .rattle-tolk/runs/latest/bundle.json --case public-pair
```

## What the proof covers

[Register](register/verification/model/specs/Lib.antt) preserves both exact sums after every request from zero

[The pair](pair/verification/model/specs/Lib.antt) starts with a successful Bind

`pair-history` projects the settled slots onto the sequence of committed shifts

A refusal keeps both slots and totals, while Desk consumes the request ID

`register-priority` and `pair-priority` decide from the sender, ID, requested movement and a recount of both resulting totals

When the request fits, `pair-commit` derives the Record and Ack from those checks, including after a refusal left the two IDs apart

`record-message` sends 200000000 nanoTON to the bound peer with a bounce, `ack-message` sends 50000000 to the owner without one

Both sends use mode 0

`completion` counts the messages left to deliver from the logical queue

The count falls from two at issue to one after Record and zero after Ack or return

Read `pair.composition` in `accounting-summary.json` alongside the model key and delivery assumptions

`model-proved` covers the [serialized schedule](../../../../spec/tolk.accounting.spec.md#composing-the-pair) with authentic delivery, sufficient funds and no action failures

Without a checked S1 for both contracts the result stays `trace-only` and the proof check remains incomplete

The [Register adapter](register/verification/src/main.rt) and [pair adapter](pair/verification/src/main.rt) decode the cells, compare addresses and encode the modeled writes and sends

The proof trusts those adapters and the trace checker

`tolkEquivalence=not-proved` applies to both projects

These public cases use their own wire format and provide no results for [the blind evaluation](../../../../spec/tolk.accounting.spec.md#acceptance)
