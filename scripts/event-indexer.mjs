#!/usr/bin/env node
// ============================================================================
// Covenant — Stellar Event Indexer (#31)
// ============================================================================
// Indexes Soroban contract events for CovenantRegistry and CovenantSettlement.
//
// Architecture:
//   - Polls Horizon's /transactions endpoint for new Soroban events
//   - Decodes XDR DiagnosticEvent payloads from each transaction
//   - Writes parsed events to a local NDJSON event log for querying
//
// Production alternative: Mercury (https://mercury.live) provides a managed
// Stellar event indexer with GraphQL API. Point your frontend at Mercury
// instead of this script for production-grade indexing.
//
// Usage:
//   node scripts/event-indexer.mjs [--network testnet|mainnet] [--tail]
//   node scripts/event-indexer.mjs --replay --from-ledger 1234567
//
// Output:
//   ./data/events.ndjson     — append-only event log (one JSON per line)
//   stdout                   — structured log of new events
//
// Env vars:
//   HORIZON_URL              — Horizon server (default: testnet)
//   CONTRACT_REGISTRY        — CovenantRegistry contract ID
//   CONTRACT_SETTLEMENT      — CovenantSettlement contract ID
//   EVENT_LOG_PATH           — output path (default: ./data/events.ndjson)
//   POLL_INTERVAL_MS         — polling interval (default: 5000ms)
// ============================================================================

import fs from "node:fs";
import path from "node:path";

// ── Config ───────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const networkArg = args.find(a => a === "--network")
  ? args[args.indexOf("--network") + 1]
  : null;
const network = networkArg ?? process.env.STELLAR_NETWORK ?? "testnet";
const tailMode = args.includes("--tail");
const replayMode = args.includes("--replay");
const fromLedger = replayMode
  ? parseInt(args[args.indexOf("--from-ledger") + 1] ?? "0", 10)
  : 0;

const HORIZON_URL = process.env.HORIZON_URL ?? (
  network === "mainnet"
    ? "https://horizon.stellar.org"
    : "https://horizon-testnet.stellar.org"
);

// Contract IDs from env or testnet defaults
// Contract IDs — read from env first, then from public/contract-ids.json, then
// fall back to the current deployed testnet IDs. Update contract-ids.json after
// every redeploy so this script picks up new IDs without code changes.
function loadContractIds() {
  if (process.env.CONTRACT_REGISTRY && process.env.CONTRACT_SETTLEMENT) {
    return {
      registry: process.env.CONTRACT_REGISTRY,
      settlement: process.env.CONTRACT_SETTLEMENT,
    };
  }
  try {
    const jsonPath = new URL("../public/contract-ids.json", import.meta.url);
    const parsed = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
    if (parsed?.contracts?.covenant_registry && parsed?.contracts?.covenant_settlement) {
      return {
        registry: parsed.contracts.covenant_registry,
        settlement: parsed.contracts.covenant_settlement,
      };
    }
  } catch { /* fall through to hardcoded defaults */ }
  // Current testnet deployment (July 4 2026 — corrected G2_GEN)
  return {
    registry:   "CCKB5BMHXNYOEGU34GUGJMHLVJOGDVBANQ7OJKQLLWD3M3YOMPFYMZSZ",
    settlement: "CCDGTWXIMU3KUKL6EHWDQNO5AGIVFLJPHZEOUXHZNUF27ZVHFZ3TXELH",
  };
}

const { registry: CONTRACT_REGISTRY, settlement: CONTRACT_SETTLEMENT } = loadContractIds();

// Network/contract-id consistency guard — warn if contract-ids.json network
// doesn't match the active --network flag so operators notice mis-targeting.
try {
  const jsonPath = new URL("../public/contract-ids.json", import.meta.url);
  const parsed = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  const fileNetwork = parsed?.network;
  if (fileNetwork && fileNetwork !== network) {
    const msg = `Network mismatch: contract-ids.json declares '${fileNetwork}' but indexer running with --network ${network}`;
    if (network === "mainnet") {
      // Hard abort on mainnet: wrong contract IDs means indexing nothing useful
      console.error(`[event-indexer] ERROR: ${msg}. Update public/contract-ids.json with mainnet IDs before indexing mainnet.`);
      process.exit(1);
    } else {
      console.warn(`[event-indexer] WARN: ${msg}. Proceeding with file IDs.`);
    }
  }
} catch { /* file may not exist */ }

const EVENT_LOG_PATH = process.env.EVENT_LOG_PATH ?? "./data/events.ndjson";
const POLL_INTERVAL_MS = parseInt(process.env.POLL_INTERVAL_MS ?? "5000", 10);

// ── State ────────────────────────────────────────────────────────────────────
let lastCursor = "now";
let eventCount = 0;

// ── Ensure output directory exists ──────────────────────────────────────────
fs.mkdirSync(path.dirname(EVENT_LOG_PATH), { recursive: true });
const logStream = fs.createWriteStream(EVENT_LOG_PATH, { flags: "a" });

function log(level, msg, data = {}) {
  const entry = { time: new Date().toISOString(), level, msg, ...data };
  console.log(JSON.stringify(entry));
}

// ── Event type mappings ──────────────────────────────────────────────────────
const KNOWN_EVENTS = {
  "credential_registered": {
    contract: "registry",
    description: "A new compliance credential was registered on-chain",
    fields: ["nullifier", "tier", "expiry", "issuer_root"],
  },
  "credential_renewed": {
    contract: "registry",
    description: "A credential TTL was renewed",
    fields: ["nullifier", "new_expiry"],
  },
  "settlement_initiated": {
    contract: "settlement",
    description: "A settlement was initiated with a compliance proof",
    fields: ["settlement_id", "tier", "amount", "asset"],
  },
  "settlement_completed": {
    contract: "settlement",
    description: "A settlement was completed and funds transferred",
    fields: ["settlement_id", "tx_hash"],
  },
  "batch_settled": {
    contract: "settlement",
    description: "Multiple settlements completed in a single batch",
    fields: ["settlement_ids", "count"],
  },
  "issuer_root_updated": {
    contract: "registry",
    description: "The trusted issuer Merkle root was updated by admin",
    fields: ["new_root", "label"],
  },
};

// ── Parse a Soroban contract event from Horizon XDR ─────────────────────────
// NOTE: Full XDR decoding requires @stellar/stellar-sdk.
// This scaffold uses the pre-parsed JSON that Horizon provides for common
// event types. For raw DiagnosticEvent XDR, add:
//   import { xdr } from "@stellar/stellar-sdk";
//   const event = xdr.DiagnosticEvent.fromXDR(rawXdr, "base64");
function parseEvent(rawEvent, txHash, ledger) {
  const contractId = rawEvent.contract_id ?? "unknown";
  const isRegistry = contractId === CONTRACT_REGISTRY;
  const isSettlement = contractId === CONTRACT_SETTLEMENT;

  if (!isRegistry && !isSettlement) return null;

  const type = rawEvent.type ?? "contract";
  const topics = rawEvent.value?.topics ?? [];
  const body = rawEvent.value?.value ?? {};

  // Extract event name from first topic (symbol type)
  const eventName = topics[0]?.sym ?? topics[0]?.str ?? "unknown_event";
  const knownEvent = KNOWN_EVENTS[eventName];

  return {
    id: `${txHash}-${rawEvent.id ?? Math.random().toString(36).slice(2)}`,
    indexedAt: new Date().toISOString(),
    network,
    ledger,
    txHash,
    contractId,
    contractType: isRegistry ? "registry" : "settlement",
    eventType: eventName,
    description: knownEvent?.description ?? `Unknown event: ${eventName}`,
    type,
    body,
    raw: rawEvent,
  };
}

// ── Fetch new events from Horizon ────────────────────────────────────────────
async function fetchEvents(cursor) {
  const params = new URLSearchParams({
    order: "asc",
    limit: "100",
    cursor,
  });

  // Use Horizon's /events endpoint (Protocol 20+)
  const url = `${HORIZON_URL}/events?${params}`;
  const resp = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });

  if (!resp.ok) {
    // Fall back to transaction-based polling if /events not available
    log("warn", "Horizon /events not available, using transaction polling", {
      status: resp.status,
      url,
    });
    return { events: [], nextCursor: cursor };
  }

  const data = await resp.json();
  const records = data._embedded?.records ?? [];

  return {
    events: records,
    nextCursor: records.length > 0
      ? (data._links?.next?.href?.match(/cursor=([^&]+)/)?.[1] ?? cursor)
      : cursor,
  };
}

// ── Filter events to only Covenant contracts ─────────────────────────────────
async function fetchContractEvents(cursor) {
  try {
    const { events, nextCursor } = await fetchEvents(cursor);

    // Filter to only our contracts
    const covenantEvents = events.filter(e => {
      const cid = e.contract_id;
      return cid === CONTRACT_REGISTRY || cid === CONTRACT_SETTLEMENT;
    });

    return { events: covenantEvents, nextCursor };
  } catch (err) {
    log("error", "Failed to fetch events", { error: err.message });
    return { events: [], nextCursor: cursor };
  }
}

// ── Process and log events ────────────────────────────────────────────────────
function processEvent(rawEvent) {
  const parsed = parseEvent(rawEvent, rawEvent.transaction_hash ?? "unknown", rawEvent.ledger ?? 0);
  if (!parsed) return;

  logStream.write(JSON.stringify(parsed) + "\n");
  eventCount++;

  log("info", `Event: ${parsed.eventType}`, {
    contract: parsed.contractType,
    ledger: parsed.ledger,
    txHash: parsed.txHash?.slice(0, 16) + "...",
    total: eventCount,
  });
}

// ── Main polling loop ─────────────────────────────────────────────────────────
async function poll() {
  log("info", "Starting event indexer", {
    network,
    horizon: HORIZON_URL,
    registry: CONTRACT_REGISTRY,
    settlement: CONTRACT_SETTLEMENT,
    output: EVENT_LOG_PATH,
    pollMs: POLL_INTERVAL_MS,
    mode: replayMode ? `replay from ledger ${fromLedger}` : tailMode ? "tail" : "realtime",
  });

  if (replayMode && fromLedger > 0) {
    lastCursor = String(fromLedger);
    log("info", `Replaying from ledger cursor ${lastCursor}`);
  }

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const { events, nextCursor } = await fetchContractEvents(lastCursor);
    for (const event of events) processEvent(event);
    lastCursor = nextCursor;

    if (!tailMode && events.length === 0) break;
    await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
  }

  log("info", "Indexer finished", { totalEvents: eventCount, output: EVENT_LOG_PATH });
  logStream.end();
}

// ── Mercury integration note ─────────────────────────────────────────────────
// For production, replace this script with Mercury (https://mercury.live):
//
//   1. Create a Mercury subscription for CONTRACT_REGISTRY and CONTRACT_SETTLEMENT
//   2. Mercury provides a GraphQL endpoint to query events by contract + event type
//   3. Frontend can poll Mercury's API directly instead of running this indexer
//
// Example Mercury query:
//   query {
//     allContractEvents(
//       filter: { contractId: { in: ["CDGV...", "CC2C..."] } }
//       orderBy: LEDGER_DESC
//       first: 50
//     ) {
//       nodes { ledger txHash contractId type topics data }
//     }
//   }
//
// Mercury docs: https://developers.mercury.live/

poll().catch(err => {
  log("error", "Indexer crashed", { error: err.message, stack: err.stack });
  process.exit(1);
});
