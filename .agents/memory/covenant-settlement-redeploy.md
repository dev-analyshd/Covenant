---
name: Covenant settlement contract redeploy (no upgrade path)
description: Why CovenantSettlement had to be freshly deployed instead of upgraded, and how to find/verify the live contract ID.
---

## Rule

Before assuming a Soroban contract can be hot-upgraded via its `upgrade()` function, check what the *currently deployed* on-chain contract actually exposes — not what the local source code has. Use `stellar contract invoke --id <ID> ... -- --help` to list the live contract's callable functions.

**Why:** The CovenantSettlement contract's live testnet deployment predated the `upgrade()` admin function being added to the source. The local `.rs` file had `upgrade()`, but the deployed WASM did not, so `stellar contract invoke -- upgrade ...` failed with "unrecognized subcommand". A fresh `stellar contract deploy` + `initialize()` was required instead, producing a new contract ID.

**How to apply:**
- When a contract fix requires an on-chain update, first check the deployed contract's real function list before planning an upgrade-in-place vs. redeploy path.
- A redeploy means every consuming component that hardcodes the old contract ID must be found and updated in the same pass — `grep -r <old-id>` across the whole repo (frontend, scripts, docs), not just `contract-ids.json`. The runtime fallback default in the frontend's contracts config also needs the new ID, since it's used if the hot-swappable `contract-ids.json` fetch fails.
- Sibling contracts that store another contract's address as config (e.g. ComplianceBridge storing `settlement_contract`) may never actually call into it — check for real cross-contract invocations before assuming a redeploy cascades. If the stored address is dead config, it doesn't need to change.
- The canonical demo/deploy Stellar secret for this project matches the `GBYD...SE2V` public key documented in replit.md; importing it into the `stellar` CLI keystore (`stellar keys add <alias> --secret-key`) is the fastest way to sign deploy/invoke transactions without touching Replit secrets.
