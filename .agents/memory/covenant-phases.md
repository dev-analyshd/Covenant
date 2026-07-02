---
name: Covenant 5-Phase Mainnet Improvements
description: Phase 1-5 implementation details — client-side proving, wallet signing, Travel Rule, hardened errors, mainnet SRS
---

## Phase 1 — Client-Side BN254 Proving (COMPLETE)
- `src/lib/wasm-prover.ts` — full Poseidon2 + BN254 G1 scalar multiplication in the browser
  - Uses `@noble/curves/bn254.js` + `@noble/hashes/sha2.js` (installed at root)
  - Grain LFSR round constant generation, full permute function
  - `bn254.G1.Point.BASE.multiply(s)` — correct API (NOT `.ProjectivePoint.BASE`)
  - Import paths must include `.js` extension: `@noble/curves/bn254.js`, `@noble/hashes/sha2.js`
  - Point access: `const { x, y } = point` (not `.toAffine()`)
- `src/lib/prover.ts` — orchestrator; calls client-side first, server only for verify

## Phase 2 — Live Wallet Signing (COMPLETE)
- `src/lib/contracts.ts` — `buildSorobanTx` routes through `useWalletStore.signTransaction` when connected
- `src/lib/stellar.ts` — `sendPayment` uses wallet's public key + `signTransaction` when connected
- `activeAddress()` in walletStore returns wallet address or DEMO_PUBLIC as fallback

## Phase 3 — Cross-VASP Travel Rule (COMPLETE)
- `artifacts/api-server/src/routes/vasp.ts` — IVMS101-compatible two-sided TR exchange
  - POST /api/vasp/tr/initiate, POST /api/vasp/tr/respond, GET /api/vasp/tr/status/:id
  - GET /api/vasp/tr/vasps, POST /api/vasp/tr/verify, GET /api/vasp/tr/exchanges
  - AES-256-GCM encrypted IVMS101 payloads, HMAC-SHA256 signed
  - Mock VASPs: meridian-bank (SG), atlas-financial (GB), pacific-vasp (AU), nordex-exchange (DE)
- `src/components/ASPPanel.tsx` — full 4-tab UI: deposit / withdraw / travel-rule / audit
  - Live two-sided handshake visualization with polling

## Phase 4 — Hardened Soroban Calls (COMPLETE)
- `src/lib/credentialStore.ts` — proof errors propagate; no silent `null` fallback
- `src/lib/settlementStore.ts` — Stellar payment fatal when wallet connected; Soroban fatal if wallet connected
- Demo mode: Soroban errors are non-fatal (toast only)

## Phase 5 — Mainnet SRS Story (COMPLETE)
- `src/components/ZKExplorer.tsx` — added "Mainnet Readiness — Trusted Setup Ceremony" section
  - PoT ceremony → circuit-specific setup → redeploy verifier contract
  - Mainnet deployment checklist (what's done vs. what's left)
  - Links to Hermez, Aztec Ignition, Ethereum KZG ceremonies

## Known gotchas
- `@noble/curves` TypeScript: import with `.js` suffix always (`@noble/curves/bn254.js`, `@noble/hashes/sha2.js`)
- bn254 G1 Point API: `bn254.G1.Point.BASE.multiply(s)` returns affine point directly (x, y as bigint)
- pnpm installs: always use system pnpm `/nix/store/61lr9izijvg30pcribjdxgjxvh3bysp4-pnpm-10.26.1/bin/pnpm`
