# Antelope contracts on Vaulta and WAX

Proposed WC/1 profile · `antelope-wasm-v1` · [Shared requirements](wasm-contracts.spec.md)

## Artifact and admission

Start with the final Wasm module and ABI from one selected toolchain, such as Vaulta CDT or WAX-CDT

This is a binary profile

Pin the chain ID, genesis, node implementation, activated protocol features, Wasm limits, system contracts and resource rules

Test each network independently

A passing Vaulta run covers only its recorded configuration

Inventory host imports and the `apply` dispatcher

Bind action names, table types and packed field encodings to the reviewed ABI, retaining raw action bytes

A matching ABI alone cannot establish dispatch behavior

Resolve the receiver's deployed code and ABI separately at execution

Record changes to either during the observed range

A latest account read cannot recover an earlier revision

## Execution and evidence

Run a pinned local `nodeos` chain for the selected network with fixture accounts, permissions and resource allocations

Keep read-only calls separate from submitted local transactions

Record transaction actions in order, declared authorizations, effective permissions, original action account, each receiver, inline actions and notifications

Use the native action trace to reconstruct the executing code and parentage

Compare transaction status, return bytes, table changes by code, scope, table and primary key, RAM payer changes and CPU and NET usage

Preserve attempts in failed traces

Only successful atomic transactions can commit application writes

Record the block and its irreversibility separately for a network claim

## Acceptance

| ID | Fixture | Required observation |
|---|---|---|
| AN01 | Two authorized actions in one transaction move 4 credits from Alice at 10 to Bob at 0, then record a receipt | Balances are 6 and 4 · The table contains one receipt under the specified scope and payer |
| AN02 | Repeat from fresh state with a failing assertion in the second action after the first succeeded | The transaction fails, balances stay 10 and 0, and the receipt is absent · Recording the attempted transfer as committed must fail comparison |

## Sources

- [Vaulta build outputs](https://docs.vaulta.com/docs/latest/quick-start/build-and-deploy/) and [WAX contracts](https://docs.wax.io/build/dapp-development/smart-contract-quickstart/)
- [Actions and notifications](https://docs.vaulta.com/docs/latest/smart-contracts/actions/) and [transaction atomicity](https://docs.vaulta.com/docs/latest/advanced-topics/transactions-protocol/)
- [Node software](https://docs.vaulta.com/docs/latest/node-operation/getting-started/software/) and [chain API](https://docs.vaulta.com/apis/spring/latest/chain.api/)
