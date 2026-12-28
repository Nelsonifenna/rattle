# Working with this repository

Rattle is a Rust-like language whose contracts and proofs are written in AnTT, a proof assistant. Neither is Rust, Lean or Agda, so read the matching skill before you write any.

| To write | Read |
|---|---|
| Rattle code, contracts or proofs (`.rt` files, `specs/`, `proofs/`) | [skills/rattle/SKILL.md](skills/rattle/SKILL.md), then the one below |
| AnTT definitions or proofs (`.antt` files) | [skills/antt/SKILL.md](skills/antt/SKILL.md) |

For Tolk contracts and Acton traces, start with the [rattle-tolk skill](skills/rattle-tolk/SKILL.md) and use the compiler pinned by the driver

For Rust contracts on NEAR or Acki Nacki, start with the [rattle-contract skill](skills/rattle-contract/SKILL.md) and check the evidence scope

For WebAssembly, start with the [rattle-wasm skill](skills/rattle-wasm/SKILL.md) to choose the host, build profile and checks

Follow the [project setup](docs/llms.txt) for the release pin and prebuilt tools

Only [build the toolchain from source](rattle/README.md#building-from-source) on request and check for `rattle/build/rattle` first as a full bootstrap takes hours

## Working while CI runs

Check the current PR head and the failing jobs with a single `gh pr checks <number>` snapshot. Keep working on independent changes and tests while CodeQL Rust runs. A longer runtime than a previous scan alone does not establish a failure or a stalled runner. Check the current step, logs and timeout before diagnosing a stall

Report pending checks explicitly with a link to the run. Wait when the user requests monitoring or the next operation requires the result. Respect required checks and approvals. Do not retry, cancel or bypass a scan solely because it is slow

## Preparing a release

Fetch main and run `bazel run //tools/ci -- release --inspect` before dispatching. Check the release owner's pinned main SHA. Reuse an existing full run for that SHA. Never move main during a release freeze. Work on independent checks while the runs finish and report the active suite, elapsed time and run link at handoff

For a publishable candidate select Build with `full_checks` enabled. Keep the successful run ID and verify the installed archives, offline use and rollback before publication. With release approval, select alpha, auto, the expected tag and that `candidate_run` on the same main SHA. A missing bundle, a different revision or a failed verification stops publication. Confirm Latest and repeat the public install after publication
