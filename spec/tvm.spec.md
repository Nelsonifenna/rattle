# TON Virtual Machine in AnTT

Implementation proposal · 24 December 2026 · Phase 1 of 2 · Target path `spec/tvm.spec.md`

[Baseline Rattle](https://github.com/ever-guild/rattle/tree/e52c48c0110de3ad80f8c31c007236b722026b1d) · [Lean source](https://github.com/Gusarich/tvm-lean/tree/e1f334f71a06eb507a5459f1376c5f35826ffc77) · [Current Tolk contract](tolk.spec.md) · [Next phase](k.spec.md)

## 1. Decision and deliverables

Build an executable, typed model of the TON Virtual Machine in AnTT. Adapt the Lean definitions and tests from Daniil Sedov's `tvm-lean`. Keep a reproducible Lean runner and a separately built TON C++/Fift runner as comparison points. Neither runner participates in the AnTT proof.

A developer must be able to give the project a saved code BoC, an initial stack and an execution profile, inspect the first disagreement, replay it offline, and check a theorem about those exact inputs. The first accepted profile runs complete straight-line programs from a restricted CP0 subset in an ordinary code cell, from bytes through implicit return, exceptions, gas and final commit. Follow it with the remaining instruction families and real contract executions. Keep the 919-row coverage ledger visible from the first change.

Adopt the [x86 model's porting approach](../x86-model/x86/antt/README.md). Write reviewable AnTT definitions that expose the transition relation and executable decision procedures. Adapt regular tables mechanically where this saves work. Independently validate the mappings. The [Mathlib pipeline](../antt/mathlib/tools/run.sh#L45) pins Lean 4.35.0, while the [donor](https://github.com/Gusarich/tvm-lean/blob/e1f334f71a06eb507a5459f1376c5f35826ffc77/lean-toolchain) pins 4.24.0. Keep the donor unchanged. An optional trial with `IntVal` may inform the port. No upgrade of the donor or general Lean translator is required.

**Order of delivery.** Merge the formal model and qualify both `cp0-arith-v1` (T3) and `cp0-getter-v1` (T5) before starting K implementation. The first is a library milestone. The second demonstrates that the model executes actual compiled contracts. The gate is defined in section 10. A successful demonstration of one addition, an instruction inventory or agreement between runners cannot open it. K is never needed to build, test, prove or use TVM. Wider profile work continues independently.

## 2. Source lock and credit

| Input | Locked revision or identity | Use |
|---|---|---|
| [Rattle](https://github.com/ever-guild/rattle/tree/e52c48c0110de3ad80f8c31c007236b722026b1d) | `e52c48c0110de3ad80f8c31c007236b722026b1d` | Integration baseline. Record the actual reviewed project revision for each build |
| [Gusarich/tvm-lean](https://github.com/Gusarich/tvm-lean/tree/e1f334f71a06eb507a5459f1376c5f35826ffc77) | `e1f334f71a06eb507a5459f1376c5f35826ffc77`, Lean `4.24.0` | Model, semantics, test sources, Fift scripts and independent Lean runner |
| [Donor snapshot](https://github.com/Gusarich/tvm-lean/blob/e1f334f71a06eb507a5459f1376c5f35826ffc77/third_party/tvm-specification/UPSTREAM.json) | `ton-blockchain/tvm-specification@522a6893d7445f09339724cb4a9d96823c756ad9` | Fixed CP0 ledger, original JSON blob `b726f7b1acc250cd58fb5b9ad5057ed0124ed525` |
| [Reviewed catalogue](https://github.com/ton-blockchain/tvm-specification/tree/4c5d6da724a84b2609b30f634d8baa4c1161711d) | `4c5d6da724a84b2609b30f634d8baa4c1161711d` | Explicit metadata corrections. Keep the donor snapshot intact |
| [TON](https://github.com/ton-blockchain/ton/tree/0488cdb7cd63d23a7b06df1d0ff009195c5f335d) | `0488cdb7cd63d23a7b06df1d0ff009195c5f335d` | Independent C++ implementation and Fift libraries. For the arithmetic profile use global version 19 as selected by this build in mode 60 |
| [Existing Tolk setup](../tools/tolk/README.md) | Acton `1.2.1`, Node.js `24.x`, locked Tolk dependencies | Later local contract comparisons. Pin binary identities and the effective VM version separately |

The maximum supported version in [global-version.h](https://github.com/ton-blockchain/ton/blob/0488cdb7cd63d23a7b06df1d0ff009195c5f335d/common/global-version.h) identifies a test configuration. Never infer the version active on a network or in an Acton build from it. The donor has no matching global-version switch in `VmState`. Record the compatible instruction domain and all version differences. Treat later behavior as a separate versioned profile.

Keep an unmodified donor checkout outside the normal build. For a history-preserving import, use a dedicated import commit with the pinned donor commit as second parent, select only reviewed files under `tvm-model/upstream/` and keep that parent through merge. Do not copy donor CI, runtime caches or unrelated fixtures. A manual port without an imported tree still needs an origin map, exact attribution and a reproducible retrieval recipe. Preserve donor authorship for imported commits and credit adaptations separately.

Ship the complete [MIT notice for Daniil Sedov, 2026](https://github.com/Gusarich/tvm-lean/blob/e1f334f71a06eb507a5459f1376c5f35826ffc77/LICENSE) and [MIT notice for TON Core, 2025](https://github.com/Gusarich/tvm-lean/blob/e1f334f71a06eb507a5459f1376c5f35826ffc77/third_party/tvm-specification/LICENSE) with the relevant adaptations, tables and any package containing them. Record additional source-specific notices in `NOTICE.md`. Do not relicense third-party code. Keep the C++ reference outside the model source tree. EVAA material remains under its existing research license.

### Rebuild the instruction ledger

Join `TvmLean/Spec/Index.lean`, the vendored JSON array `instructions` and the reviewed JSON by exact instruction name. Parse `InstrId` in tests instead of inferring it from a filename. Preserve punctuation and distinguish instruction IDs, aliases, parameterized encodings and shared handlers. Exclude `fift_instructions` from the denominator.

The baseline has **919 unique IDs in 17 families**. The audited fingerprint is SHA-256 `e7d96efc8276c0dc5393ccdc40cfdad3bf53078a0874ad36a0ff018a1b83bb0c`. In donor array order, encode `name`, `category`, `layout.prefix`, `layout.checkLen` and `layout.skipLen` as UTF-8 fields separated by one tab, integers in unsigned decimal, LF after every row, no header or BOM. Check these fields against the Lean index. Both catalogues report version `0.0.5` and the layouts agree. The later catalogue changes `BALANCE` to a tuple result and corrects the documented store error for `STSTDADDR` and `STOPTSTDADDR` from 9 to 8. Require explicit regression cases when those IDs enter a profile.

| Family | Count | Family | Count | Family | Count |
|---|---:|---|---:|---|---:|
| arithmetic | 246 | cell | 199 | dictionary | 143 |
| continuation | 98 | stack | 50 | crypto | 50 |
| config | 42 | tuple | 34 | exception | 17 |
| debug | 8 | message | 7 | address | 6 |
| basic_gas | 4 | globals | 4 | prng | 4 |
| misc | 4 | codepage | 3 | Total | 919 |

One `coverage.json` record per ID must link source symbols, encoding and version predicates, supported variants, AnTT symbols, positive tests, error or boundary controls, reference runs, theorem roots, host assumptions and limitations. Track each dimension separately. A successful decode followed by an empty-stack failure counts as decode and underflow evidence only. Show counts both per profile and against 919. Keep new or unlisted TON behaviors in a separate delta ledger. Freeze, diff and review the lock, ledger, golden vectors and impacted claims together on upgrades.

## 3. Repository layout and responsibility

All paths in this table are proposed relative to the repository root. Read [AGENTS.md](../AGENTS.md) and the [AnTT guide](../skills/antt/SKILL.md) before writing proofs.

| Path | Responsibility |
|---|---|
| `tvm-model/{README,CLAIM,COVERAGE,NOTICE}.md` | Setup, exact theorem scope, assumptions, unsupported cases, attribution |
| `tvm-model/{sources.lock.json,origins.json,profiles/,licenses/}` | Source and binary pins, upstream file and symbol → AnTT declaration, adaptation notes, tests, licenses |
| `tvm-model/antt/antt-project.json` and `src/Lib.antt` under that project | Project `Tvm` with `src` as source root, `std` and `native` from one checker distribution, native extension `nat` only |
| `tvm-model/antt/src/{Value,Cell,State,Decode,Gas,Exec,Step,Run,Observation}.antt` | Pure semantics. Split large families into indexed modules |
| `tvm-model/antt/src/Proofs/` | Data invariants, decoding, execution, progress, gas, trace and observation theorems |
| `tvm-model/consumer/` | Separate AnTT client of the public interface, expected statements and concrete witnesses |
| `tvm-model/reference/{lean,fift}/` | Pinned adapters for the donor and TON. Keep local corrections isolated here |
| `tvm-model/{schemas,fixtures,tests}/` | Closed JSON Schemas, executable fixtures, reference observations, negative controls |
| `tools/tvm/{cli.ts,lib/,tests/}` | Node 24 orchestration, reports, evidence, replay. Keep the public Tolk CLI unchanged |

Use `pub mod` from `Lib.antt` or nested module indices. Validate reachability of every required declaration. Pin the checker, exact mount tree and flags. Allow a locally pinned checker or the [matching prebuilt bundle](../docs/index.md#check-an-antt-library). A staging script may resolve absolute mount paths in a temporary project. Never commit machine-specific paths.

With the in-tree library mounts, use the following `tvm-model/antt/antt-project.json` and the [consumer pattern](../x86-model/x86/example/antt-project.json). The consumer is a sibling project named `TvmConsumer` with `src` as source root, the same native extension and an additional mount `"Tvm": "../antt"`. Keep proof and statement namespaces separate.

```json
{
  "name": "Tvm",
  "src": "src",
  "mounts": {
    "std": "../../antt/lib",
    "native": "../../antt/lib/native"
  },
  "native-extensions": ["nat"]
}
```

## 4. Porting contract

Except for the repository-level `Tests/` directory, source locations below are relative to [TvmLean/](https://github.com/Gusarich/tvm-lean/tree/e1f334f71a06eb507a5459f1376c5f35826ffc77/TvmLean). For each source definition record `adapted`, `generated`, `external`, `deferred` or `superseded`, its reason and evidence. Keep the original module structure when practical.

| Source | Required AnTT interpretation |
|---|---|
| `Model/Value/IntVal.lean`, `Model/Basics/Bytes.lean` | Finite signed 257-bit values or distinct NaN. Use [native.Int](../antt/lib/native/src/Int.antt) or an equivalent checked representation. All mathematical intermediates have the required precision |
| `Model/Cont/Cregs.lean`, `Model/State/*.lean` | Mutually recursive values, continuations and saved registers. Start with the accepted constructors, then extend. Include saved stack, arguments, registers and code position in equality |
| `Model/Cell/*.lean`, `Boc.lean` | Bitstrings, ordered refs, checked slices and builders. Use structurally decreasing recursion or an indexed acyclic cell table. Reject unsupported forms before using hashes or depth |
| `Model/Instr/{Ast,Codepage/Cp0,Asm/Cp0}.lean` | Read actual bits and references. Return instruction, operands, consumed bits and successor slice. Track charged width independently of payload length. Keep assembly out of the trusted decoding path |
| `Semantics/VM/{Monad,Ops/*}.lean` | Explicit success or raised exception carrying the post-operation state. `ExceptT Excno (StateM VmState)` retains prior changes on failure. Model rollback and commit separately |
| `Semantics/Exec/Dispatch.lean` and instruction families | Enforce stack prerequisites, ordered typed pops, checked push, gas and exceptional successors. Reject an unsupported variant before interpreting it |
| `Semantics/Step/{Step,Run}.lean` | Ordinary instruction, exception transfer, continuation entry, implicit return or jump, raw halt, commit and observed exit |
| `Model/Host/Host.lean` and `Native/` | Typed external requests, responses and assumptions. No production host dependencies in the pure model |
| `Validation/Canon/`, `Validation/Oracle/Runner.lean`, `Tests/Harness/OracleHarness.lean` | Explicit conversion to the agreed observation. Keep raw data beside normalized fields |

Use constructive data for `Step`, `Runs` and existential witnesses, following the x86 port. An executable predicate requires a decision procedure. Use decreasing recursion, explicit indices and proof-carrying lookup. A Lean `partial def`, unchecked lookup or default after failure demands an explicit porting decision. In particular, `Continuation.beq` omits saved state in some constructors and `Cell.hashBytes` can return a fallback on failure. Neither behavior establishes equality. A malformed cell never acquires an ordinary zero hash.

### First porting unit

Start with `IntVal.signedFits257`, `IntVal.add` and `execInstrArithAdd`. Register the source symbol, exact file digest, target symbol, variant and proof roots together. Map Lean `Prop` to an AnTT type, a decidable guard to a Boolean plus its correctness lemma, an existential to a dependent pair and alternatives to a tagged sum. Keep actual step witnesses. Represent partial execution by induction on fuel. Use `native.Int` laws for open terms, reserving computation by unfolding for ground facts. Keep the external envelope separate from mathematical integers, which may exceed the signed range before a push.

For ADD the normal rule has premise `fits257(x+y)` and changes `prefix ++ [x,y]` to `prefix ++ [x+y]`. The error rules first test stack height, then typed pops, then the result. The corresponding QADD rule changes the final push only. Check both relations against the respective executors. Extend this pattern to `execInstrArithMulDivMod` with quotient-only, non-quiet, no-addend variants and directed rounding. Preserve the consumed bits from `decodeCp0WithBits` even for variants sharing one handler. Use this pair of ports to measure proof time and kernel memory before choosing a batch size for larger traces.

### State and transitions

The model state must include the bottom-to-top stack, current continuation with code slice and cursors, codepage, registers `c0–c5` and `c7`, gas record, committed snapshot, depth limit, loaded-cell identities, libraries, call frames, host counters and versioned environment. A profile may fix unused fields or quantify over them with a preservation lemma. Preserve sharing when it affects metering.

Specify the following interfaces as mathematical contracts. Names are proposed. Use AnTT syntax only in the implementation.

| Operation | Contract |
|---|---|
| `decode(profile, slice)` | Return a unique supported instruction and remainder, a proven VM decoding error, or a specific profile limitation |
| `step(profile, env, state)` | Return a next state with event, a halt with raw code and state, or an explicit unsupported boundary. Operational exceptions transfer through `c2` |
| `Step(profile, env, before, event, after)` | Declarative relation with concrete constructors and a witness per transition. State the arithmetic and gas rules independently of the executable dispatcher |
| `run(profile, env, fuel, state)` | Iterate steps. At zero remaining analysis steps return a cutoff with the prefix. Finalize once on a VM halt |
| `observe(profile, result)` | Produce the typed observation in section 6. No ordinary exit code for a cutoff, unsupported state, malformed envelope or infrastructure failure |
| `checkTrace(input, trace, observation)` | Recompute decoding and transitions, check adjacency, outcomes and final observation. Prove successful checking implies a corresponding `Runs` witness |

Do not define the entire relational semantics as equality to `step` and then use reflexivity as the correctness proof. Determinism is relative to fixed environmental responses. Track analysis steps separately from TVM gas. Preserve the donor's raw result as data if its zero-fuel path returns `fatal`. Classify that case as cutoff.

For wider profiles distinguish live `c4/c5`, a prior explicit commit, automatic commit and returned values. Check both depth and level zero for commit according to [TON vm.cpp](https://github.com/ton-blockchain/ton/blob/0488cdb7cd63d23a7b06df1d0ff009195c5f335d/crypto/vm/vm.cpp#L504-L563). The donor's simple `tryCommit` checks depth only. Version-specific behavior or a disputed rule gets an isolated regression, explanation and reviewed resolution. Never select the result by majority vote.

## 5. First accepted profile

`cp0-arith-v1` is a closed language of byte-aligned programs. Its purpose is to validate the entire path from an exact code BoC to an AnTT theorem with two reference comparisons. It is also the input language for the first K experiment.

### Input domain

- Accept one standard BoC with magic `b5ee9c72`, flags and size byte `01`, offset width `01`, one cell, one root, no absent cells, zero root index and no trailer. Payload length is `2+n`, descriptors `00` and `2n`, followed by `n` code bytes, `0 ≤ n ≤ 127`. Enforce exact length. There are no refs, CRC, index, partial bits, exotic cells or stored hashes. Validate this subset in AnTT. Record a valid alternative format as unsupported. Reject inconsistent envelopes as invalid inputs.
- Initial stack contains 0–32 integers or nulls, bottom first. Integers are in `[−2^256, 2^256−1]`. NaN can be created by `PUSHNAN`. Do not silently add an oracle prelude. If a separate test needs one, bind and charge its actual bytes. Allow all reachable stack depths, including any exceeding the input bound.
- CP0, current continuation is the full ordinary code slice, empty saved stack and registers. Start with `c0=quit(0)`, `c1=quit(1)`, `c2=excQuit`, `c3=quit(11)`, empty ordinary `c4/c5`, no committed state, no libraries, loaded cells or frames. Use the donor mode-60 fixture for `c7`, which includes this code cell. Prove the arithmetic path is independent of `c7` and leaves it unchanged. No host requests. Depth limit 512.
- Gas limit and maximum both equal `G`, `0 ≤ G ≤ 2^63−1`, credit zero, base and remaining initially `G`. Fuel is a positive, separate bound on abstract transitions. Use 512 by default. Validate the entire code stream for profile membership before running it. Unknown or truncated encodings outside this language yield `unsupported`, even when an earlier instruction might halt. Full TVM decoding errors are a later profile.

### Instruction table

The hex literals are code bytes. Preserve VM instruction IDs even if the Lean decoder shares a constructor. Operands in mathematical examples are written bottom to top.

| ID | Bytes | Gas | Effect on success |
|---|---|---:|---|
| PUSHINT_4 | `7i` | 18 | Push `((i + 5) mod 16) − 5` for every low nibble |
| PUSHINT_8 | `80 xx` | 26 | Push the next signed two's-complement byte |
| PUSHNAN | `83 ff` | 26 | Push integer NaN |
| ADD | `a0` | 18 | `x y → x+y` |
| QADD | `b7 a0` | 26 | ADD with NaN result for NaN operands or overflow |
| SUB | `a1` | 18 | `x y → x−y` |
| NEGATE | `a3` | 18 | `x → −x` |
| MUL | `a8` | 18 | `x y → x×y` |
| MULDIV | `a9 84` | 26 | `x y z → floor(x×y/z)` |
| MULDIVC | `a9 86` | 26 | `x y z → ceil(x×y/z)` |
| DUP | `20` | 18 | Duplicate top value, including null |
| SWAP | `01` | 18 | Exchange the top two values |

For each instruction, charge `10 + width in bits` before the handler, then check operand count before typed pops. Pop rightmost first. Preserve the untouched stack prefix. Underflow gives exception 2 and a wrong type gives 7. A non-quiet invalid integer result, including division by zero, gives 4. QADD retains depth and type errors. Use a wide intermediate for MULDIV and MULDIVC, then range-check the delivered result. Define floor and ceiling for either sign of divisor. Do not use the helper's zero-divisor default as an instruction result.

End of a slice with no refs triggers implicit RET for 5 gas. A VM exception here installs `[0,exception]`, charges 50 gas and transfers to `c2`, whose normal exceptional quit consumes the exception number. A negative remaining budget halts immediately at the applicable gas check, with `[gasConsumed]` and raw code 13. No implicit RET after exceptional quit. Automatic commit on raw −1 or −2 occurs once. Check [Step.lean](https://github.com/Gusarich/tvm-lean/blob/e1f334f71a06eb507a5459f1376c5f35826ffc77/TvmLean/Semantics/Step/Step.lean), [Run.lean](https://github.com/Gusarich/tvm-lean/blob/e1f334f71a06eb507a5459f1376c5f35826ffc77/TvmLean/Semantics/Step/Run.lean) and [TON arithmetic](https://github.com/ton-blockchain/ton/blob/0488cdb7cd63d23a7b06df1d0ff009195c5f335d/crypto/vm/arithops.cpp) against the reference runs.

### Concrete acceptance request

Write the following as `tvm-model/fixtures/cp0-arith-v1/add42.json`. The digest of the 18 BoC bytes is `79c74cbd8c729f3373919a9a6e5bef933094ea294faa4334b7bdcbdf2fcffebf`. The ordinary level-zero cell representation hash is `d3379b30fa3236038455208d0b8034bc6e3469d68c36f8d9764e9bf1dd39e8e1`. Check the bytes themselves in the proof. Hashes identify the artifacts for the driver.

```json
{
  "schema": "tvm.request.v1",
  "case": "add42",
  "profile": "cp0-arith-v1",
  "globalVersion": 19,
  "codeBocHex": "b5ee9c7201010101000700000a80148016a0",
  "stack": [],
  "gasLimit": "1000000",
  "fuel": 512,
  "environment": "oracle60-v1"
}
```

### Golden vectors

These are expected outcomes derived from the rules. Confirm them against both pinned runners before accepting the port. Use the BoC envelope above, with hex payload exactly as shown. `M = 2^256−1`, `L = −2^256` and `H = 2^255`. A dash in the budget column means 1000000. The expected stack is bottom first. Generate the same request schema for each vector, using the fixed version, environment and default fuel. Expand all mathematical names to decimal strings before serialization. For this profile only, success commits empty cells and all failures leave the committed flag false.

| ID | Payload | Initial stack | G | Exit visible to Fift | Gas consumed | Final stack |
|---|---|---|---:|---:|---:|---|
| V01 | `80148016a0` | [] | — | 0 | 75 | [42] |
| V02 | `7773a1` | [] | — | 0 | 59 | [4] |
| V03 | `7a7b` | [] | — | 0 | 41 | [10,−5] |
| V04 | `a0` | [17,25] | 23 | 0 | 23 | [42] |
| V05 | `a0` | [17,25] | 22 | −14 | 23 | [23] |
| V06 | `a0` | [null] | — | 2 | 68 | [0] |
| V07 | `a0` | [1,null] | — | 7 | 68 | [0] |
| V08 | `a0` | [M,1] | — | 4 | 68 | [0] |
| V09 | `b7a0` | [M,1] | — | 0 | 31 | [NaN] |
| V10 | `83ffa0` | [1] | — | 4 | 94 | [0] |
| V11 | `a3` | [L] | — | 4 | 68 | [0] |
| V12 | `a8` | [−7,6] | — | 0 | 23 | [−42] |
| V13 | `a984` | [H,2,2] | — | 0 | 31 | [H] |
| V14 | `a984` | [3,1,−2] | — | 0 | 31 | [−2] |
| V15 | `a986` | [−3,1,2] | — | 0 | 31 | [−1] |
| V16 | `a984` | [2,3,0] | — | 4 | 76 | [0] |
| V17 | `2001` | [9,4] | — | 0 | 41 | [9,4,4] |
| V18 | `01a1` | [7,3] | — | 0 | 41 | [−4] |
| V19 | `a0` | [] | 67 | −14 | 68 | [68] |
| V20 | empty | [−1,0] | 5 | 0 | 5 | [−1,0] |
| V21 | `7574a984` | [254] | 67 | 0 | 67 | [317] |
| V22 | `a37372a986a3` | [−1] | — | 0 | 103 | [−2] |
| V23 | `b7a0` | [1,null] | — | 7 | 76 | [0] |
| V24 | `a0` | [1,2] | 17 | −14 | 18 | [18] |

## 6. Interchange and evidence

Implement closed JSON Schemas (draft 2020-12) before implementing the CLI. Keep wire formats outside the trusted semantics. Reject unknown or duplicate keys, invalid UTF-8, dangling references and noncanonical numbers. Use decimal strings for signed VM integers and gas. Use integers for indices, version, bounded fuel and small exit codes. Use lowercase even-length hex for bytes. Canonical decimal permits `0` or an optional minus followed by a nonzero digit and remaining digits. Preserve stack variants as `{"int":"-1"}`, `{"null":true}` and output-only `{"nan":true}` in v1.

- **Request.** Require exactly the fields of the sample. Case IDs match `[a-z][a-z0-9-]{0,63}`. Fuel is 1 through 1,000,000. The file names the immutable profile and environment. The bundle records their resolved digests and all fixed parameters. An extension gets a new profile and an explicit schema for cells, slices, tuples and host values.
- **Trace.** An ordered array of consecutive events records `index`, `kind`, `before`, `after`, `gasBefore`, `gasAfter` and typed details. Represent states directly or as checked indices in a deduplicated state table. For each instruction record code cell and bit/ref cursors, exact consumed bits, decoded ID, operands and charge. Record exceptional transfer, implicit return, halt and commit explicitly, or expand fused steps canonically. Never infer them solely from the last stack. Store all material needed to reconstruct the complete before/after states.
- **Observation.** A completed `tvm.observation.v1` contains `kind=halt`, `vmRaw`, `exitCode`, `gasConsumed`, `gasRemaining`, `stack`, `committed`, `liveC4`, `liveC5` and `committedState`. Use exact cell representations with ordered references. A missing commit has `committedState=null`. The donor's `CanonResult.exitRaw` is already complemented in the oracle harness. Convert raw VM code `r` once by `−1−r`. Raw −1, −2 and 13 are visible as 0, 1 and −14. Reverse donor `stackTop` exactly once. Gas consumption is base minus remaining, which can exceed the limit. Keep any capped transaction gas in another field.
- **Partial result.** A cutoff, unsupported construct or failure refers to the last checked prefix, an error code, stage, cursor and message. Omit terminal observations. Any missing reference-only field must be tagged `unobserved` in that reference record. A missing value cannot be substituted with zero, an empty cell or a proof of commit.
- **Bundle.** Under `.rattle-tvm/runs/<id>/` store `request.json`, `profile.json`, `lock.json`, `trace.json`, `observation.json` or `stop.json`, raw runner captures, `proof.json`, `report.json` and `index.json`. Hash raw bytes using SHA-256. List relative paths in sorted order, byte sizes and hashes in the index, excluding the index itself. Publish its digest separately. Use an isolated directory and atomic final rename. Keep volatile timing, absolute paths and run ID outside all semantic comparison keys.
- **Report.** `tvm.report.v1` includes input and lock identities, profile digest, claim scope, assumptions, terminal kind, trace verification, per-runner version, fields compared, counts, first difference, proof roots and replay arguments. Separate `proof=not-run|checked|rejected|inconclusive`, `comparison=not-run|matched|mismatch|incomplete` and `coreRecheck=not-run|checked|rejected|inconclusive`. Compare supported fields in order of exit, stack height and values, gas, commit and cells. Record the earliest comparable divergent event when both sides expose it, otherwise a final-field difference only.

**Candidate execution in the source checkout.** [Run and replay](../tvm-model/README.md#run-an-arithmetic-program) use a separate `tvm.run-index.v1` for the request, profile, [environment](../tvm-model/profiles/oracle60-v1.json), lock, trace, observation or stop, and `tvm.run-report.v1`. No runner captures or proofs are produced. Replay checks the external pin and regenerates these records with the same local driver. This establishes reproducibility only.

[Proof bundles](../tvm-model/README.md#prove-and-verify-one-run) use [tvm.index.v1](../tvm-model/schemas/index.schema.json). They add a [proof record](../tvm-model/schemas/proof.schema.json), a [full report](../tvm-model/schemas/report.schema.json) and [raw captures](../tvm-model/schemas/references.schema.json) when available. A known corpus input includes its pinned reference pair unless both runners are invoked afresh. A different input without external runners reports `comparison=not-run`. A checked prefix can verify the trace through a cutoff. Its terminal proof remains inconclusive.

The [trace](../tvm-model/schemas/trace.schema.json) numbers events from zero and fuel steps from one. The bit cursor, stack, phase, pending or final exit and remaining gas vary. Cell and reference indices stay zero. The request and environment fix the other inputs. A failed handler retains its input stack in the auxiliary fault event before transfer installs the exception stack. The instruction and transfer share a step. An ordinary implicit return and the following quit each cost one step. Gas exhaustion halts within the charging step, and automatic commit belongs to the successful quit. A cutoff occurs only between steps. With at most 127 one-byte instructions this representation needs at most 129 steps and 130 events.

The driver must translate only validated data into literal terms under a fixed template. A trace producer can be a small TypeScript interpreter, Lean or another fast evaluator. It contributes candidates only. AnTT must derive the result from the actual byte sequence, initial conditions and execution rules. The separately maintained consumer must require the exact expected theorem type, including profile, fuel policy, input bytes, stack, gas and observation. Pin and independently compare the literal inputs to the original files. The adapter, file reading and statement-to-file binding remain disclosed assumptions unless separately proved.

## 7. Required AnTT statements

Check and index each public proof by a stable obligation ID. The independent consumer must fail when an input, actual conclusion, required premise or proof body is removed or weakened. Use a changed expected result with unchanged inputs as a negative control. Exhaustive finite tests help validate the harness. They do not discharge the quantified statements below.

| ID | Quantified obligation for every admitted input |
|---|---|
| [P01](../tvm-model/CLAIM.md#single-root-boc) | The accepted BoC yields exactly the specified code bytes, length and root. Encoding then decoding a supported cell preserves it. A changed payload cannot reuse the original byte-indexed evidence |
| [P02](../tvm-model/CLAIM.md#instruction-decoding) | Each admitted CP0 instruction decodes uniquely, consumes precisely its width, preserves the suffix and cannot be confused with another encoding. Cover every legal immediate, including all 16 tiny and 256 int8 encodings |
| [P03](../tvm-model/CLAIM.md#stack-and-fault-rules) | Establish signed range, NaN and ordered stack laws, preservation of untouched prefixes and fault priority. Show finite addition agrees with mathematical addition in range, ordinary overflow raises 4, quiet overflow returns NaN |
| [P04](../tvm-model/CLAIM.md#local-instruction-rules) | Prove local semantics for all twelve IDs, including sign changes, zero divisor, wide intermediates and directed rounding. State quotient bounds for either sign of nonzero divisor and show the final fit check occurs after division |
| [P05](../tvm-model/CLAIM.md#reachable-steps) | For the fixed environment, executable `step` is sound and complete for declarative `Step` on all reachable profile states. Establish preservation and uniqueness, including exceptional successors |
| [P06](../tvm-model/CLAIM.md#gas-and-exits) | The gas ledger reconciles every transition. Prove exact success and one-short boundaries, exceptional transfer, exhaustion and the visible exit conversion. Establish independence of the unused host state |
| [P07](../tvm-model/CLAIM.md#connected-runs) | Trace validation implies a connected run from the given input to the declared outcome. Prefixes agree. Every well-formed arithmetic program terminates with sufficient analysis fuel. Exhibit an explicit bound consistent with the chosen granularity, including the empty program. Extra fuel preserves the result |
| [P08](../tvm-model/CLAIM.md#commit-and-observation) | Under the initial conditions, successful return commits the two empty ordinary cells once. Unhandled faults in this profile have no committed snapshot. Establish trace-to-observation correspondence |
| [P09](../tvm-model/CLAIM.md#byte-indexed-results) | Instantiate the byte-indexed theorem on V01–V24. Publish the end-to-end conclusion for V01 and V21. Reject V01 claimed as 43, V21 claimed as 318 and a substituted envelope producing the same answer |

The [P01 consumer](../tvm-model/consumer/src/P01.antt) checks the single-root format for every bounded byte list, including the empty list. For a concrete request, [check](../tvm-model/README.md#check-the-code-cell) binds the serialized input, payload and byte count to literal terms and requires both kernels. [Witness replay](../tvm-model/schemas/p01-witness.schema.json) compares those data with the original request and reviewed sources offline. It cannot issue a proof verdict.

The [P02 consumer](../tvm-model/consumer/src/P02.antt) fixes the encodings and widths independently of the producer. It checks unique decoding of complete streams, exact suffixes, immediate values and rejection of an unsupported tail before execution. The [listing witness](../tvm-model/schemas/p02-witness.schema.json) binds the bit offsets and operand bytes to P01.

For [P03–P05](../tvm-model/README.md#check-reachable-steps) the executable step is `tvm.Program.advance`. Reachability starts at the decoded payload, initial stack, zero bit cursor and zero paid gas. It follows continuing destinations of the executable function. For each such state the [consumer](../tvm-model/consumer/src/P05.antt) requires the unique allowed event and destination, including the amount debited, remaining code and stack or the reason for stopping. The fixed continuation determines the exceptional stack.

The [step witness](../tvm-model/schemas/p03-p05-witness.schema.json) counts an instruction and its exception transfer together. Implicit return and the following quit are separate steps. When fuel runs out before a quit, a [checked prefix](../tvm-model/consumer/src/Moves.antt) ends on the pending continuation. The [run consumer](../tvm-model/consumer/src/P07.antt) connects those moves to the executable run. [P09](../tvm-model/consumer/src/P09.antt) binds the count of actual commits and the whole observation to the original bytes.

The [termination proof](../tvm-model/antt/src/Run.antt) assigns the remaining byte count plus two to code, one to a pending quit and zero to a halt. Each step strictly decreases that measure. Thus 129 steps suffice, including two for an empty program with enough gas. The fuel default remains 512. The 130th trace event can be the automatic commit within the last step. Longer programs in future profiles need a separate termination argument or clearly bounded claims.

## 8. Reference execution and developer interface

### Reference setup

Use Linux x86-64, a locked Lean toolchain and a TON Fift build from section 2. Use the donor's [CI](https://github.com/Gusarich/tvm-lean/blob/e1f334f71a06eb507a5459f1376c5f35826ffc77/.github/workflows/ci.yml) for dependencies and commands, replacing its floating TON head with the pinned SHA. Verify `TON_FIFT_BIN` and `TON_FIFT_LIB`. The donor [Lake file](https://github.com/Gusarich/tvm-lean/blob/e1f334f71a06eb507a5459f1376c5f35826ffc77/lakefile.lean) uses local library paths on macOS and a native extension stub on Linux. Record the platform and actual linked capabilities. A stub is never a successful host reference.

Existing diagnostics from the donor root, after installation of the pinned tools, are

```bash
lake build TvmLeanModel TvmLeanSemantics
lake build tvm-lean-tests
lake exe tvm-lean-tests -- --filter ADD --unit-only
lake exe tvm-lean-tests -- --filter ADD --oracle-only
"$TON_FIFT_BIN" -I"$TON_FIFT_LIB" -s oracle/fif/ton_oracle_runvm.fif b5ee9c7201010101000700000a80148016a0 GAS 1000000
```

Implement the Lean adapter against the pinned source. Reuse the donor's [initial environment](https://github.com/Gusarich/tvm-lean/blob/e1f334f71a06eb507a5459f1376c5f35826ffc77/TvmLean/Validation/Oracle/Runner.lean#L1352-L1470), set both gas limits from the request and count transitions explicitly. Compare the same BoC, without reassembling it. Exercise the original donor tests separately. Launch the [Fift script](https://github.com/Gusarich/tvm-lean/blob/e1f334f71a06eb507a5459f1376c5f35826ffc77/oracle/fif/ton_oracle_runvm.fif) directly on the same bytes and tokens. Preserve original stdout, stderr and process exit. Never interpret a process failure as a VM exit.

In the Fift adapter pass integer tokens in decimal and null as `N`, in bottom-to-top order. Parse exactly one `EXIT`, `GAS`, `C4`, `C5`, `DEPTH` and exactly the corresponding indexed top-first stack items using the [printing rules](https://github.com/Gusarich/tvm-lean/blob/e1f334f71a06eb507a5459f1376c5f35826ffc77/oracle/fif/ton_oracle_runvm_lib.fif). The donor printer maps both null representations to the empty-cell hash. This projection loses the distinction between absent and empty output. Compare the projected hashes and keep the distinction unobserved on the Fift side. Never treat a hash as the serialized cell. Reject malformed or duplicate output. Use V03, V07 and V09 as stack-order and tag controls.

For the first profile require the visible exit, exact consumed gas, stack and mode-60 output-cell observations from both references. Do not infer the internal commit flag from Fift output. Require live and committed state from the Lean adapter when available by construction. Check AnTT-only fields independently. A missing required observation is incomplete. An accepted difference needs a narrower revised profile or corrected code and fresh checks.

### AnTT checks

At the Rattle root, use the same pinned checker and mounts for every model and consumer. Run the following in a staged project with its `antt-project.json` and `src`. For the consumer, repeat the check with its model mount and every expected root. Set `ROOT` to a fully qualified name reported by the checker.

```bash
"$ANTT_BIN" check --no-cache src
export ANTT_CACHE_DIR="$(mktemp -d)"
"$ANTT_BIN" check src
"$ANTT_CORE_BIN" --kernel both --allow-native-ext nat --show "$ROOT" "$ANTT_CACHE_DIR"
```

The latter two commands form an additional [core recheck](../antt/docs/core-checker.md) on Linux with matching full object files. Prefer the matching distribution. If a separate checker build is authorized, its scoped command in `antt/` is `cargo build --release --locked -p antt -p antt-core`. No Rattle compiler bootstrap is required. The normal prebuilt checker may lack `antt-core`. Report unavailable core checks explicitly and run them on the acceptance worker. Require status zero, all expected roots present and unchanged inputs. A second kernel check is not independent validation of the meaning of the definitions.

No holes, project axioms, unreviewed host callbacks, trusted equivalence postulates or interface-only checks are admissible. Review the transitive assumptions of the actual statement. Record native arithmetic, the AnTT kernels, libraries and the binder that constructs the closed inputs in `CLAIM.md`. Do not equate Lean agreement with a proof of correspondence to Lean or TON C++.

### Driver commands

Run these from the Rattle root. `tvm` below is a shell array for this example. The shipped entry point is `node tools/tvm/cli.ts`. Keep output machine-readable with one JSON document on stdout and diagnostics on stderr.

```bash
tvm=(node tools/tvm/cli.ts)
casefile=tvm-model/fixtures/cp0-arith-v1/add42.json
"${tvm[@]}" inventory --check --json
"${tvm[@]}" run --request "$casefile" --json
"${tvm[@]}" compare --request "$casefile" --references lean,fift --json
"${tvm[@]}" prove --request "$casefile" --json
"${tvm[@]}" verify --bundle "$bundle" --index-sha256 "$digest" --json
"${tvm[@]}" replay --bundle "$bundle" --index-sha256 "$digest" --json
"${tvm[@]}" accept --profile cp0-arith-v1 --json
"${tvm[@]}" verify-receipt --receipt "$receipt" --receipt-sha256 "$receipt_sha" --json
```

- `run` produces a candidate observation and trace. Claim `checked` only when the consumer has checked that exact evidence. `compare` runs both references. `prove` checks the byte-indexed instance and its required roots. Every run returns the bundle path and index digest for later commands.
- `verify` reconstructs the obligations from the request and locally reviewed definitions, checks membership and exact identity, and runs the consumer afresh. Do not evaluate code supplied by a saved bundle. `replay` validates the externally supplied digest and reproduces the recorded comparison from the saved data without network, Lean or Fift. Replay cannot create new proof evidence.
- `accept` is the only command that can issue the receipt defined in section 10. It rebuilds the ledger, runs all checks in section 9, and reports any missing stage. A false statement or mismatched replay cannot leave an older receipt in the output directory. With `--check-only`, run the same suite on a clean branch without publishing a receipt. A request for `cp0-getter-v1` remains unsupported until T5.
- `verify-receipt` validates the external receipt pin, recorded merged revision, full closure and negative-control evidence, then rechecks the theorem roots using the separate consumer and both kernels. It requires no K installation. The same read-only interface is used during K admission.

| Process status | Meaning |
|---:|---|
| 0 | All obligations requested by this command completed successfully, including expected exceptional VM outcomes |
| 2 | Invalid request or unsupported profile, with distinct reason codes |
| 3 | Required proof missing or rejected, changed theorem type or invalid assumptions |
| 4 | Comparable executions or declared expectations disagree |
| 5 | Inconclusive, including cutoff, timeout, stale evidence, tool errors or incomplete reference outputs |

Validate evidence before comparing. If multiple stages fail, report each and choose the first failure in the declared pipeline order. A runner timeout cannot be reported as a semantic disagreement.

For a completed candidate, `prove` checks the proof before capturing fresh references. If preparation or validation of a fresh capture fails, publish the proof bundle with the actual kernel verdicts, `referenceFailure=FRESH_CAPTURE_FAILED`, `comparison=incomplete`, `runners=null` and no first difference. A proof rejection retains status 3. A checked proof with an incomplete comparison returns 5. Preserve the locked pair for a known request as archival evidence only. Both `replay` and `verify` must keep the failed comparison incomplete.

## 9. Delivery and tests

| Change | Deliver | Exit condition |
|---|---|---|
| T0 | Lock, notices, provenance, schemas, inventory, two reference adapters | Reproduce ledger and V01 from exact bytes independently of AnTT. Record discrepancies before porting |
| T1 | Integers, value tags, stack, typed exceptions, gas and basic proofs | Boundary cases for `L−1,L,L+1,−1,0,1,M−1,M,M+1` at the value layer. Reject out-of-range external inputs. Check ADD and QADD precedence |
| T2 | BoC subset, CP0 decoder, all 12 operations, implicit return, halt and commit | P01–P08 and complete coverage of the admitted variants |
| T3 | Trace producer, separate consumer, CLI, saved bundles and CI | P09, two reference runs, negative controls and offline replay pass on a clean revision. Issue the receipt defined in section 10 |
| T4 | Ordinary cell DAGs, non-byte-aligned slices, refs, builders, continuations, control registers, extended exceptions, dictionary operations and typed tuple data | Add tests for 0/1/7/8/9/1023 bits, 0–4 refs, top-up, aliasing, order, implicit JMPREF, saved state and cell gas. Reject unsupported special cells explicitly |
| T5 | `cp0-getter-v1` | Run the compiled EVAA getter in section 11 from real code, data, method ID, arguments and environment. Bind every reached variant and helper to its own evidence |
| T6 | `cp0-message-v1` | Run Desk/Totals compute phases from exact inputs, including exceptional and bounced inputs, explicit commits and ordered raw actions. Match the independent transaction observations in section 11 |
| T7 | Remaining families and version deltas | Publish a complete per-ID matrix, reviewed host contracts, full-profile conformance report and an explicit residual limitations list. No implicit promotion from T3 |

### Core regression corpus

Beyond V01–V24, require all immediate encodings, representative minimum-depth errors and wrong types, opposite signs and both zero boundaries, exact and one-short budgets, exhausted analysis fuel, and a depth-preserving example with a nontrivial stack prefix. Use a checked-in manifest of at least 256 deterministic generated programs mixing admitted instructions. Freeze the generator version, seed, ordered case IDs and exact bytes. For each admitted program compare the three results on their common fields and check the AnTT witness. Keep the first divergent input and prefix. Test fresh, repeated and offline runs. No silent skips.

The [frozen manifest](../tvm-model/fixtures/cp0-arith-v1/mixed.json) and [runner outputs](../tvm-model/fixtures/cp0-arith-v1/mixed-captures.json) cover 256 mixed programs. The [batch check](../tvm-model/CLAIM.md#concrete-programs) combines them with V01–V24. Both kernels check each listing, executable trace projection, chain of moves and P09 result. The [P05 theorem](../tvm-model/CLAIM.md#reachable-steps) covers every reachable state independently of the corpus. [Published](../tvm-model/consumer/src/Published.antt) states V01 and V21 directly with their complete serialized cells, stacks, budgets and observations. [Offline replay](../tvm-model/README.md#check-the-regression-corpus) compares the candidate against the two saved references without issuing a proof verdict.

Negative controls must independently exercise a wrong result, wrong gas, swapped stack order, a claimed commit on failure, a mutated opcode under an old claim, a changed immediate with unchanged output, a missing event, a disconnected successor, duplicate JSON keys, mismatched profile, cutoff and stale digests. Include a truncated `80`, supported header with excess bytes, a valid out-of-profile instruction, a second root and a missing library. Check a fresh false claim after recomputing hashes. A digest-only rejection does not test the proof consumer.

The [selection test](../tools/tvm/tests/inputs.sh) checks the [CI graph](../tools/ci/src/inputs.rs) against TVM sources, profiles, consumers, checker inputs and lock. The [TVM job](../.github/workflows/checks.yml) uses the frozen references on PRs and caches the independent builds by immutable source digest. A selected push to main runs the complete cold qualification even if the PR tests already passed. Preserve Tolk and WASM regression checks and [release conditions](../CONTRIBUTING.md#releases). No new tag, installer payload or public command is implied by these research changes.

## 10. Formal model acceptance

Generate [`tvm.acceptance.v1`](../tvm-model/schemas/acceptance.schema.json) as an artifact of a clean merged Rattle commit. A receipt is an index of verifiable artifacts. Validate its externally supplied digest and regenerate the checker evidence from the reviewed checkout. A JSON flag alone cannot open the next phase.

Required fields are `schema`, `revision`, `profile`, `fiftSha256`, `profileSha256`, `sourcesLockSha256`, `modelTreeSha256`, `consumerTreeSha256`, `checkerSha256`, `coreCheckerSha256`, `mountsSha256`, `ledgerSha256`, `fixtureIndexSha256`, `proofIndexSha256`, `referenceIndexSha256`, `controlsIndexSha256`, `requiredIds`, `claims`, `counts`, `assumptions`, `limitations`, `metrics` and `status`. Use the same canonical index method for every tree. The fixture and proof indices must bind all generator, producer, adapter and schema sources they depend on. Include the environment and all assumptions in the profile tree. For each tree, recursively list regular files by UTF-8 relative POSIX path, sort by path bytes and hash the concatenation of `path TAB decimal-byte-count TAB lowercase-sha256 LF`. Reject duplicate paths, tab, newline, parent components and undeclared links. Resolve declared library mounts as separate trees. Transport the receipt digest outside the indexed files.

The [arithmetic issuer](../tools/tvm/lib/acceptance.ts) requires a clean checkout and a local `origin/main` containing the recorded revision. It publishes only the receipt, [proof index](../tvm-model/schemas/qualification.schema.json), raw reference records and [control index](../tvm-model/schemas/controls.schema.json). The [closure](../tools/tvm/lib/closure.ts) covers the reviewed producer, model, consumer, adapters, schemas, fixtures, library inputs and executable identities. The profile tree includes `oracle60-v1`, the claim, this specification and the canonical assumptions array as `assumptions.json`. Dependency paths use the repository root as the base. Artifact members use their file names. Mounted library links resolve to the matching module of a declared donor under `antt/third_party`.

The [read-only verifier](../tvm-model/README.md#qualify-the-arithmetic-profile) needs a trusted external receipt digest and the matching AnTT binaries. It checks the input closure and merged ancestry locally, reruns the consumer, both kernels and all negative controls, and reconstructs every reference comparison from the saved raw outputs. No Lean, Fift or K installation is needed. The wall time and maximum resident size describe the original qualification worker and its children. The recorded limits and command templates must match the reviewed driver.

The record is `accepted` only if all of these are true.

- The reviewed baseline has 919 unique entries. All 12 mandatory IDs and all admitted variants pass the declared tests, reference comparisons and their required proof obligations. No missing ID can be hidden by a shared handler.
- P01–P09 are checked by the independent consumer with matching core recheck evidence. Record exact statement names and dependencies. Required proofs have no open obligations.
- All required cases, including V01–V24, the additional corpus and negative controls have expected outcomes. No reference mismatch, timeout, unsupported mandatory case, missing output, unresolved issue or skip remains in this scope.
- A clean replay reproduces the observations. A changed model, checker, contract, version, assumption or fixture invalidates the dependent evidence. Publish command lines, wall time, peak memory, case counts and limits.
- A downstream checkout can rerun `accept` for the recorded dependency closure. A K job requires the two baseline receipts defined below and any wider capabilities used by the job. A later unrelated commit need not invalidate it when the accepted commit is an ancestor and all recorded inputs still match. Any change in that closure requires requalification.

Report `incomplete` or `rejected` otherwise. Use a distinct receipt for every wider profile. Require the previous core qualifications and the new profile’s full ID and variant closure, theorem roots, reference corpus, controls, assumptions and explicit limitations. The accepted label is always qualified by profile. Report **12/919** at the first core milestone if only those 12 are qualified. Keep the other 907 individually visible.

**Handoff to K.** T3 alone does not open the gate. Issue the T5 receipt only after the actual FunC and Tolk getter programs in section 11 execute and their exact byte-indexed outcomes pass consumer and core rechecks. Require a profile-wide step correspondence theorem, the checked executions of both existing rounding calls on both builds, the absent-key principal check, the two aggregate principal observations, independent local comparisons and a negative control that changes the method or data cell. Record real profile coverage in place of a planned opcode count. K implementation may start once both accepted receipts are valid together. K scheduling of messages additionally requires T6. T7 is the separate milestone for claiming full catalogue coverage.

## 11. Contract profiles and full-model completion

For T4–T7, extend the typed domain, validator, reference projection, proofs, corpus and receipt together. Add a profile-specific theorem over reachable states. Compute the required instruction closure from the admitted programs and inputs, including implicit steps, exception paths, referenced code, libraries and host calls. A trace inventory is a lower bound. A path outside that inventory must stop with a precise reason until modeled.

**Getter.** Start with [EVAA reference tests](../tools/tolk/research/evaa/reference/positions.tolk.in) and [fixture storage](../tools/tolk/research/evaa/tests/books.tolk). Preserve the FunC and Tolk BoCs after compilation, code/data identities, version, method selection, canonical input stack and full environment. Include dictionary lookup for an absent asset, supply and borrowing rounding, and both principal totals. Compare outcomes per build. A theorem about an extracted arithmetic fragment remains a fragment claim.

T5 is self-contained. Run the [existing reference build](../tools/tolk/research/evaa/reference/check.sh) using its pinned FunC sources, a locked Tolk compiler and the admitted Acton environment. Capture both implementations before temporary files are removed. Reproduce key 42 in a 256-bit dictionary with principal 254 or −1 stored as a signed 64-bit value. Use the existing time 1750000000 and seed 42. For `getAccountAssetBalance`, require 317 from `(42,1250000000000,1000000000000)` in the positive state and −2 from `(42,1000000000000,1500000000000)` in the negative state. Require the fixture's `get_asset_principal(43)=0` and `get_asset_total_principals(42)=(254,1)` on the corresponding user and master contracts. Compare results through the actual dispatcher, including any implicit initial stack and environment. No K tooling is needed for these cases.

**Internal messages.** Start with the [public pair](../tools/tolk/research/accounting/pair/rattle-tolk.json) and its [serialized accounting contract](tolk.accounting.spec.md#composing-the-pair). Carry original message and body, account state, balance, incoming value, block context, limits, libraries, global version and exact initial registers. Distinguish compute exit, committed storage, raw action list, action-phase result and actual delivery. The AnTT machine covers VM computation. A separate local transaction runner supplies fees, action execution, bounce generation and delivery evidence. Do not reconstruct unavailable state from the expected answer.

### Completion matrix

Implement shared dependencies once. Run the ledger query for each family as a set difference between the pinned ID list and the set with all mandatory variants qualified. T4–T6 may take only the needed rows from each group. T7 closes all remaining rows and the reviewed version delta.

| Catalogue families | Count | Required semantic work and boundary tests |
|---|---:|---|
| arithmetic, stack, tuple | 330 | Extend signed and quiet operations, operand selectors, deep stacks and structural values. Include empty, final valid and first invalid indices, all rounding modes and differing type tags |
| cell, dictionary | 342 | Check acyclic storage, bit/ref cursors, repeated loading, shape and key widths, lookup, modification and ordered traversal. Prove successful store/load and update/lookup laws for admitted encodings |
| continuation, exception, codepage | 118 | Preserve saved stack, arguments, registers, alternate exit, nested frames, exception handlers, implicit transitions and versioned invalid-opcode costs. Check connected traces with a cutoff separately from halts |
| config, globals, basic_gas, prng | 54 | Bind environment fields and state updates to a versioned fixture. Check missing fields, limit changes, deterministic seed transitions and exact gas reconciliation |
| address, message | 13 | Parse and serialize admitted address forms and ordered actions. Include invalid lengths, output-cell bounds, different send modes and commit behavior. Keep fees and delivery in the transaction runner |
| crypto | 50 | Bind typed host calls to their exact input order, response, metering and standard interoperability fixtures. Prove the VM wrapper under named host assumptions. Keep provider correctness external |
| debug, misc | 12 | Bind enabled flags, trace-only information, disabled behavior and residual operations to the chosen engine. Require explicit metering and outcomes even where no visible application state changes |

Add an assertion that all seven groups are disjoint and their counts sum to 919. Keep group membership derived from the catalogue. For each profile record families only as a summary of verified rows.

A wider profile must declare a closed input schema, root and cell-table validation, the concrete environment and supported version, maximum data depth, resource limits, instruction and host predicates, the observation projection and a typed stop reason on every other path. Identify cells by indices into an acyclic table of exact bits plus ordered child indices. Recompute descriptor bytes, depths and representation hashes with a standard library for interchange. Use structural equality inside the proof, with a stated model for identity-dependent gas. For each host request consume exactly one matching response from a typed transcript. Reject a missing, reordered or unused response. Replay the transcript only under the recorded assumptions.

When a whole trace exceeds a kernel resource limit, split it at full VM states. Check every chunk from its given initial state, prove endpoint equality including hidden fields, and compose with a proved transitivity lemma for finite runs. The final theorem must still quantify over the original request and bind the actual final observation. A digest of an intermediate state cannot discharge the equality premise.

**Full model.** Extend the ledger family by family until every ID in the frozen catalogue and every reviewed additional instruction in the target version has a precise implementation, version rule, admissible variants, comparative evidence and a per-family preservation theorem. Model external operations with typed contracts and independently checked response fixtures. Disclose all trusted implementations. Include libraries, exotic-cell rules, continuations, nested execution, gas changes, environment, dictionaries and explicit commits. Publish remaining omissions as partial coverage. Distinguish catalogue coverage, version coverage, host-conditional correctness and conformance to a particular engine. No finite suite establishes universal equivalence to TON.

Keep the [Tolk report](../tools/tolk/schemas/report.schema.json) unchanged. In particular `tolkEquivalence=not-proved` remains valid even when a TVM instance has a checked derivation. A link from contract source or Rattle application model to all bytecode executions needs a separate refinement theorem. Do not change WASM `proof: unchecked` or claim the existing Linux backend proof covers TVM.
