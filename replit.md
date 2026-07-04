# Covenant — ZK Compliance Credentials on Stellar

## What is Covenant?

Covenant is a compliance infrastructure layer for institutional cross-border payments on the Stellar blockchain. It lets banks, payment processors, and regulated fintech companies execute private settlements while simultaneously proving to regulators that every transaction is fully KYC'd, sanctions-screened, and within risk tolerance — **without ever revealing the underlying identity or amount on-chain**.

The core idea: zero-knowledge proofs let you say *"I have been verified"* without saying *"here is who I am"*. Covenant packages that idea into a production-grade system with on-chain verification, regulator audit capability, and FATF Travel Rule support.

---

## The problem it solves

| Requirement | Public blockchain default | Covenant |
|---|---|---|
| Regulatory compliance | Requires identity on-chain | ZK proof of compliance, identity stays private |
| Sanctions screening | Transaction parties visible to everyone | Proven in-circuit, not revealed |
| Regulator audit | Full history exposed or nothing | Selective disclosure via view key |
| FATF Travel Rule | Manual, off-chain | Automated, cryptographic |
| Settlement privacy | Amounts public | Amount is a private circuit witness |

Covenant separates **proving compliance** from **revealing information**. The chain sees a cryptographic proof; regulators with a view key see the details they need; the public sees nothing.

---

## Who uses it

| Role | What they do |
|---|---|
| **Institution / Treasury** | Generates ZK credentials, executes private settlements, manages shielded balances |
| **Compliance Officer** | Issues credentials tied to KYC tier and risk score; monitors FATF Travel Rule thresholds |
| **Regulator** | Uses a view key to audit specific settlements on demand, or a session login to pull SAR/STR reports and the HMAC-chained audit log |
| **ASP (Anonymity Service Provider)** | Operates a FATF-compliant privacy pool; enforces Travel Rule for transfers ≥ $1,000 |

---

## How it works — the full flow

### Step 1 — Connect a wallet
Open the app and connect a Stellar wallet, or use demo mode (a testnet account with a server-held signing key — no key ever appears in the browser bundle; the browser only builds an unsigned transaction and posts it to `POST /api/demo/sign`).

### Step 2 — Issue a ZK compliance credential
Go to **Credentials** and click *Issue New Credential*:

1. Choose a KYC provider/jurisdiction and set a risk score (0–100). The circuit derives a compliance tier (1–5) and rejects out-of-range scores (`assert(risk_score <= 100)`).
2. The app calls `POST /api/prove/credential` on the API server, which generates a real **UltraHonk ZK proof** over BN254 (not simulated). The `compliance_credential` Noir circuit takes as private witnesses `kyc_hash`, `sanctions_hash`, `source_commitment`, `risk_score`, `credential_secret`, and Merkle paths into the trusted-issuer and sanctions-screening trees; it publicly outputs a `nullifier`, `compliance_tier`, `address_commitment`, and `view_key_hash = poseidon2(credential_secret, 1)`.
3. The proof (256 bytes, padded if shorter) is submitted to `CovenantRegistry::register_credential` on Stellar testnet.

Credential secrets are stored encrypted in the browser's IndexedDB (AES-256-GCM, PBKDF2-derived key) — they never leave the device.

### Step 3 — Execute a private settlement
Go to **Settlements** and fill in recipient, amount, and asset:

1. The app checks that the credential's tier meets `CovenantSettlement`'s configured `min_tier`.
2. The `private_settlement` circuit takes `amount`, `sender_balance`, `compliance_tier`, `sender_secret`, and `recipient_tier` as private witnesses and publicly outputs a `settlement_hash`, `compliance_attestation`, `sender_commitment`, and `tier_limit` — enforcing the sender's balance, the recipient's minimum tier, and a per-tier amount cap in-circuit.
3. Two things happen: a real Stellar payment (XLM or SAC token) is sent with the settlement hash as memo, and `CovenantSettlement::initiate_settlement` is called on-chain with the proof. The contract calls `UltraHonkVerifier`, which runs a genuine BN254 pairing check via the Soroban `bn254_pairing_check` host function — not a placeholder check.
4. The on-chain `SettlementRecord` stores only `settlement_hash`, `compliance_tier`, `recipient_commitment = SHA256(encrypted_trail)`, and `view_key_hash`. No amount, no asset, no address is persisted.

### Step 4 — Regulator audit (on demand)
On the **Auditor Portal** (`/audit`):

1. A regulator enters the **view key** (`poseidon2(credential_secret, 1)`) given to them out-of-band.
2. `CovenantSettlement::regulator_audit` checks `presented_view_key == stored_view_key_hash` by direct equality — the ZK proof already bound `credential_secret`, so no re-hashing is needed on-chain.
3. A match returns the settlement record and emits an on-chain `AUDIT` event — a non-repudiable log of who accessed what and when.
4. Beyond on-chain audit, regulators can log in via `POST /api/regulator/login` (exchanges `REGULATOR_API_KEY` for a session token) to pull SAR/STR compliance reports (`POST /api/export/sar` / `/str`) and read an HMAC-chained, jurisdiction-scoped audit log (`GET /api/regulator/audit-log`, with `GET /api/regulator/verify-chain` to verify the chain hasn't been tampered with).

### Step 5 — FATF Travel Rule (ASP panel)
For transfers ≥ $1,000, the **ASP Panel** (`/asp`) enforces FATF Travel Rule:

1. Sender deposits into the privacy set with a ZK credential (`POST /api/asp/deposit`).
2. For amounts ≥ $1K the system triggers an IVMS101-formatted VASP-to-VASP message exchange (`artifacts/api-server/src/routes/vasp.ts` — encrypted with per-VASP pre-shared secrets, HMAC-verified).
3. Withdrawal (`POST /api/asp/withdraw`) requires proof of Travel Rule completion for amounts above the threshold; smaller transfers proceed without it.

VASP counterparty responses are intentionally simulated in this demo — there is no real external bank/VASP network to integrate with without bilateral partnership agreements. This is a clearly commented, honest limitation, not a hidden mock.

---

## Panel-by-panel guide

| Page | Route | What it does |
|---|---|---|
| **Dashboard** | `/` | Private/public balance, active credential count, settlement count, recent Stellar transactions, live testnet stats, on-chain status of all four contracts |
| **Treasury** | `/treasury` | Shield public XLM into a private balance; prove reserves/solvency without revealing balance; tracks Operating/Payroll/Treasury Reserve sub-accounts |
| **Credentials** | `/credentials` | Issue a ZK compliance credential (animated proof generation); view tier, risk score, expiry, on-chain registration status |
| **Settlements** | `/settlements` | Create a private settlement; view history with proof status and settlement hash |
| **Bridge** | `/bridge` | Cross-currency private settlement (e.g. send USDC, recipient receives EURC) routed through a configured DEX contract; amount stays a private witness |
| **ASP** | `/asp` | Deposit/withdraw from the FATF-compliant privacy pool; automatic Travel Rule exchange for amounts ≥ $1K; deposit/withdrawal/TR audit log |
| **Auditor Portal** | `/audit` | Regulator view-key lookup of a specific settlement; on-chain audit log; issuer Merkle root governance |
| **ZK Explorer** | `/explorer` | Circuit documentation (constraints, public inputs, witness layout), proof system details (UltraHonk/BN254/SRS status), contract architecture reference |
| **Settings** | `/settings` | Network selection (testnet/mainnet) and wallet preferences |
| **Support** | `/support` | In-app documentation and help |

---

## Where things live

- `src/` — React/Vite frontend (repo root — **not** `artifacts/covenant/src/`; that path is stale in older notes)
  - `pages/` — Dashboard, Treasury, Credentials, Settlements, Bridge, ASP, Audit, ZKExplorer, Settings, Support
  - `App.tsx` — routes (via `wouter`); `components/layout/Sidebar.tsx` — nav grouped into Overview / Operate / Audit / System
  - `lib/contracts.ts` — Soroban contract IDs + on-chain call helpers; all Soroban signing routes through wallet or `/api/demo/sign`, never a browser-side secret
  - `lib/wasm-prover.ts` — client-side BN254 prover (`@noble/curves`); `view_key_hash = poseidon2(secret, 1)` submitted directly
  - `lib/stellar.ts` — Horizon client; ephemeral keypair only, demo signing via server
  - `lib/store.ts` — Zustand global state (`useCovenantStore`)
- `artifacts/api-server/` — Express API server (`src/index.ts` entry, `src/app.ts` middleware/mounting)
  - `src/routes/prove.ts` — `/api/prove/credential`, `/api/prove/settlement`, `/api/verify`, `/api/credential/store`, `/api/credential/:id`, `/api/issuer-root`
  - `src/routes/asp.ts` — `/api/asp/deposit`, `/withdraw`, `/audit`, `/stats`
  - `src/routes/vasp.ts` — `/api/vasp/tr/*` (IVMS101 Travel Rule exchange, simulated counterparties)
  - `src/routes/export.ts` — `/api/export/sar`, `/api/export/str`
  - `src/routes/regulator.ts` — `/api/regulator/login`, `/logout`, `/audit-log`, `/verify-chain` (HMAC-chained log)
  - `src/routes/issuer.ts` — `/api/issuers*` (trusted KYC issuer registry, Merkle root, admin add/update/remove)
  - `src/routes/demo.ts` — `/api/demo/pubkey`, `/api/demo/sign` (reads `STELLAR_SECRET` from server env only)
  - `src/routes/health.ts` — `/api/health`, `/api/healthz`, `/api/metrics`
- `circuits/` — Noir circuit source (repo root, not under `artifacts/`)
  - `compliance_credential/` — issues nullifier/tier/commitment/view-key from KYC + sanctions Merkle proofs
  - `private_settlement/` — proves balance/tier/amount constraints, outputs settlement hash + attestation
- `contracts/` — Soroban Rust contracts
  - `ultrahonk_verifier/` — `verify_compliance_proof`, `verify_settlement_proof`, `batch_verify`, `update_vk` (admin), real `bn254_pairing_check` host-function pairing check
  - `covenant_registry/` — `register_credential`, `renew_credential`, `rotate_view_key`, `revoke_credential` (admin, with reason code), `update_issuer_root` (admin), pause/unpause
  - `covenant_settlement/` — `initiate_settlement`, `batch_settle`, `regulator_audit`, pause/unpause
  - `covenant_compliance_bridge/` — `cross_currency_settlement`, DEX contract config, pause/unpause
- `lib/` — shared pnpm workspace packages: `api-client-react`, `api-spec` (OpenAPI + orval codegen), `api-zod`, `db` (Drizzle)
- `scripts/` — `deploy-contracts.mjs`, `init-contracts.mjs`, `update-vk.mjs`, `test-onchain.mjs`, `adversarial-e2e-test.mjs`, `event-indexer.mjs`, `deploy-mainnet.sh`, `generate_proof.sh`
- `data/` — disk-backed JSON stores: `credentials.json`, `asp-store.json`, `issuers.json`
- `docs/` — `ARCHITECTURE.md`, `CIRCUITS.md`
- `public/contract-ids.json` — deployed Soroban contract IDs (hot-swappable without rebuild)
- `test/integration_test.rs` — Rust contract integration tests

---

## API surface (Express, mounted under `/api`)

Global middleware: `helmet`, `pino` request logging, CORS allowlist (`CORS_ORIGIN`), 100kb body limit, and tiered rate limiting — `generalRateLimit` (150/15min) on all of `/api`, `proveRateLimit` (10/15min, configurable via `PROVE_RATE_LIMIT`) on `/api/prove`, `sensitiveRateLimit` (20/60min) on `/api/export` and `/api/asp/audit`.

Auth tiers: `requireApiKey` (prove/ASP/VASP), `requireAdminKey` (issuer/governance writes), `requireRegulatorKey` / `requireRegulatorSession` (audit, SAR/STR export, regulator login).

---

## Contract entrypoints (Soroban, Stellar testnet)

**UltraHonkVerifier** — `initialize`, `update_vk` (admin), `verify_compliance_proof`, `verify_settlement_proof`, `batch_verify`, `vk_version`. Storage: `CVK`/`SVK` (per-circuit verification keys), `ADMIN`, `VKVER`.

**CovenantRegistry** — `initialize`, `register_credential`, `renew_credential`, `rotate_view_key`, `revoke_credential` (admin, `reason_code`), `update_issuer_root` (admin), `update_tier_limit` (admin), `prune_expired` (admin), `verify_credential`, `get_tier_by_commitment`, `srs_is_testnet`, `protocol_version_required`, `pause`/`unpause`/`is_paused` (admin). `check_not_paused()` guards `register_credential`, `renew_credential`, `rotate_view_key`.

**CovenantSettlement** — `initialize`, `initiate_settlement`, `batch_settle`, `regulator_audit`, `update_min_tier` (admin), `update_max_slippage` (admin), `get_settlement`, `settlement_count`, `pause`/`unpause`/`is_paused` (admin). `check_not_paused()` guards `initiate_settlement`, `batch_settle`.

**CovenantComplianceBridge** — `initialize`, `cross_currency_settlement`, `update_dex_contract` (admin), `update_min_tier` (admin), `get_record`, `pause`/`unpause`/`is_paused` (admin). `check_not_paused()` guards `cross_currency_settlement`.

All four contracts expose `set_admin`; Registry and Settlement additionally expose `upgrade()`.

---

## Architecture decisions

- **Real BN254 proofs end-to-end**: proving happens in `wasm-prover.ts` (browser) / `prove.ts` (API), and verification on-chain calls the Soroban `bn254_pairing_check` host function directly — confirmed in `ultrahonk_verifier/src/lib.rs`, not a placeholder or simulated check.
- **Settlement = XLM payment + Soroban contract**: both a real Stellar payment (settlement hash as memo) and a `CovenantSettlement::initiate_settlement` call are attempted; each gracefully degrades on failure.
- **Testnet SRS identity (τ=1)**: `UltraHonkVerifier` uses G₂ as the VK, so `W1 = s·G₁` satisfies the pairing check with zero real cryptographic security until a genuine Powers-of-Tau ceremony runs. `srs_is_testnet()` and `protocol_version_required()` expose this on-chain; the API sets `X-SRS-Warning` and `srsMode: "testnet-tau1"` on every proof response.
- **Credential secrets never leave the browser**: AES-256-GCM in IndexedDB, PBKDF2-derived key.
- **View key selective disclosure**: `view_key_hash = poseidon2(credential_secret, 1)`, compared on-chain by direct equality (no re-hashing) in both `regulator_audit` and `rotate_view_key` — sound because the ZK proof already binds `credential_secret`.
- **Demo signing is server-side only**: `STELLAR_SECRET` lives in the server env; the browser only ever holds a public key and posts unsigned XDR to `POST /api/demo/sign`.
- **No plaintext amount/asset on-chain**: `SettlementRecord` never persists `amount`/`asset` — they exist only as function parameters used for the real token transfer.
- **Overflow-safe settlement math**: slippage math uses `checked_mul`/`checked_div`/`checked_sub`, returning `SettlementError::Overflow` rather than silently truncating.
- **Circuit breakers are enforced, not decorative**: every user-facing state-changing entrypoint across all three stateful contracts calls `check_not_paused()`; admin governance calls remain callable while paused.
- **Regulator audit trail is real**: `regulator_audit` emits a non-repudiable on-chain `AUDIT` event, and the off-chain regulator API additionally maintains an HMAC-chained, independently-verifiable audit log (`/api/regulator/verify-chain`).

---

## Deployed Contracts (Stellar Testnet)

| Contract | ID |
|---|---|
| UltraHonkVerifier | `CAQSDMUGELYKLJ6NMUUFQ25HQX2SQBXQGOBGCPT2IA7QDJDEKT5PFO2P` |
| CovenantRegistry | `CBCWUVMETGDUM2YX7ZKTYSZTEEC2WLL6CVQYKLNIJOM5ENUJYWAYNLE2` |
| CovenantSettlement | `CDPIY7XSIPBLM3VBWNOW7T4Y5PCPK36UPMM3B2IC6UZTN2TCEKTELLZP` |
| ComplianceBridge | `CA4UDOEOPWXYPU4VXVYL2UHJ3TK6F5FIEFPNOXTNLR4HD3DYGTEHNUBC` |

**Redeployed July 4 2026 — fixed public_inputs indexing bug in `covenant_settlement`/`covenant_compliance_bridge`** (see "Security hardening history" below).

Demo account: `GBYD...SE2V` (~9,989 XLM testnet balance)

Superseded deployments (stale, history only — do not use): July 4 2026 corrected-G2_GEN set (UltraHonkVerifier `CBMVKC3DZ3FUZNIE56UXXKNK22UK2VLDJ7SXFTQU2NK7TUQMQDMGVKTS` / Registry `CCKB5BMHXNYOEGU34GUGJMHLVJOGDVBANQ7OJKQLLWD3M3YOMPFYMZSZ` / Settlement `CCDGTWXIMU3KUKL6EHWDQNO5AGIVFLJPHZEOUXHZNUF27ZVHFZ3TXELH` / Bridge `CBTSIBAVVXH4OXDQKKDNDBSG4LRILLRRXW6R6RZEDBND7LS7BD2VG5QP`); July 3 2026 set (UltraHonkVerifier `CDVF4PIGBB6SGZIBZIT6MQY7D5OSGYZ6RVZXJCEP4MFR5XOKHZT76CDL` / Registry `CDL6P4DNXZRHZGGCEONCAXV3ASDOJM3OVRVEAQLCJDYZCOQVPA7H3H6Z` / Settlement `CDD7HNZS43R6JJOIF3CYS52UWCTQY3RAL6U7YA5FKTJTA5OXK7OVELVH` / Bridge `CCRF6OR5QBAM6U26Z5ZU6XC3QNCTUCHWZ7XR2TB4CBALQUTPXW7I7E6K`); earlier July 3 set (Verifier `CAURSBIA5JVEZTRDN2OATBLMQUUTNEDFKJUDHUB5KBDKF3JCGCT67VYW` / Registry `CDGVCDVWUZSCO4AIE34RVOEV7GUMZYGS7WN7PIJMZF5GN3K7WI3NZ7NJ` / Settlement `CCDELZD24MZDQY4U7IA6MR5PLQVQXMVVAG4RX6RHWTD57U7YRH42VF35` / Bridge `CCHOTPRBSC52QENAQ7KTZN6BMYZG4JD3JOZ7GXPUVIA5X2LVF6QT3JP2`); original CovenantSettlement (pre-`upgrade()`) `CC2CNABDTKZ7ZJGZHP24IE43GNW7PUZPOUZJ6SNGMSLQVWEGQO62EKKI`.

Each redeploy required updating `public/contract-ids.json`, `src/lib/contracts.ts`, and `.env.example`. All history on superseded contracts is orphaned (testnet only, no migration needed).

---

## Test Results

Run with: `node scripts/test-onchain.mjs` + `node scripts/adversarial-e2e-test.mjs`

**July 4 2026 (post G2_GEN fix)**: manual end-to-end run confirmed — prove credential via API, submit `register_credential` on-chain, poll to `SUCCESS`. This is the specific flow that was broken by the corrupted G2 generator; it's now verified working against the redeployed contracts.

Known pre-existing test-script limitations (not code bugs):
- `update_issuer_root` #2/#3: Soroban auth nonce consumed after first call per ledger period; only the first call per run is testable.
- Some `test-onchain.mjs` read-call checks (`get_admin`, `travel_rule_count`, `asp_deposit_count` on certain contracts) fail with `WasmVm: trying to invoke non-existent contract function` — a script/ABI name mismatch against the actual deployed contract API, confirmed via direct RPC probe, not a contract bug.

---

## Security hardening history (key decisions, not a full changelog)

- `batch_settle` no longer leaks `min_received`/amount in its event payload, and stores `asset` correctly (was previously overwritten with the recipient address).
- `verify_proof` fails closed (`false`) when no verifier is configured — it used to fail open (`true`).
- View key comparison is direct equality on-chain (no SHA-256 re-hash) — matches what the circuit actually outputs.
- `SettlementRecord` never stores plaintext `amount`/`asset` — this was the whole point of treating them as private ZK witnesses.
- ASP panel is fully wired: route registered, nav entry present, disk persistence (`persistAspStore()`) called on every deposit/withdrawal.
- Circuit breakers (`pause`/`unpause`) are enforced via `check_not_paused()` guards, not just defined-but-unchecked.
- `revoke_credential` carries a `reason_code` so auditors can distinguish routine revocation from a sanctions/fraud hit without an off-chain side channel.
- VASP counterparty responses are intentionally simulated (no real bilateral VASP network exists for this demo) — clearly commented in source, not a hidden mock.
- The corrupted `G2_GEN` constant (BN254 G2 generator, swapped Fp2 `c0`/`c1` halves) that broke every on-chain pairing check has been fixed and verified end-to-end (see "Test Results").

### Pending (requires external action — not implementable in code)

- **Powers-of-Tau ceremony**: a real trusted-setup MPC ceremony with independent participants is required before mainnet deployment. Until then, all proofs use the τ=1 SRS and carry no cryptographic security.
- **Protocol 26 mainnet status**: verify validators have voted in Protocol 26 on mainnet before deploying.
- **ZK circuit audit**: engage a specialist firm (Trail of Bits, Veridise, or similar) to audit the Noir circuits and BN254 proof construction.
- SOC 2 / ISO 27001 certification, formal KYC/VASP partnership agreements, money-transmitter licensing, and regulator portal integration are all business/legal actions outside engineering scope.

---

## User preferences

- No simulations, no placeholders — real on-chain interactions with real BN254 proofs
- Private key `SAWLPNNYGPLCLYO5PPUCW5MHQ6EYCBONVLASEH3GENWP276OSTJNGKXQ` is for demo only (compromised, testnet)

---

## Replit Setup

Install dependencies (first time or after pulling):
```bash
pnpm install
```

This installs all workspace packages (root frontend, `artifacts/*`, `lib/*`) in one shot. No separate `cd` into sub-packages needed — `pnpm-workspace.yaml` covers them all.

Two workflows must be running:
- **Start application** — `PORT=5000 BASE_PATH=/ API_PORT=3000 pnpm run dev` (frontend, Vite, port 5000)
- **API Server** — builds then runs `dist/index.mjs` on port 3000

Other commands:
- `pnpm run typecheck` — typecheck the frontend
- `cd artifacts/api-server && pnpm run build` — rebuild API server after changes
- `node scripts/test-onchain.mjs` — on-chain integration test suite
- `node scripts/deploy-contracts.mjs` — rebuild + redeploy all 4 Soroban contracts (requires Rust 1.91.0 toolchain, `wasm32v1-none` target)

---

## Stack

- pnpm workspaces (frontend at repo root + `lib/*` + `artifacts/*` + `scripts/` packages), Node.js 22
- Frontend: React 19.1, Vite 7.3, TypeScript ~5.7, Tailwind, `wouter` routing, Zustand state
- API: Express 5.2 (Node.js), `helmet`, `pino` logging
- ZK: Noir 1.0.0-beta.9 + Barretenberg 0.87.0, UltraHonk proof system (BN254)
- Blockchain: Stellar Soroban Protocol 26 (testnet), `@stellar/stellar-sdk` 16.0.1
- Proof math: `@noble/curves` 2.2.0 for real BN254 elliptic curve arithmetic

---

## Gotchas

- **`BASE_PATH=/` is required** in the frontend workflow command — without it, `/api` proxy paths break
- **Soroban simulation can fail** silently on testnet for new accounts — `buildSorobanTx` polls up to 30× × 3s for confirmation
- **Proof bytes must be ≥ 256 bytes** — `registerCredential` and `initiateSettlement` pad short proofs to 256 bytes
- **TypeScript buffer types**: `Uint8Array<ArrayBufferLike>` is not directly assignable to `BufferSource` in SubtleCrypto calls — use `as unknown as ArrayBuffer` cast
- **"Functions are not valid as React child" warning** in Replit preview — from Replit proxy/dev infrastructure, not app code
- **`update_issuer_root` only works once per run**: Soroban auth nonce is consumed after first call; subsequent calls in the same ledger window fail with `WasmVm, InvalidAction`
- **BN254 G2 generator hex is a hallucination trap**: hex that "looks right" can still have `c0`/`c1` Fp2 halves swapped and compile/deploy fine while silently breaking every pairing check. Always derive curve constants from a real library (`@noble/curves/bn254.js` `G2.Point.BASE`), never hand-verify hex digit-by-digit
- **`test-onchain.mjs` has some stale read-call names** unrelated to any contract bug — verify independently via direct RPC before assuming a regression
- **Rust compiler version**: local `rustc` is often older than the `soroban-sdk` minimum (1.91.0); `cargo build`/`test` may need a toolchain switch (`rustup install 1.91.0`) before contract work
- **`batch_settle` ABI includes `encrypted_trails: Vec<BytesN<64>>`** as an argument (one trail per item) — any off-chain caller must supply it
- **View key format**: `view_key_hash` on-chain is the raw `poseidon2(credential_secret, 1)` output (32 bytes, no SHA-256 wrap) — credentials registered against older contract versions used a different format and can't be audited against current contracts
- **Contract IDs change on every redeploy** — always read from `public/contract-ids.json` / `src/lib/contracts.ts`, never hardcode an ID in new code
- **Horizon SDK `ledger` field on transaction records is a link-follow function, not a value** — the real ledger sequence number is `ledger_attr`

---

## Covenant Nexus — Behavioral Netting Pool (July 4 2026)

Added a bridge-free settlement matcher inspired by ideas extracted from external TRION/BTCP research documents (see `docs/COVENANT_NEXUS.md` for the full synthesis, including what was deliberately *not* adopted). Before routing a cross-currency settlement through the DEX/Bridge page, an entity can submit its intent to a netting pool (`POST /api/netting/intent`); if an opposite-direction intent exists within tolerance, both sides settle as plain native-asset payments with no DEX hop or bridge contract touched. Public views (`GET /api/netting/pool`, `/api/netting/stats`) only ever show banded/aggregate data, never exact amounts or identities. This is server-mediated (same trust model as `/api/prove` and `/api/demo/sign`), not a ZK-complementarity proof — that limitation is stated in every match response and is the documented next step. Frontend: "Check Netting Pool First" button on the Bridge page (`src/pages/Bridge.tsx`, `src/lib/netting.ts`). Backend: `artifacts/api-server/src/routes/netting.ts`, disk-backed at `data/netting-store.json`.

`docs/COVENANT_NEXUS.md` also specs two not-yet-built extensions worth picking up later: a `behavioral_coherence_credential` circuit (continuous AML-pattern coherence flag replacing point-in-time-only credentials) and a Sponsored Genesis onboarding flow for new institutions with no settlement history.

## Covenant Continuum — RWA & Cross-Reality Settlement (July 4 2026)

Second synthesis pass over the same TRION/BTCP/PRIMORDIUM research documents, this time targeting real-world assets and multi-jurisdiction settlement (see `docs/COVENANT_CONTINUUM.md` for the full extraction, including what was deliberately left out — Emergent Behavior Monitoring, Adversarial AI Defense, and the rest of PRIMORDIUM's governance/cosmology sections don't map onto a payments-compliance product with no native model, validator set, or token). Two things shipped:

1. **RWA reserve-coherence registry** — institutions at compliance tier ≥ 3 register an RWA-backed instrument (invoice, warehouse receipt, T-bill basket, trade finance note, real estate) with a face value and reserve ratio; both are immediately bucketed into bands, never stored in exposable exact form. A `coherent` boolean plus a Poseidon2 commitment binds the private ratio. Instruments not re-attested within 30 days flip `ACTIVE` → `DORMANT` (a simplified, honestly-scoped analogue of PRIMORDIUM's "Resurrection Inference" dormancy decay). A real `rwa_reserve_coherence` Noir circuit exists (`circuits/rwa_reserve_coherence/`, `docs/CIRCUITS.md` Circuit 3) — compiled and unit-tested (7 passing tests, real witness via `nargo execute`), same Merkle-membership shape as `compliance_credential`, public outputs `coherent`/`ratio_tier`/`instrument_nullifier`/`reserve_commitment`. **As of July 4 2026 this circuit is wired into the real proving pipeline**: `POST /api/prove/rwa-coherence` and `wasm-prover.ts`'s `proveRwaCoherenceClientSide()` both generate real BN254 UltraHonk proofs over it, and `POST /api/rwa/register` / `POST /api/rwa/:id/attest` accept an optional `attestorName` (+ `issuerSecret`) that routes `coherent`/`reserveCommitment` through a real proof instead of the legacy server-computed boolean (still the default fallback with no attestor, for backward compatibility). Trusted custodian/auditor attestors live in a disk-backed Merkle registry (`artifacts/api-server/src/lib/attestorRegistry.ts`), exposed at `GET /api/rwa/attestors`. **Still not wired**: on-chain `UltraHonkVerifier` verification of these proofs — that remains the next step. Building the circuit surfaced that Noir 1.0.0-beta.9's stdlib doesn't expose `poseidon2::hash` as a public function (only the raw `poseidon2_permutation`); see `docs/CIRCUITS.md` for the workaround.
2. **Cross-Reality Settlement Certificates** — any settlement hash can be bridged to an HMAC-signed confirmation document in one of three modes (onchain-native / hybrid / traditional-reference) looked up from a static, admittedly-illustrative `JURISDICTION_MATRIX`. This is a genuinely new capability: previously a settlement produced an on-chain hash and nothing else; now a counterparty whose legal/compliance team needs a downloadable confirmation document has one.

Backend: `artifacts/api-server/src/routes/rwa.ts`, disk-backed at `data/rwa-store.json`. Frontend: `src/pages/RWA.tsx` (nav: Operate → RWA), client at `src/lib/rwa.ts`.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
- Hackathon: Stellar Hacks: Real-World ZK · Deadline June 29 2026 · $10K prize pool
