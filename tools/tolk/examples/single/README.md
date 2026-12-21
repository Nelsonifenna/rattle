# Counter

Run these commands from this directory with the matching Rattle release, Node.js 24, Acton 1.2.1 and Bazel 9.3.1 on PATH

```sh
rattle-tolk check --json
rattle-tolk replay .rattle-tolk/runs/latest/bundle.json --case single --json
```

Counter adds 7 once and rejects the repeated request with exit 402

The proof covers the Rattle model and a match covers the recorded messages

Replay reads the saved run and the local model without running Acton again

If a field differs, compare `error.expected` and `error.actual` at `error.path` before editing the contract
