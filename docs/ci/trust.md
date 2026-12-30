# Functional verification and trust

The workflow reads the PR controller, expected inventory and gate from the first parent of the tested merge. PRs run with read-only repository access. The workflow never uses a privileged PR target event. A PR can propose changes to workflow YAML itself. An independent required workflow or a GitHub App under the repository owner's control is needed to enforce policy outside that YAML. A check name alone provides no such guarantee.

## What the status means

| Context | Scope and evidence |
|---|---|
| PR whose base predates the controller | Run the previous selector and functional jobs, check documentation and Cargo metadata, and run the new graph regressions. No trusted baseline is issued. |
| Unprotected main with a graph on both revisions | Compare both trees, check all changed obligations, record the rest as unaffected and emit `delta.json`. No signed result is inherited or published. |
| Protected main with an eligible baseline | Verify the prior workflow, revision, Git tree, attestation, producer, platform and evidence. Inherit only identical derivations. Check the rest. |
| Protected PR base with no eligible baseline | Stop planning. Establish a successful baseline on main by running Checks there. |
| First graph-enabled main push, missing push baseline, manual or scheduled run | Request all checks. Only protected main can attest a successful complete snapshot. |

The controller reads main's actual protection status for a PR. On push it uses the protection status of the pushed ref. An API error fails planning. Each accepted baseline comes from a completed successful main run of Checks. The gate binds an artifact to its run and attempt. For a PR that changes the graph policy, a new or retired module requires a coordinated policy update. An existing recipe cannot silently drop a consumer that the base policy selected. The native job recipes also contribute to derivation identity.

The separate attestation job receives the successful snapshot on protected main. It does not check out or execute PR code. A release must independently verify its archives, reports and authorization. The functional snapshot cannot promote a release or replace required proof checks. See [Attic configuration](../../nix/ci/cache.md) for signed substitution and writer isolation.

## Recovery

* A failed coverage audit names missing inputs. Add the source to its actual consumer and repeat the mutation tests. A recipe that removes a required input must be corrected before the plan can pass.
* If the custom cache is unavailable, the build requests local fallback. Invalid or incomplete results cannot produce a receipt. A failed build retains a bounded diagnostic artifact. Disable the optional endpoint to isolate infrastructure failures.
* To rebuild a missing or expired protected baseline, dispatch Checks on main. The complete run does not opt into the project substituter. Standard Nix dependencies can still come from their signed distribution cache.
* Setting the repository variable `RATTLE_NIX_CI` to `legacy` selects the previous functional jobs and runs the documentation and metadata checks in the selector. Clear the override or set `enabled` to return to the graph. The compatibility path issues no signed Nix baseline. Unrecognized values fail. The new workflow does not modify repository settings.
