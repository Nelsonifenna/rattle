# CP0 coverage

The [inventory](coverage.json) follows the donor catalogue in array order

The [builder](../tools/tvm/lib/inventory.ts) joins the two catalogues, the Lean index and the Lean test suites by instruction ID

It reads the declared `InstrId` in each suite, including IDs that differ from file names

Aliases in the Fift assembler do not add rows

| Evidence | All CP0 IDs | In `cp0-arith-v1` |
|---|---:|---:|
| Listed | 919 | 12 |
| Covered by the P02 decoder | 12 | 12 |
| Modelled by the executable handler | 12 | 12 |
| Covered by P03–P05 on reachable states | 12 | 12 |
| Compared in Lean and Fift | 12 | 12 |
| Reached in at least one successful program | 12 | 12 |
| Reached in at least one exceptional program | 12 | 12 |
| Linked to P06–P09 and the checked corpus | 12 | 12 |
| Without a local reference vector | 907 | 0 |

[P01](CLAIM.md#single-root-boc) checks the input cell and [P02](CLAIM.md#instruction-decoding) covers all 282 legal encodings of the 12 IDs

An ID can occur in programs with different outcomes. A program ending in an exception need not fault at every instruction it reaches

The 24 [fixed requests](fixtures/cp0-arith-v1/vectors.json) cover 14 successful and 10 exceptional exits. The 256 [generated requests](fixtures/cp0-arith-v1/mixed.json) add 144 successes and 112 exceptional exits

For example, V10 pushes NaN and fails at `ADD`. Program `m006` pushes NaN and completes with two quiet additions

Program `m013` decodes `DUP` after a failing `MULDIVC`. It supplies no execution evidence for `DUP`

The [inventory command](README.md#check-the-saved-results) validates the links and runner results offline. Its `checked` count records IDs linked to proof roots. A fresh [batch check](README.md#check-the-regression-corpus) is required for a proof verdict. Only [qualification](README.md#qualify-the-arithmetic-profile) on a merged commit can issue a receipt

The [inventory test](../tools/tvm/tests/inventory.test.ts) adds an instruction without a vector to an in-memory copy, then checks that the missing count rises to 908 and the profile totals stay the same

## Read a row

- `cp`, `family`, `prefix`, `checkLen`, `skipLen` and `operands` describe the encoding
- `since`, `stack`, `effects`, `flow` and `gas` carry catalogue metadata, where `null` means the field is absent
- `index` is a line in [Index.lean](https://github.com/Gusarich/tvm-lean/blob/e1f334f71a06eb507a5459f1376c5f35826ffc77/TvmLean/Spec/Index.lean) and `suite` locates the donor tests
- `catalogueHandler` names a C++ symbol at the [catalogue implementation revision](https://github.com/ton-blockchain/ton/tree/f58297f1b668c7b49e8b30b65062951ca7c18acc), which the catalogue omits for `EXTCALL`
- `handler` and `variant` link the selected instructions to [origins.json](origins.json) by ID, including the Lean source digest, register effects, control flow, gas scope and C++ symbol checked in the [runner revision](https://github.com/ton-blockchain/ton/tree/0488cdb7cd63d23a7b06df1d0ff009195c5f335d)
- `positive` and `controls` name reached examples in the [original](fixtures/cp0-arith-v1/captures.json) and [generated](fixtures/cp0-arith-v1/mixed-captures.json) runner outputs
- `decoder` lists the exact encodings, operation constructor, P02 roots and joint root for the [concrete programs](CLAIM.md#concrete-programs)
- `step` records the [local rule](CLAIM.md#local-instruction-rules), [transition relation](CLAIM.md#reachable-steps), executable step, operation constructor and 19 quantified consumer roots. `stepRules` counts IDs with these links
- `references` lists the runners, `antt` names the handler and `assumptions` gives the profile, environment and native extension
- `proofRoots` lists the gas, run, observation and byte-indexed roots plus the joint root for each arithmetic ID. `limitation` records `cp0-arith-v1-only`. The other 907 rows have no end-to-end roots

The older [ton-org catalogue](https://github.com/ton-org/tvm-spec/tree/a9d4fb91bca3a9e53a572912c5d6648ad756f28a) is retained as a historical reference

Both [locked catalogues](NOTICE.md) report version `0.0.5` and agree on all 919 layouts in 17 families

The reviewed catalogue changes the result of `BALANCE` from an integer to a tuple and the store error of `STSTDADDR` and `STOPTSTDADDR` from 9 to 8

[The delta ledger](deltas.json) records the cases to test when those instructions enter a profile

## Follow Counter

Run `node tools/tvm/cli.ts inventory --check --counter --json` with the [pinned tools](README.md#check-the-saved-results)

The [probe](../tools/tvm/lib/counter.ts) builds a temporary copy through `prepareActon`, checks the BoC and disassembly digests, runs `testActon` and requires one passing `test single` result

| Requirement | Tolk source | Acton listing | Test and result |
|---|---|---|---|
| Read the stored sequence number | [CountState.last](../tools/tolk/examples/single/contracts/types.tolk#L2) and [storage read](../tools/tolk/examples/single/contracts/Counter.tolk#L11) | Line 43, `LDU 64` after `PUSHCTR c4` | [Start with last equal to 0](../tools/tolk/examples/single/tests/flow.test.tolk#L13), then accept sequence 1 |
| Require a larger sequence number | [Compare q with last](../tools/tolk/examples/single/contracts/Counter.tolk#L13) | Line 51, `GREATER` | [Send the same request twice](../tools/tolk/examples/single/tests/flow.test.tolk#L20-L21), the first succeeds |
| Reject a repeated number | [Raise 402](../tools/tolk/examples/single/contracts/Counter.tolk#L13) | Line 52, `THROWIFNOT 402` | [The second request exits with 402 and current returns 7](../tools/tolk/examples/single/tests/flow.test.tolk#L21-L22) |

These three rows have disassembly evidence and a contract test

There is no isolated reference comparison, gas attribution or AnTT theorem for any of the three sites

The arithmetic decoder rejects their opcodes and other code pages before execution

[Decoder tests](../tools/tvm/tests/profile.test.ts) also cover an unknown instruction after a valid prefix, a truncated operand and a nonzero code page

## Open question

V01 takes five Lean transitions and the Fift log gives four steps

The Lean adapter counts the final halt, while the Fift script exposes only final fields

Can the implicit return and quit transitions be aligned at every halt?

The [raw results](fixtures/cp0-arith-v1/captures.json) retain both counts for further work

Step counts stay outside the [comparison](CLAIM.md)
