#!/usr/bin/env node
// ============================================================================
// Covenant — Soroban Storage Rent Bump
// ============================================================================
// Stellar's persistent storage has a TTL. If bump_storage() is not called
// periodically, all on-chain state (credentials, settlements, VK) is evicted
// and the contracts become permanently unusable.
//
// Run this on a schedule — monthly minimum, weekly recommended:
//
//   # Cron (monthly, 1st of month at 02:00 UTC):
//   0 2 1 * * cd /path/to/covenant && node scripts/bump-storage.mjs >> /var/log/covenant-bump.log 2>&1
//
//   # Manual run:
//   node scripts/bump-storage.mjs [--network testnet|mainnet] [--dry-run]
//
// Required env vars:
//   STELLAR_SECRET   — signing key with admin rights (or any funded key for bump_storage)
//   STELLAR_PUBLIC   — corresponding public key
//
// Optional env vars:
//   STELLAR_NETWORK  — "testnet" (default) | "mainnet"
//   MAINNET_RPC_URL  — override mainnet RPC (default: soroban-mainnet.stellar.org)
//   CONTRACT_REGISTRY    — override registry contract ID
//   CONTRACT_SETTLEMENT  — override settlement contract ID
// ============================================================================

import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ── Args ─────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const networkArg = args.includes("--network")
  ? args[args.indexOf("--network") + 1]
  : null;
const DRY_RUN = args.includes("--dry-run");
const NETWORK = networkArg ?? process.env.STELLAR_NETWORK ?? "testnet";
const IS_MAINNET = NETWORK === "mainnet";

// ── Config ───────────────────────────────────────────────────────────────────
const RPC_URL = IS_MAINNET
  ? (process.env.MAINNET_RPC_URL ?? "https://soroban-mainnet.stellar.org")
  : "https://soroban-testnet.stellar.org";

const SECRET = process.env.STELLAR_SECRET;
const PUBLIC = process.env.STELLAR_PUBLIC;

// ── Contract IDs — env > contract-ids.json > hardcoded current testnet ───────
function loadContractIds() {
  if (process.env.CONTRACT_REGISTRY && process.env.CONTRACT_SETTLEMENT) {
    return {
      registry:   process.env.CONTRACT_REGISTRY,
      settlement: process.env.CONTRACT_SETTLEMENT,
    };
  }
  try {
    const jsonPath = path.resolve(__dirname, "../public/contract-ids.json");
    const parsed = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
    const c = parsed?.contracts;
    if (c?.covenant_registry && c?.covenant_settlement) {
      return { registry: c.covenant_registry, settlement: c.covenant_settlement };
    }
  } catch { /* fall through */ }
  // Current testnet defaults (July 4 2026)
  return {
    registry:   "CBCWUVMETGDUM2YX7ZKTYSZTEEC2WLL6CVQYKLNIJOM5ENUJYWAYNLE2",
    settlement: "CDPIY7XSIPBLM3VBWNOW7T4Y5PCPK36UPMM3B2IC6UZTN2TCEKTELLZP",
  };
}

// ── Logging ───────────────────────────────────────────────────────────────────
function log(level, msg, data = {}) {
  const line = { time: new Date().toISOString(), level, msg, network: NETWORK, ...data };
  console.log(JSON.stringify(line));
}

// ── Invoke bump_storage on a contract ────────────────────────────────────────
function bumpStorage(contractId, label) {
  const cmd = [
    "stellar contract invoke",
    `--id ${contractId}`,
    `--source ${SECRET}`,
    `--network ${NETWORK}`,
    `--rpc-url ${RPC_URL}`,
    "-- bump_storage",
  ].join(" \\\n  ");

  log("info", `Bumping storage: ${label}`, { contractId: contractId.slice(0, 8) + "..." });

  if (DRY_RUN) {
    log("info", "DRY RUN — skipping actual invocation", { cmd });
    return { ok: true, dryRun: true };
  }

  try {
    const output = execSync(cmd, { encoding: "utf8", timeout: 60_000 });
    log("info", `bump_storage OK: ${label}`, {
      contractId: contractId.slice(0, 8) + "...",
      output: output.trim().slice(0, 200),
    });
    return { ok: true };
  } catch (err) {
    log("error", `bump_storage FAILED: ${label}`, {
      contractId: contractId.slice(0, 8) + "...",
      error: err.message?.slice(0, 500),
      stderr: err.stderr?.toString().slice(0, 500),
    });
    return { ok: false, error: err.message };
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  log("info", "Starting storage rent bump", { network: NETWORK, dryRun: DRY_RUN });

  // Validate env
  if (!SECRET && !DRY_RUN) {
    log("error", "STELLAR_SECRET is required (set via environment variable)");
    process.exit(1);
  }
  if (!PUBLIC && !DRY_RUN) {
    log("warn", "STELLAR_PUBLIC not set — stellar CLI may derive it from STELLAR_SECRET");
  }

  // Warn if using compromised testnet key on mainnet
  const COMPROMISED = "SAWLPNNYGPLCLYO5PPUCW5MHQ6EYCBONVLASEH3GENWP276OSTJNGKXQ";
  if (IS_MAINNET && SECRET === COMPROMISED) {
    log("error", "ABORT: STELLAR_SECRET is the compromised demo key — never use on mainnet");
    process.exit(1);
  }

  const { registry, settlement } = loadContractIds();

  // Network/contract-id consistency guard: refuse to run mainnet bump with
  // contract IDs sourced from a testnet contract-ids.json (and vice versa).
  try {
    const jsonPath = path.resolve(__dirname, "../public/contract-ids.json");
    const parsed = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
    const fileNetwork = parsed?.network;
    if (fileNetwork && fileNetwork !== NETWORK) {
      if (IS_MAINNET) {
        log("error", `ABORT: contract-ids.json declares network '${fileNetwork}' but --network is '${NETWORK}'. Update public/contract-ids.json with mainnet IDs before running.`);
        process.exit(1);
      } else {
        log("warn", `Network mismatch: contract-ids.json says '${fileNetwork}' but running with --network ${NETWORK}. Using file IDs anyway (non-mainnet run).`);
      }
    }
  } catch { /* file may not exist — already handled in loadContractIds */ }

  log("info", "Loaded contract IDs", {
    registry:   registry.slice(0, 8) + "...",
    settlement: settlement.slice(0, 8) + "...",
  });

  const results = {
    registry:   bumpStorage(registry,   "CovenantRegistry"),
    settlement: bumpStorage(settlement, "CovenantSettlement"),
  };

  const allOk = Object.values(results).every(r => r.ok);

  log(allOk ? "info" : "error", "Storage bump complete", {
    registry:   results.registry.ok   ? "OK" : "FAILED",
    settlement: results.settlement.ok ? "OK" : "FAILED",
    nextRunRecommended: "within 30 days",
  });

  if (!allOk) {
    log("warn", "One or more bumps failed — retry or check contract admin permissions");
    process.exit(1);
  }
}

main().catch(err => {
  console.error(JSON.stringify({ time: new Date().toISOString(), level: "error", msg: "Unhandled error", error: err.message }));
  process.exit(1);
});
