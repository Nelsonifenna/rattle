# Which callers can still use this library?

Both versions of `f` pass their own proofs. One caller passes 75. Changing the precondition from `input < 100` to `input < 50` breaks that call

Run the check from the repository root on Linux x86-64 with Node.js 24 and Bazel 9.3.1. Install the [pinned compiler](.rattle-version) once

```sh
bash docs/install --tag 1.0.0-alpha.2
node tools/contract-upgrade/check.mjs
```

The command checks each provider, then checks the original clients and their AnTT proofs against each contract. It prints the results and the path to `results.json`. The first run downloads Bazel dependencies

## Read the result

Each caller in [saromanov’s example](https://github.com/anthropics/rattle/issues/90) needs `result ≥ input`

| Caller | Base, input < 100 | Wider, input < 200 | Narrower, input < 50 |
|---|---|---|---|
| [Every input below 50](sources/under50.rt) | PASS | PASS | PASS |
| [The call with 75](sources/keep75.rt) | PASS | PASS | FAIL at 75 |
| [Every input below 100](sources/under100.rt) | PASS | PASS | FAIL at 50 |

The last caller accepts 50. Its [edited version](sources/weakened-under100.rt) rules out 50 and passes. The original caller still decides the upgrade

```text
FAIL narrower_keep75 sources/keep75.rt:5 provider::f(75) – The original call accepts 75. The new precondition requires 75 < 50.
  goal f-requires, line 5 : ⟦input < 50⟧ where input = 75
```

Two checks cover weaker guarantees

- [Maximum](https://github.com/anthropics/rattle/issues/355). Keep the implementation and remove the promise that the result equals one of the inputs. The remaining bounds allow 4 for `max(2, 3)`. The [caller](max/keep.rt) requires 3. Restoring that promise makes its proof pass again
- [Sum](https://github.com/anthropics/rattle/issues/1746#issuecomment-8024127151). The library promises the exact sum only below 100. The [call with total 10](sum/sum10.rt) passes. For `[100, 0, 0, 0, 0, 0, 0, 0]` the contract permits 101. [The general caller](sum/total_of.rt) requires 100

These values show what each contract permits. The check runs the prover. It does not execute the linked program or check ring buffer storage

## Decide an upgrade

The default run checks the regression suite. It succeeds when the four expected calls fail for the right reasons and all other proofs pass

Use `--candidate` to require every original caller of one library to pass

```sh
node tools/contract-upgrade/check.mjs --candidate wider
node tools/contract-upgrade/check.mjs --candidate narrower
```

The first command exits with 0. The second exits with 1. Use `base`, `maxWeak` or `sumWeak` to check the other cases

| Exit | Result | What the check found |
|---|---|---|
| 0 | PASS | All required callers passed or the regression suite matched every expected result |
| 1 | FAIL | A caller lost a guarantee at a specific call, or the regression suite found an unexpected result |
| 2 | BLOCKED | The check could not read its inputs, run a required build or save its report |
| 3 | INCONCLUSIVE | A goal stayed open without a matching witness, or the proof ran out of budget |

A failed build blocks the decision even when another caller already lost a guarantee. If Bazel reports a failed compile and an open goal together, fix the build and run the check again. An open goal needs a proof diagnostic for that caller. Bazel can report it on the library target, its `.tests` target or both

Use `--out DIR` to keep the report and build logs in a new directory outside the caller project. If the directory exists, the check leaves it untouched and exits with 2. Each result names the caller, proof, old and new clauses and the exact Bazel command to run from this directory. The two provider IDs cover the source, proof and BUILD file of each fixture. The report also records the checkout, local changes, checker files, release compiler and Bazel version

Each result lists the client target, the provider contract it assumes and the checks left out. The provider and core contract digests identify the files Bazel built. Look up the core digest under `core` in `results.json`
