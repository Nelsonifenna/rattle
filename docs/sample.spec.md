# A two-player trust game for Telegram

Build a [Telegram Mini App](https://core.telegram.org/bots/webapps) inspired by [The Evolution of Trust](https://ncase.me/trust/)

Two players choose whether to cooperate or cheat without knowing the other player's move

If both start with 10 coins and cooperate for all 10 rounds, they finish with 30 coins each

## Game rules

Deploy a smart contract on the requested network to manage balances, claims, sessions, moves and results

Only the contract can decide game outcomes and no off-chain database can override its state

### Coins

Each Telegram account starts with 10 game coins

Coins have no monetary value and players cannot buy, transfer or withdraw them

A player with a zero balance and no active session can claim 10 coins at most once per UTC day

The initial allocation counts as a claim for that day

### Sessions

One player opens a session and a second player joins from a different Telegram account

- Allow only one open or active session per player
- Start a round only if both players have at least one coin
- End the session after 10 settled rounds or when either balance reaches zero
- Keep a public history of completed rounds

### Choices and payoffs

Each player independently chooses Cooperate (`C`) or Cheat (`D`)

Use a salted commitment bound to the session, round and player

A player cannot change a committed choice

Keep both choices hidden until both players have committed, then let each player reveal

Use another protocol only if it provides the same guarantees

Once both players reveal their choices, apply both changes together, exactly once

Each cell lists the change for player A first and player B second

| Player A | B cooperates (`C`) | B cheats (`D`) |
|---|---|---|
| Cooperate (`C`) | +2, +2 | -1, +3 |
| Cheat (`D`) | +3, -1 | 0, 0 |

Settled rounds are final and incomplete rounds leave both balances unchanged

### Deadlines

Allow 24 hours for each phase, measured from its start in chain time

| Phase | Waiting for | On expiry |
|---|---|---|
| Waiting | A second player to join | Cancel the open session |
| Commitment | Both players to commit | End the session without settling the round |
| Reveal | Both players to reveal | End the session without settling the round |

Either participant can close an expired session

Neither player can end an active round alone before its deadline

## Player identity

Verify the [Ed25519 signature on Telegram init data](https://core.telegram.org/bots/webapps#validating-data-for-third-party-use) with the configured bot ID and the Telegram public key for the selected environment

Set a maximum age for `auth_date`

Reject malformed, altered or expired data and data issued for another bot

Use the verified Telegram user ID as the account identifier

The contract can store a stable opaque value derived from that ID

Keep bot credentials, raw init data and private profile data off-chain

Treat Telegram as an account check for KYC and Sybil resistance

One person can control several accounts

## Gasless transactions

A funded relayer sponsors every state change and pays network and storage costs

Players need no wallet, native token or deposit and pay no transaction fees

- Bind each authenticated request to the action, account, deployment, nonce and expiry
- Reject unauthorized requests and replays on-chain
- Rate-limit sponsorship per account and across all accounts
- Limit request size and the amount of state each action can add
- Enforce a configurable fee budget
- If sponsorship is unavailable, report the failure and leave game state unchanged

Document how the game verifies identity and what it assumes about the identity provider and the sponsor

## Mini App

Use [Lit](https://lit.dev/docs/getting-started/) with minimal vanilla JavaScript and [Bun](https://bun.sh/docs) for dependencies, development, tests and builds

Ship a responsive [progressive web app](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps) over HTTPS with a manifest, icons and an offline app shell

Adapt to the [Telegram theme](https://core.telegram.org/bots/webapps#themeparams), safe areas and viewport changes

- Require a connection for live actions
- Show the rules, payoff matrix, balance and claim availability
- List open sessions and let a player create or join one
- Show the round status, both revealed choices, balance changes and match history
- Distinguish pending, confirmed, failed and expired operations
- Restore game state and the data needed to reveal a pending choice after reload
- Show a result as final only after the contract confirms it

## What to prove

Provide machine-checkable proofs of the game transitions

| Property | Required guarantee |
|---|---|
| Coin creation | Only the initial grant, eligible claims and round payoffs can create coins, in the amounts specified above |
| Claims | Only eligible accounts can claim and the initial grant counts toward the daily limit |
| Balances | Neither balance can fall below zero |
| Isolation | A move affects only its own session and round |
| Phases | Every transition follows the session and round rules |
| Authorization | Only the intended account can authorize an action and each request takes effect at most once |
| Settlement | A round settles at most once and applies the exact payoff for both choices |

Compile the verified deterministic game logic to WebAssembly (WASM) and run it in the Mini App for payoff previews and validation

Show that the shipped WASM module and deployed contract implement the verified transitions, even if the contract targets a different virtual machine

State the assumptions and identify any missing proof, unverified behavior or gap in the correspondence between implementations

Tests alone do not prove the game correct

## Acceptance

Run a deterministic local test harness with independent fixtures

- Check all four payoffs, repeated rounds and sessions that end after 10 rounds or at zero balance
- Count the initial grant, reject a second claim that day and check eligibility across midnight UTC
- Exercise duplicate and concurrent actions, unauthorized requests, invalid signatures and replays
- Let each phase expire and show how a participant closes the interrupted session
- Check that rejected actions leave game state unchanged and players never pay chain fees

Play a session on a local chain or testnet with two distinct authenticated Telegram accounts, the deployed contract and the shipped WASM module

## What to deliver

- Source, pinned dependencies and reproducible commands to build, test and check the proofs
- Instructions to deploy the contract, configure the sponsor, serve the app over HTTPS and connect it to a Telegram bot
- Verification results, artifact hashes and known limits

Claim only the deployments and proofs the evidence supports
