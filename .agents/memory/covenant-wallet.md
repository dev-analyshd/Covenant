---
name: Covenant wallet connection
description: How the Stellar wallet connection works, including demo mode auto-connect and the picker modal
---

## Architecture

- `src/lib/constants.ts` — SINGLE SOURCE OF TRUTH for DEMO_PUBLIC
  - walletStore.ts and contracts.ts both `export { DEMO_PUBLIC } from "./constants"`
- `src/lib/walletStore.ts` — Zustand store; state: address, usingDemo, walletStatus
  - `connectDemo()` — sets address=DEMO_PUBLIC, usingDemo=true, walletStatus="connected"
  - `connect()` — opens StellarWalletsKit.authModal(); on user-close (code -1), quietly returns to demo
  - `disconnect()` — returns to DEMO mode (address=DEMO_PUBLIC, usingDemo=true), NOT fully disconnected
- `src/App.tsx` — `useEffect(..., [])` calls `connectDemo()` on mount (auto-connect, no infinite loop risk)
- `src/components/wallet/WalletConnectButton.tsx` — shows picker modal with:
  - "Demo Account" (recommended) — calls connectDemo(), no extension needed
  - "Connect Wallet Extension" — opens SWK authModal
  - WalletPickerModal has Escape key listener + role="dialog" aria-modal="true"
  - ConnectedMenu shows DEMO badge, "Switch to real wallet", and "Reset to demo account"

## Why disconnect returns to demo (not fully disconnected)

All transaction flows (stellar.ts, contracts.ts, settlementStore.ts) branch on `usingDemo`,
not on `address` nullability. Returning to demo mode keeps all flows functional so
judges never see a broken "no account" state.

## SWK version

`@creit.tech/stellar-wallets-kit` v2.5.0
- Static class API: `StellarWalletsKit.init()`, `StellarWalletsKit.authModal()`
- `authModal()` uses Preact render into document.body (no React dependency)
- Wallet extensions won't inject into Replit's proxy iframe; always use Demo Account in Replit preview
- Module sub-paths: `@creit.tech/stellar-wallets-kit/modules/freighter` → `esm/sdk/modules/freighter.module.js`
