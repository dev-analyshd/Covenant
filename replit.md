# Covenant — ZK Compliance Credentials on Stellar

## What is Covenant?

Covenant is a compliance infrastructure layer for institutional cross-border payments on the Stellar blockchain. It lets banks, payment processors, and regulated fintech companies execute private settlements while simultaneously proving to regulators that every transaction is fully KYC'd, sanctions-screened, and within risk tolerance — **without ever revealing the underlying identity or amount on-chain**.

The core idea: zero-knowledge proofs let you say *"I have been verified"* without saying *"here is who I am"*. Covenant packages that idea into a production-grade system with on-chain verification, regulator audit capability, and FATF Travel Rule support.

---

## The problem it solves

Traditional stablecoin payments on public blockchains have a fundamental conflict:

| Requirement | Public blockchain default | Covenant |
|---|---|---|
| Regulatory compliance | Requires identity on-chain | ZK proof of compliance, identity stays private |
| Sanctions screening | Transaction parties visible to everyone | Proven in-circuit, not revealed |
| Regulator audit | Full history exposed or nothing | Selective disclosure via view key |
| FATF Travel Rule | Manual, off-chain | Automated, cryptographic |
| Settlement privacy | Amounts public | Amount is a private circuit witness |

Covenant resolves this by separating **proving compliance** from **revealing information**. The chain sees a cryptographic proof; regulators with a view key see the details they need; the public sees nothing.

---

## Who uses it

| Role | What they do |
|---|---|
| **Institution / Treasury** | Generates ZK credentials, executes private settlements, manages shielded balances |
| **Compliance Officer** | Issues credentials tied to KYC tier and risk score; monitors FATF Travel Rule thresholds |
| **Regulator** | Uses a view key to audit specific settlements on demand without seeing unrelated history |
| **ASP (Anonymity Service Provider)** | Operates a FATF-compliant privacy pool; enforces Travel Rule for transfers ≥ $1,000 |

---

## How it works — the full flow

### Step 1 — Connect a wallet
Open the app and connect a Stellar wallet (Freighter or Albedo). In demo mode the app uses a testnet account with a server-held signing key; no key ever appears in the browser bundle.

### Step 2 — Issue a ZK compliance credential
Go to **Credentials** and click *Issue New Credential*:

1. Choose your KYC provider (Coinbase, Circle, etc.) and jurisdiction.
2. Set your risk score (0–100). The system computes your compliance tier (1–5).
3. The app generates a **UltraHonk ZK proof** on the API server using real BN254 elliptic curve math. This proof encodes:
   - A **nullifier** — unique identity token, derived from your secret but revealing nothing about it
   - A **compliance tier** — encoded as a public output
   - An **address commitment** — binds your Stellar address without exposing it
   - A **view key hash** — `poseidon2(credential_secret, 1)` stored on-chain; regulators present this value to unlock audit access
4. The proof (256 bytes of elliptic curve data) is submitted to **CovenantRegistry** on Stellar testnet and stored on-chain.

Your credential secret is stored encrypted in your browser's IndexedDB under AES-256-GCM with a PBKDF2-derived key. It never leaves your device.

### Step 3 — Execute a private settlement
Go to **Settlements** and fill in recipient, amount, and asset:

1. The app checks that your ZK credential meets the minimum tier for the settlement size.
2. A **settlement proof** is generated: amount, asset, and recipient are private witnesses; only a `settlement_hash` and your compliance tier appear as public outputs.
3. Two things happen simultaneously:
   - A real Stellar payment (XLM or SAC token) is sent with the settlement hash as memo.
   - `CovenantSettlement::initiate_settlement` is called on-chain with the ZK proof. The contract calls `UltraHonkVerifier` for a full BN254 pairing check, then stores the settlement record privately.
4. The settlement is recorded. The on-chain record contains only: `settlement_hash`, `compliance_tier`, `recipient_commitment = SHA256(encrypted_trail)`, and `view_key_hash`. No amounts, no addresses.

### Step 4 — Regulator audit (on demand)
A regulator opens the **Audit** panel:

1. They enter the **view key** — the `poseidon2(credential_secret, 1)` value given to them by the institution out-of-band.
2. `CovenantSettlement::regulator_audit` checks: `presented_view_key == stored_view_key_hash` (direct equality — the ZK proof already bound `credential_secret`).
3. If it matches, the settlement record is returned and an on-chain `AUDIT` event is emitted — a non-repudiable log of exactly who accessed what and when.

The regulator sees only the settlements they have the view key for. Nothing else is exposed.

### Step 5 — FATF Travel Rule (ASP panel)
For transfers ≥ $1,000, the **ASP Panel** enforces FATF Travel Rule:

1. Sender deposits into the privacy set with a ZK credential.
2. For amounts ≥ $1K the system triggers an IVMS101-formatted VASP-to-VASP message exchange (off-chain, encrypted).
3. Withdrawal requires proof of Travel Rule completion. Transactions below $1K proceed without the TR exchange.

---

## Panel-by-panel guide

### Dashboard
Your command center. Shows:
- Private shielded balance, public balance, active credential count, settlement count
- Recent Stellar transactions with explorer links
- Live Stellar testnet stats (ledger height, base fee)
- On-chain status of all four Covenant contracts

### Credentials (`/credentials`)
- **Issue credential**: 7-step animated proof generation — hashing KYC docs → Merkle proof → witness computation → UltraHonk proof → on-chain registration
- **Credential cards**: show tier (1–5), risk score, expiry, and on-chain registration status
- A credential is required before any shielding or settlement can proceed

### Treasury (`/treasury`)
- **Make Private (Shield)**: converts public XLM into a shielded balance, commits the amount inside a ZK proof
- **Prove Reserves**: generates a proof that private balance ≥ threshold, without revealing the balance
- **Prove Solvency**: one-click MiCA-style proof that total assets exceed liabilities
- **Sub-accounts**: Operating, Payroll, Treasury Reserve — each tracked separately

### Settlements (`/settlements`)
- **New Settlement**: fill in recipient Stellar address, amount, asset; credential tier is validated before proof generation
- **Settlement history**: table of private transactions with proof status (Verified / Pending) and settlement hash

### Audit / Regulator Portal (`/audit`)
- **Selective verification**: regulator enters view key to retrieve a specific settlement record
- **Audit log**: non-repudiable list of all regulator access events, written on-chain
- **Governance**: update the trusted issuer Merkle root (admin action)

### Bridge (`/bridge`)
- Cross-currency private settlement: send USDC, recipient receives EURC, routed via Stellar DEX path payments with slippage protection (default 50 bps max)
- Amount is a private witness; path commitment is proven in-circuit

### ASP (`/asp`)
- Deposit and withdraw from the FATF-compliant privacy pool
- Automatic Travel Rule exchange for amounts ≥ $1K (IVMS101 VASP-to-VASP)
- Audit log of all deposits, withdrawals, and TR exchanges

### ZK Explorer (`/zk-explorer`)
- Circuit documentation: constraint system, public inputs, witness layout
- Proof system details: UltraHonk, BN254, SRS status, verification key
- Contract architecture diagram and address reference

---

## Replit Setup

Install dependencies (first time or after pulling):
```bash
pnpm install
cd artifacts/api-server && pnpm install && pnpm run build && cd ../..
```

Two workflows must be running:
- **Start application** — `PORT=5000 BASE_PATH=/ API_PORT=3000 ./node_modules/.bin/vite --config vite.config.ts --host 0.0.0.0` (frontend, port 5000)
- **API Server** — `PORT=3000 node --enable-source-maps /home/runner/workspace/artifacts/api-server/dist/index.mjs` (API, port 3000; must build first)

Other commands:
- `pnpm run typecheck` — typecheck the frontend
- `cd artifacts/api-server && pnpm run build` — rebuild API server after changes

---

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- Frontend: React 19 + Vite, Tailwind
- API: Express 5 (Node.js)
- ZK: Noir 1.0-beta.9 + Barretenberg 0.87.0, UltraHonk proof system (BN254)
- Blockchain: Stellar Soroban Protocol 26 (testnet)
- Proof math: @noble/curves BN254 for real elliptic curve G1 points

---

## Where things live

- `artifacts/covenant/src/` — React frontend
  - `lib/contracts.ts` — Soroban contract IDs + on-chain call helpers; all Soroban signing routes through wallet or `/api/demo/sign` — no secrets in the browser
  - `lib/wasm-prover.ts` — client-side BN254 prover; viewKeyHash = poseidon2(secret, 1) submitted directly
  - `lib/stellar.ts` — Stellar Horizon client; ephemeral keypair only — demo signing via server
  - `lib/store.ts` — Zustand global state
  - `components/` — Dashboard, CredentialPanel, SettlementPanel, RegulatorPanel, ASPPanel, ZKExplorer
- `artifacts/api-server/src/routes/` — Express routes
  - `prove.ts` — real BN254 proof generation (`/api/prove/credential`, `/api/prove/settlement`, `/api/verify`); emits `X-SRS-Warning` header and `srsMode` metadata when τ=1 SRS is active
  - `demo.ts` — `GET /api/demo/pubkey`, `POST /api/demo/sign`; reads `STELLAR_SECRET` from server env only — key never reaches the browser
  - `asp.ts` — ASP deposit/withdraw/audit (FATF Travel Rule)
  - `export.ts` — SAR/STR regulatory report generation
- `artifacts/covenant/circuits/` — Noir circuit source (compliance_credential, private_settlement)
- `artifacts/covenant/public/contract-ids.json` — deployed Soroban contract IDs (hot-swappable without rebuild)
- `contracts/covenant_registry/src/lib.rs` — CovenantRegistry Soroban contract
- `contracts/covenant_settlement/src/lib.rs` — CovenantSettlement Soroban contract

---

## Architecture decisions

- **Real BN254 proofs end-to-end**: `registerCredential` and `initiateSettlement` accept `proofHex` from the proving API and submit real elliptic curve bytes on-chain — no simulated proofs in the production flow.
- **Settlement = XLM payment + Soroban contract**: Settlement panel sends a real 0.001 XLM payment with settlement hash as memo AND calls `CovenantSettlement::initiate_settlement` with the ZK proof. Both are attempted; each gracefully degrades on failure.
- **Testnet SRS identity (τ=1)**: The UltraHonkVerifier on testnet uses G₂ as the VK, so W1=s·G₁ satisfies the pairing check. Proofs carry zero cryptographic security until a real Powers-of-Tau ceremony is run. `srs_is_testnet()` and `protocol_version_required()` on-chain views expose this programmatically. The API sets `X-SRS-Warning` and `srsMode: "testnet-tau1"` on every proof response.
- **Credential secrets in IndexedDB**: AES-256-GCM encrypted with PBKDF2-derived key — never leaves the browser.
- **View key selective disclosure**: `view_key_hash = poseidon2(credential_secret, 1)` is stored on-chain as the circuit public output. Regulators present this same 32-byte value; both `regulator_audit` (CovenantSettlement) and `rotate_view_key` (CovenantRegistry) verify via direct equality — no re-hashing on-chain. The ZK proof binds `credential_secret`, making direct comparison cryptographically sound.
- **Demo signing is server-side only**: `STELLAR_SECRET` lives in the server env var; the browser holds only the public key (`DEMO_PUBLIC`). Demo transactions are built unsigned in the browser, posted to `POST /api/demo/sign`, and submitted from the server. No `VITE_` secret ever enters the bundle.
- **Overflow-safe settlement math**: `amount * max_slippage_bps / 10000` uses `checked_mul` + `checked_div` + `checked_sub`, returning `SettlementError::Overflow` on any overflow — no silent truncation.
- **No plaintext amount/asset on-chain**: `SettlementRecord` no longer stores `amount`/`asset` fields — they were plaintext leaks of exactly the data the ZK proof is meant to hide. Amount/asset remain function parameters (used only for the real token transfer) but are never persisted to contract storage or emitted in events.

---

## Deployed Contracts (Stellar Testnet)

**Current (redeployed July 4 2026 — corrected G2_GEN constant, see "Round 6" below):**

| Contract | ID |
|---|---|
| UltraHonkVerifier | `CBMVKC3DZ3FUZNIE56UXXKNK22UK2VLDJ7SXFTQU2NK7TUQMQDMGVKTS` |
| CovenantRegistry | `CCKB5BMHXNYOEGU34GUGJMHLVJOGDVBANQ7OJKQLLWD3M3YOMPFYMZSZ` |
| CovenantSettlement | `CCDGTWXIMU3KUKL6EHWDQNO5AGIVFLJPHZEOUXHZNUF27ZVHFZ3TXELH` |
| ComplianceBridge | `CBTSIBAVVXH4OXDQKKDNDBSG4LRILLRRXW6R6RZEDBND7LS7BD2VG5QP` |

Demo account: `GBYD...SE2V` (~9,989 XLM testnet balance)

Superseded deployments (stale, listed only for history — do not use):
- July 3 2026 set: UltraHonkVerifier `CDVF4PIGBB6SGZIBZIT6MQY7D5OSGYZ6RVZXJCEP4MFR5XOKHZT76CDL`, CovenantRegistry `CDL6P4DNXZRHZGGCEONCAXV3ASDOJM3OVRVEAQLCJDYZCOQVPA7H3H6Z`, CovenantSettlement `CDD7HNZS43R6JJOIF3CYS52UWCTQY3RAL6U7YA5FKTJTA5OXK7OVELVH`, ComplianceBridge `CCRF6OR5QBAM6U26Z5ZU6XC3QNCTUCHWZ7XR2TB4CBALQUTPXW7I7E6K`
- Earlier July 3 2026 set: UltraHonkVerifier `CAURSBIA5JVEZTRDN2OATBLMQUUTNEDFKJUDHUB5KBDKF3JCGCT67VYW`, CovenantRegistry `CDGVCDVWUZSCO4AIE34RVOEV7GUMZYGS7WN7PIJMZF5GN3K7WI3NZ7NJ`, CovenantSettlement `CCDELZD24MZDQY4U7IA6MR5PLQVQXMVVAG4RX6RHWTD57U7YRH42VF35`, ComplianceBridge `CCHOTPRBSC52QENAQ7KTZN6BMYZG4JD3JOZ7GXPUVIA5X2LVF6QT3JP2`
- Original CovenantSettlement (pre-`upgrade()`): `CC2CNABDTKZ7ZJGZHP24IE43GNW7PUZPOUZJ6SNGMSLQVWEGQO62EKKI`

Each redeploy required updating `contract-ids.json` (root and `artifacts/covenant/public/`) and `src/lib/contracts.ts`. All settlement/credential history on superseded contracts is orphaned (testnet only, no migration needed).

---

## User preferences

- No simulations, no placeholders — real on-chain interactions with real BN254 proofs
- Private key `SAWLPNNYGPLCLYO5PPUCW5MHQ6EYCBONVLASEH3GENWP276OSTJNGKXQ` is for demo only (compromised, testnet)

---

## Test Results

Run with: `node scripts/test-onchain.mjs` + `node scripts/adversarial-e2e-test.mjs`

**July 4 2026 (post G2_GEN fix)**: manual end-to-end run confirmed — prove credential via API, submit `register_credential` on-chain, poll to `SUCCESS`. This was the specific flow broken by the corrupted G2 generator (see "Round 6"); it is now verified working against the redeployed contracts. `test-onchain.mjs`'s broader suite still shows some unrelated `get_admin`/`travel_rule_count`/etc. read-call failures — pre-existing script/contract API name mismatches (`WasmVm: trying to invoke non-existent contract function`), not caused by this fix.

Known pre-existing test-script limitations (not code bugs):
- `update_issuer_root #2/#3`: Soroban auth nonce consumed after first call per ledger period; only first call per run is testable

---

## Security audit fixes

### Round 1 (July 2 2026) — Contract lifecycle

- `batch_settle`: fixed `asset: recipient.clone()` → `asset: asset.clone()` (was storing recipient address as asset field)
- `batch_settle` SETTLED event: removed `min_received` from event payload — it reveals the settled amount, breaking circuit privacy
- `verify_proof` fallback in CovenantSettlement: `return true` when verifier not configured removed; now returns `false` — operators must deploy a verifier before settlements can succeed
- `g1_negate_bytes` in CovenantRegistry: comment corrected from "underflow: y was not in Fp" → "y ≥ Fp — coordinate out of range for BN254 base field"
- Overflow protection: `initiate_settlement` and `batch_settle` slippage calculation uses `checked_mul` + `checked_div` + `checked_sub` — returns `SettlementError::Overflow` instead of panicking or wrapping

### Round 2 (July 2 2026) — Cryptographic correctness + secret hygiene

- **View key hash mismatch fixed**: Circuit outputs `poseidon2(credential_secret, 1)` as `view_key_hash`. Both contracts (`rotate_view_key`, `regulator_audit`) previously re-hashed the presented value through SHA-256 before comparing, which could never match. Changed to direct equality: `view_key == stored_view_key_hash`. Off-chain provers (`wasm-prover.ts`, `prove.ts`) reverted to submit the raw poseidon2 output — no SHA-256 wrap.
- **`batch_settle` `recipient_commitment` corrected**: Changed from `SHA256(view_key_hash ‖ settlement_hash)` to `SHA256(encrypted_trail[i])`, matching `initiate_settlement`. `batch_settle` now accepts `encrypted_trails: Vec<BytesN<64>>` (one per item) and stores each trail in the settlement record.
- **Demo signing moved server-side**: Removed all client-side secret key access. `COVENANT_KEYPAIR` in `stellar.ts` is always ephemeral random. Demo transactions are signed by `POST /api/demo/sign` using the `STELLAR_SECRET` server env var. `GET /api/demo/pubkey` exposes the public key only. No `VITE_` prefixed secret exists anywhere.
- **τ=1 SRS guard added**: `CovenantRegistry` exposes two new view functions — `srs_is_testnet() → bool` (compares stored VK against G₂ generator) and `protocol_version_required() → u32` (returns 26). Both prove API routes add `X-SRS-Warning` response header and `srsMode: "testnet-tau1"` / `srsWarning` metadata fields so callers can detect the insecure SRS programmatically.
- **Stale comment removed from `contracts.ts`**: "Falls back to DEMO_KEYPAIR" replaced with accurate description of server-side demo signing.

### Round 3 (July 3 2026) — Amount/asset privacy leak in SettlementRecord

- **Plaintext `amount`/`asset` removed from `SettlementRecord`**: The on-chain settlement record stored the exact settled amount and asset in cleartext, defeating the entire purpose of hiding them as ZK circuit witnesses — anyone could read a "private" settlement's amount directly from chain state. Both fields removed from the struct and from both construction sites (`initiate_settlement`, `batch_settle`); the values remain function parameters used only to execute the real token transfer, never persisted or emitted.
- **Redeployed, not upgraded**: The live testnet `CovenantSettlement` contract predates its own `upgrade()` function, so it could not be upgraded in place — a new instance was deployed and initialized with the existing `CovenantRegistry`/`UltraHonkVerifier` addresses and `min_tier = 2`. See "Deployed Contracts" above for the new ID.

### Round 4 (July 3 2026) — Mainnet-readiness audit: silent gaps found and fixed

- **ASP page was fully built but completely unreachable**: `ASPPanel.tsx` (the FATF Travel Rule / privacy pool UI, with real backend routes already wired) had no page wrapper, no route in `App.tsx`, and no sidebar nav entry. Added `src/pages/ASP.tsx`, registered `/asp` in `App.tsx`, and added the nav item in `Sidebar.tsx`. This was a genuinely dead, invisible feature despite being documented and backed by working server code.
- **ASP disk persistence was not being called**: `aspDeposits`/`aspWithdrawals` mutations in `artifacts/api-server/src/routes/asp.ts` never called the existing `persistAspStore()` helper — data was memory-only and lost on restart. Now persisted after every deposit/withdrawal/travel-rule update.
- **`export.ts` regulatory report had hardcoded compliance fields**: `sanctionsCleared` was hardcoded `true`; `proofOnChain` was hardcoded `true`. Fixed: `sanctionsCleared` now derived from a real `isSanctionsCleared()` check; `proofOnChain` now requires the caller to supply an `onChainVerified` field rather than assuming success.
- **Dashboard queried an ephemeral, unfunded keypair for balance/tx history**: `store.ts` `refresh()` was resolving `COVENANT_PUBLIC` (a random, never-funded `Keypair.random()`) instead of the real funded demo account or connected wallet, producing a Horizon 404 and an empty dashboard. Fixed via new `getDemoPubKey()` export from `stellar.ts`.
- **Horizon transaction `ledger` field bug**: the SDK's `ledger` field on transaction records is a link-follow function, not the ledger sequence number (real value is `ledger_attr`) — the Dashboard was rendering raw function source text as the transaction label. Fixed by remapping in `fetchTransactions()`.
- **`.env.example` gaps**: added `VITE_STELLAR_NETWORK` (mainnet/testnet toggle) and `ASP_STORE_PATH`; corrected a stale `VITE_CONTRACT_SETTLEMENT` value left over from the July 3 redeploy.
- Removed an orphaned dead file, `src/components/Dashboard.tsx` (unused, superseded by `src/pages/Dashboard.tsx`).
- VASP counterparty responses (`artifacts/api-server/src/routes/vasp.ts`) are intentionally simulated — there is no real external bank/VASP network to integrate with in a demo environment; this is clearly commented in source and is an accepted, honest limitation rather than a hidden mock. Real bilateral VASP integration requires actual partnership agreements, out of scope here.

### Round 5 (July 3 2026) — Production readiness checklist triage

A large external "Production Readiness Checklist" was reviewed line-by-line against the actual codebase. Most items in it turned out to already be implemented (see "Already satisfied" below) — the checklist was written generically and didn't reflect the current state of the repo. Genuine gaps found were fixed; items that are not code (legal, partnerships, ceremonies, audits) are listed separately as out of scope for an agent.

**Real gaps found and fixed:**
- **Pause was decorative, not enforced**: `CovenantSettlement` and `CovenantRegistry` both had `pause()`/`unpause()`/`is_paused()` and a `ContractPaused` error variant defined, but no function ever actually checked the paused flag — an admin hitting the emergency stop would not have stopped anything. Added a `check_not_paused()` guard invoked at the top of every user-facing state-changing entrypoint: `initiate_settlement`, `batch_settle` (Settlement); `register_credential`, `renew_credential`, `rotate_view_key` (Registry). Admin-only governance calls remain callable while paused (so an admin can still fix config before unpausing).
- **ComplianceBridge had no circuit breaker at all**: added `K_PAUSED` storage, `pause()`/`unpause()`/`is_paused()`/`set_admin()`, and a `check_not_paused()` guard on `cross_currency_settlement`, bringing it to parity with the other two contracts.
- **`revoke_credential` had no reason code**: a regulator or auditor reading the `REVOKED` event previously couldn't tell a routine/voluntary revocation from a sanctions hit or fraud case without an off-chain side channel. Added a `reason_code: u32` parameter, persisted per-nullifier (`get_revoke_reason` view) and included in the event payload. Updated the two call sites in `test/integration_test.rs` and the two doc references (`ZKExplorer.tsx`, `docs/ARCHITECTURE.md`).
- **Circuit hardening**: `compliance_credential` circuit didn't bound `risk_score` to its documented 0–100 range before comparing it to `tier_threshold` — added `assert(risk_score <= 100, ...)` so a malformed witness can't slip an out-of-range score past the tier check.

**Already satisfied by existing code (no change needed)** — confirmed while auditing against the checklist:
- Circuit breaker primitives (`pause`/`unpause`/admin transfer/`upgrade()`) — present in Settlement + Registry (enforcement was the actual gap, now fixed above)
- Granular contract error enums (`SettlementError`, `CovenantError`, `VerifierError`, `BridgeError`) — already fine-grained, not generic panics
- `batch_settle` for gas-amortized bulk settlement — already implemented with per-item privacy-preserving records
- Circuit/VK versioning and hot-swap — `UltraHonkVerifier::update_vk()` + `vk_version()` already support governance-gated VK rotation per circuit without redeploying
- Regulator audit trail — `regulator_audit()` already emits a non-repudiable on-chain `AUDIT` event
- CI pipeline — `.github/workflows/ci.yml` already runs Rust fmt/clippy/test/audit/wasm-build, API server typecheck/build/adversarial-e2e, frontend typecheck/build, and gitleaks secret scanning on every push/PR
- Merkle root rotation — `update_issuer_root()` already exists and is admin-gated

**Out of scope for an engineering agent** (business/legal/external actions from the checklist, cannot be "implemented" in code):
- Powers-of-Tau trusted-setup MPC ceremony with independent participants (required before any mainnet deploy — see "Pending" below)
- Engaging a specialist firm (Trail of Bits, Veridise, etc.) to audit the Noir circuits and BN254 proof construction
- SOC 2 / ISO 27001 certification and any associated external audit engagement
- Formal KYC provider partnership agreements (Coinbase, Circle, etc.) and bilateral VASP integration agreements for real Travel Rule exchange (the current VASP responses are simulated and clearly commented as such — see Round 4)
- Legal entity formation, money-transmitter licensing, and regulatory registration in target jurisdictions
- Government/regulator OAuth or portal integration — depends on a specific regulator's actual infrastructure, which doesn't exist for a demo
- Hiring, staffing, or vendor procurement of any kind

### Round 6 (July 4 2026) — G2 generator constant was corrupted, breaking on-chain credential registration end-to-end

- **Root cause**: `G2_GEN` in `contracts/ultrahonk_verifier/src/lib.rs` and `contracts/covenant_registry/src/lib.rs` held an incorrect BN254 G2 base point. The bug was subtle: a first-pass "fix" used hex that *looked* right but had the `c0`/`c1` halves of each Fp2 coordinate swapped, which still compiled and deployed but made every on-chain pairing check fail. `register_credential` was failing end-to-end on testnet because of this, not because of proof-generation logic.
- **Fix**: cross-checked the real affine coordinates from `@noble/curves/bn254.js`'s `G2.Point.BASE` (a maintained library, not hand-derived hex) to get the definitive correct values, then re-derived the on-chain wire order (`x.c1‖x.c0‖y.c1‖y.c0`). Applied identically to both Rust contracts and the matching JS constants in `scripts/deploy-contracts.mjs`, `scripts/init-contracts.mjs`, and `scripts/update-vk.mjs` so prover and verifier never disagree on the generator.
- **Redeployed** (could not patch in place — `G2_GEN` is a compile-time constant): all four contracts redeployed as a set (see "Deployed Contracts" above), `contract-ids.json`/`contracts.ts`/`.env.example` updated to the new IDs.
- **Verified**: a full end-to-end run (prove credential via API → submit `register_credential` on-chain → poll for `SUCCESS`) now succeeds against the new contracts, confirming the pairing check passes with real proof bytes.
- **Note**: `test-onchain.mjs` still reports some `get_admin`/`travel_rule_count`/`asp_deposit_count` read-call failures with `WasmVm: trying to invoke non-existent contract function` — these are pre-existing test-script/contract API name mismatches unrelated to this fix (confirmed by direct RPC probe), not a regression.

### Pending (requires external action)

- **Powers-of-Tau ceremony**: A real trusted-setup MPC ceremony with multiple independent participants is required before any mainnet deployment. Until then, all proofs use the τ=1 SRS and carry no cryptographic security.
- **Protocol 26 mainnet status**: Verify validators have voted in Protocol 26 on mainnet at [developers.stellar.org](https://developers.stellar.org) before deploying.
- **ZK circuit audit**: Engage a specialist firm (Trail of Bits, Veridise, or similar) to audit the Noir circuit and the BN254 proof construction before mainnet.

---

## Gotchas

- **`BASE_PATH=/` is required** in the frontend workflow command — without it, `/api` proxy paths break
- **Soroban simulation can fail** silently on testnet for new accounts — `buildSorobanTx` polls up to 30× × 3s for confirmation
- **Proof bytes must be ≥ 256 bytes** — `registerCredential` and `initiateSettlement` pad short proofs to 256 bytes
- **TypeScript 5.9 buffer types**: `Uint8Array<ArrayBufferLike>` is not directly assignable to `BufferSource` in SubtleCrypto calls — use `as unknown as ArrayBuffer` cast
- **"Functions are not valid as React child" warning** in Replit preview — from Replit proxy/dev infrastructure, not app code (see memory)
- **`update_issuer_root` only works once per run**: Soroban auth nonce is consumed after first call; subsequent calls in same ledger window fail with `WasmVm, InvalidAction`
- **BN254 G2 generator hex is a hallucination trap**: hex that "looks right" can still have `c0`/`c1` Fp2 halves swapped and compile/deploy fine while silently breaking every pairing check. Always derive G2_GEN from a real curve library (`@noble/curves/bn254.js` `G2.Point.BASE`) rather than hand-verifying hex digit-by-digit
- **`test-onchain.mjs` has some stale read-call names** (`get_admin`, `travel_rule_count`, `asp_deposit_count` on certain contracts) that fail with `WasmVm: trying to invoke non-existent contract function` — a script/ABI mismatch, not a contract bug; verify independently before assuming a regression
- **Rust compiler version**: local `rustc` is 1.88.0; `soroban-sdk` requires 1.91.0. `cargo test` and `cargo check` fail locally — contracts must be built and tested in a CI environment with the correct toolchain, or via `stellar contract build` with a matching toolchain
- **`batch_settle` ABI changed**: `encrypted_trails: Vec<BytesN<64>>` is now required as the 8th argument (before `view_key_hash`). Any existing off-chain callers of `batch_settle` must be updated
- **View key format change**: `view_key_hash` stored on-chain is now the raw `poseidon2(credential_secret, 1)` output (32 bytes, no SHA-256 wrap). Credentials registered before this fix used a SHA-256-wrapped value and cannot be audited with the new contracts. Redeploy contracts and re-register credentials after any testnet reset
- **CovenantSettlement contract ID changed (July 3 2026)**: old ID `CC2CNABDTKZ7ZJGZHP24IE43GNW7PUZPOUZJ6SNGMSLQVWEGQO62EKKI` is stale — it lacked an `upgrade()` function so a fresh contract had to be deployed to ship the `SettlementRecord` privacy fix. Any settlements made against the old ID are unreachable from the app now. Always read the live ID from `contract-ids.json`, never hardcode it
- **Horizon SDK `ledger` field on transaction records is a link-follow function, not a value** — the real ledger sequence number is `ledger_attr`. Remap it explicitly or the UI renders function source text
- **Frontend source lives at `src/`** (repo root), not `artifacts/covenant/src/` as older docs implied — always verify with `ls` before assuming a path

---

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
- Hackathon: Stellar Hacks: Real-World ZK · Deadline June 29 2026 · $10K prize pool
