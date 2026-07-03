---
name: Covenant Horizon SDK gotchas
description: Stellar Horizon SDK field quirks and ephemeral-keypair pitfalls found while fixing the Dashboard on July 3 2026.
---

## Horizon SDK "link-follow" fields look like data but are functions

The `stellar-sdk` JS/TS Horizon response objects expose certain fields (e.g. `ledger` on a transaction record) as **callable link-follow functions**, not plain values — the real scalar is under a different key (`ledger_attr` for the ledger sequence number). Rendering the field directly in the UI without checking its type prints the function's source code instead of a number.

**Why:** Horizon embeds HAL-style navigational links as functions on the SDK's response objects so callers can `await tx.ledger()` to fetch the full ledger record; this coexists with `_attr`-suffixed raw fields for the actual value.

**How to apply:** When mapping any Horizon SDK response object (transactions, operations, accounts) into app-level types, check the SDK docs/types for `_attr` siblings before assuming a field name holds the raw value. If a UI ever shows a chunk of code/function text instead of data, suspect this pattern first.

## Never query Horizon using an ephemeral in-memory keypair

If a codebase generates a throwaway `Keypair.random()` for "demo" purposes but the real demo account is funded separately (e.g. via a server-held secret), make sure app state (dashboard refresh, balance fetch, tx history) resolves the *real* account's public key — not the ephemeral one. Querying Horizon for an unfunded random keypair returns 404 "Not Found" and silently breaks the whole page (empty dashboard, misleading error banner) even though the actual funded account is fine.

**How to apply:** Trace where a "public key used for queries" value comes from end-to-end; if there are two candidate sources (wallet-connected address vs. a demo/local keypair), always prefer the one that's actually funded/registered on-chain, exposed via a dedicated getter (e.g. `getDemoPubKey()`) rather than reading the ephemeral object's `.publicKey()` directly.
