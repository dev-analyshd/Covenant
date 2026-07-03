// ============================================================================
// Covenant — Shared constants
// ============================================================================
// Single source of truth for values used across multiple modules.
// Import from here, never re-define elsewhere.

/**
 * Funded testnet demo account used for all server-side demo signing.
 * The corresponding secret key lives only on the server (STELLAR_SECRET env var).
 * This is the ONLY place this value should be defined — both walletStore and
 * contracts.ts import from here to prevent drift.
 *
 * ⚠️  TESTNET ONLY — never use this keypair on mainnet.
 */
export const DEMO_PUBLIC = "GBYDMVBXNU7O2VIJBGTSSLBEQLBP4IHA54XFUJAOBDYZGP2BLRTOSE2V";
