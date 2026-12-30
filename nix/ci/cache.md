# Signed substitution with Attic

The locked graph works with a local Nix store. Remote substitution and publication are optional and independently configured. This repository does not provision an Attic service, rotate credentials or modify branch protection.

## Read access

Set both repository variables below for a public signed cache. Leave the endpoint unset to use only the standard Nix configuration.

| Variable | Value |
|---|---|
| `RATTLE_ATTIC_SUBSTITUTER` | HTTPS URL of the read-only binary cache |
| `RATTLE_ATTIC_PUBLIC_KEY` | Nix store signing public key obtained through a trusted channel |

The realization job runs [nix-cache.sh](../../.github/scripts/nix-cache.sh) in read mode only for incremental work. It appends the substituter and trusted public key and requires signatures. PR jobs receive no write credential. A cold or unavailable cache leaves the original computation available. A valid Nix realization, the expected path and verified result metadata are still required. A shared binary cache provides no single-flight guarantee for concurrent misses.

## Publication

Restrict writes at the service to one cache and one publisher identity. Restrict the `trusted-ci-cache` GitHub environment to protected main. Store an Attic token scoped to push to that cache as its `ATTIC_TOKEN` secret. Configure `RATTLE_ATTIC_SERVER` as a local client alias, `RATTLE_ATTIC_ENDPOINT` as the HTTPS server URL and `RATTLE_ATTIC_CACHE` as the destination cache name. Enable `RATTLE_ATTIC_PUBLISH=enabled` only after verifying these restrictions. Clearing the publish flag stops writes independently of reads.

Only pushes to protected main export transfer bundles. Each worker creates a temporary signing key, exports its realized outputs and declared available intermediates, and binds its public key into the receipt. The gate checks the receipts. A separate job attests the snapshot. The publisher verifies the attestation, imports each signed transfer and compares NAR hashes and sizes with the attested records. It uses the locked `attic-client` to publish the resulting sorted list of paths and their closures. Only this last step receives the token. The short-lived transfer key does not become an Attic trust root.

The `graph` job runs `python3 -B nix/ci/tests/test_signed_transfer.py -v` on Linux with Nix and jq. It uses isolated temporary stores, disposable keys and a file cache. The same command works locally. Set `RATTLE_NIX_LAB` to choose a writable parent directory.

Before enabling `RATTLE_ATTIC_PUBLISH`, verify publication to a staging cache from an authorized producer. On a second physical runner with an empty store and builds disabled, substitute the signed outputs and compare every path, NAR hash and size with the producer's report. Confirm the service rejects an unauthorized write and an untrusted key cannot satisfy substitution. Keep publication disabled until these operational checks pass.
