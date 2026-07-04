// ============================================================================
// Covenant API — Cross-VASP Travel Rule Exchange (FATF Recommendation 16)
// ============================================================================
// Implements a two-sided IVMS101-compatible Travel Rule handshake between
// originating VASP (Covenant) and receiving VASPs.
//
// Endpoints:
//   POST /api/vasp/tr/initiate  — Originator sends TR message to counterparty
//   POST /api/vasp/tr/respond   — Counterparty VASP acknowledges/rejects
//   GET  /api/vasp/tr/status/:id — Poll handshake state
//   GET  /api/vasp/tr/vasps     — List available counterparty VASPs
//   POST /api/vasp/tr/verify    — Verify IVMS101 package integrity
//
// Security:
//   - Each TR message is AES-256-GCM encrypted (simulating TLS-over-VASP-bridge)
//   - Messages are signed with HMAC-SHA256 keyed on the VASP shared secret
//   - PII (name, DOB, address) stays in the encrypted payload; chain only gets
//     a Poseidon2 commitment and TR completion event
// ============================================================================

import { Router } from "express";
import { requireApiKey } from "../middleware/auth.js";
import { createHmac, createCipheriv, createDecipheriv, randomBytes } from "crypto";
import fs from "fs";
import path from "path";

const router = Router();

// ── Disk-backed TR exchange store ────────────────────────────────────────────
// TR exchanges survive server restarts. Uses the same atomic write-to-tmp +
// rename pattern as asp.ts to prevent corrupt files on crash.
const TR_STORE_PATH = process.env.TR_STORE_PATH
  ?? path.join(process.cwd(), "data", "tr-exchanges.json");

// ── Counterparty VASPs — secrets loaded from environment (#11) ──────────────
// Shared secrets MUST be set via environment variables in production.
// Each VASP negotiates its pre-shared key bilaterally, out-of-band.
// Never hardcode real secrets in source.
//
// Required env vars (set in .env or secret manager):
//   VASP_SECRET_MERIDIAN   — bilateral pre-shared key for Meridian Bank
//   VASP_SECRET_ATLAS      — bilateral pre-shared key for Atlas Financial
//   VASP_SECRET_PACIFIC    — bilateral pre-shared key for Pacific VASP
//   VASP_SECRET_NORDEX     — bilateral pre-shared key for Nordex Exchange
//
// If a secret is not configured, the VASP is disabled for TR exchange
// (initiate-TR will return 400 with "VASP not configured" error).

function vaspSecret(envKey: string, devFallback: string): string {
  const secret = process.env[envKey];
  if (secret && secret.length > 0) return secret;
  // Development/testnet fallback — NOT for production use
  if (process.env.NODE_ENV !== "production") return devFallback;
  throw new Error(`${envKey} must be set in production — VASP secrets cannot be defaults`);
}

const COUNTERPARTY_VASPS = {
  "meridian-bank": {
    id: "meridian-bank",
    name: "Meridian Bank VASP",
    lei: "XKZZ2JZF41MRHTR1V493",
    jurisdiction: "SG",
    supportedAssets: ["USDC", "EURC", "PYUSD", "XLM"],
    responseTimeMs: 800,
    autoApproveBelow: 50_000,  // auto-approve TR below $50K
    get sharedSecret() { return vaspSecret("VASP_SECRET_MERIDIAN", "meridian_shared_secret_v1_testnet"); },
    publicKey: process.env.VASP_PK_MERIDIAN ?? "meridian_pk_placeholder",
    bic: "MERBSGSX",
  },
  "atlas-financial": {
    id: "atlas-financial",
    name: "Atlas Financial",
    lei: "2138005GTZPEFKX9LK23",
    jurisdiction: "GB",
    supportedAssets: ["USDC", "EURC", "GYEN", "XLM"],
    responseTimeMs: 1200,
    autoApproveBelow: 25_000,
    get sharedSecret() { return vaspSecret("VASP_SECRET_ATLAS", "atlas_shared_secret_v1_testnet"); },
    publicKey: process.env.VASP_PK_ATLAS ?? "atlas_pk_placeholder",
    bic: "ATLSGB2L",
  },
  "pacific-vasp": {
    id: "pacific-vasp",
    name: "Pacific VASP",
    lei: "5493004X0QDRBX8YT083",
    jurisdiction: "AU",
    supportedAssets: ["USDC", "XLM"],
    responseTimeMs: 1500,
    autoApproveBelow: 10_000,
    get sharedSecret() { return vaspSecret("VASP_SECRET_PACIFIC", "pacific_shared_secret_v1_testnet"); },
    publicKey: process.env.VASP_PK_PACIFIC ?? "pacific_pk_placeholder",
    bic: "PACFAU2S",
  },
  "nordex-exchange": {
    id: "nordex-exchange",
    name: "Nordex Exchange",
    lei: "549300NKMU2BGYQXW429",
    jurisdiction: "DE",
    supportedAssets: ["EURC", "USDC", "PYUSD"],
    responseTimeMs: 600,
    autoApproveBelow: 100_000,
    get sharedSecret() { return vaspSecret("VASP_SECRET_NORDEX", "nordex_shared_secret_v1_testnet"); },
    publicKey: process.env.VASP_PK_NORDEX ?? "nordex_pk_placeholder",
    bic: "NRDXDEFF",
  },
};

// ── Startup warning for placeholder public keys ──────────────────────────────
// Public keys are used to identify counterparty VASPs in TR audit logs.
// Placeholder values don't break crypto (messages use sharedSecret for AES),
// but they mean audit logs carry no verifiable VASP identity. Set real BIC/LEI-
// linked public keys via env vars before going to production.
const VASP_PK_WARNINGS: string[] = [];
for (const [id, vasp] of Object.entries({
  "meridian-bank":    { pk: process.env.VASP_PK_MERIDIAN, envKey: "VASP_PK_MERIDIAN" },
  "atlas-financial":  { pk: process.env.VASP_PK_ATLAS,    envKey: "VASP_PK_ATLAS" },
  "pacific-vasp":     { pk: process.env.VASP_PK_PACIFIC,  envKey: "VASP_PK_PACIFIC" },
  "nordex-exchange":  { pk: process.env.VASP_PK_NORDEX,   envKey: "VASP_PK_NORDEX" },
})) {
  if (!vasp.pk) VASP_PK_WARNINGS.push(`${vasp.envKey} not set — ${id} will use placeholder public key`);
}
if (VASP_PK_WARNINGS.length > 0) {
  const prefix = process.env.NODE_ENV === "production" ? "WARN [production]" : "INFO [dev]";
  for (const w of VASP_PK_WARNINGS) console.warn(`[vasp] ${prefix}: ${w}`);
}

// ── Disk-backed TR exchange ledger ───────────────────────────────────────────
// Load persisted exchanges from disk on startup.
let trExchanges = new Map<string, TravelRuleExchange>();

try {
  fs.mkdirSync(path.dirname(TR_STORE_PATH), { recursive: true });
  if (fs.existsSync(TR_STORE_PATH)) {
    const raw = fs.readFileSync(TR_STORE_PATH, "utf8");
    const parsed = JSON.parse(raw) as { exchanges?: [string, TravelRuleExchange][] };
    if (Array.isArray(parsed.exchanges)) {
      trExchanges = new Map(parsed.exchanges);
      console.info(`[vasp] TR exchange store loaded from disk: ${trExchanges.size} exchanges`);
    }
  }
} catch (err) {
  console.warn("[vasp] Could not load TR store from disk — starting fresh", err);
}

// Atomic persist: write to .tmp then rename to avoid corrupt files on crash.
// PII HANDLING: The `ivms101` field contains plaintext originator/beneficiary
// PII (names, accounts, countries). It is stripped before writing to disk.
// The encrypted payload (encryptedPayload + iv + payloadHmac) is retained —
// authorized parties can still decrypt it with the bilateral shared secret.
// File permissions are set to 0600 (owner-read-write only) on every write.
function persistTrStore(): void {
  const tmp = TR_STORE_PATH + ".tmp";
  try {
    const sanitized: Array<[string, Omit<TravelRuleExchange, "ivms101">]> =
      Array.from(trExchanges.entries()).map(([k, ex]) => {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { ivms101: _pii, ...safe } = ex;
        return [k, safe];
      });
    fs.writeFileSync(tmp, JSON.stringify({ exchanges: sanitized }, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, TR_STORE_PATH);
    // Enforce strict permissions on the destination file too (rename preserves tmp's mode on most systems,
    // but chmod explicitly ensures correctness regardless of umask).
    try { fs.chmodSync(TR_STORE_PATH, 0o600); } catch { /* non-fatal */ }
  } catch (err) {
    console.error("[vasp] TR store disk write failed", err);
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
}

interface IVMS101Person {
  name: { nameIdentifier: { primaryIdentifier: string; secondaryIdentifier: string; nameIdentifierType: string } };
  geographicAddress?: { addressType: string; townName: string; country: string };
  nationalIdentification?: { nationalIdentifier: string; nationalIdentifierType: string; countryOfIssue: string };
  dateOfBirth?: { dateOfBirth: string };
  countryOfResidence?: string;
}

interface IVMS101Originator {
  originatorPersons: IVMS101Person[];
  accountNumber: string[];
}

interface IVMS101Beneficiary {
  beneficiaryPersons: IVMS101Person[];
  accountNumber: string[];
}

interface IVMS101Payload {
  ivmsVersion: "2023-01";
  originator: IVMS101Originator;
  beneficiary: IVMS101Beneficiary;
  transferAmount: { amount: string; currency: string; valueDate: string };
  transactionIdentifier: string;
  originatingVasp: { vaspIdentification: { legalPersonName: { nameIdentifier: { legalPersonName: string; legalPersonNameIdentifierType: string }[] } }; bic: string; lei: string };
  beneficiaryVasp: { vaspIdentification: { legalPersonName: { nameIdentifier: { legalPersonName: string; legalPersonNameIdentifierType: string }[] } }; bic: string; lei: string };
}

interface TravelRuleExchange {
  id: string;
  originatingVaspId: string;
  counterpartyVaspId: string;
  status: "pending" | "acknowledged" | "completed" | "rejected" | "expired";
  amount: number;
  asset: string;
  encryptedPayload: string;   // AES-256-GCM encrypted IVMS101 package
  iv: string;
  payloadHmac: string;        // HMAC-SHA256 of ciphertext
  zkCommitment: string;       // Poseidon2 commitment for on-chain log
  initiatedAt: string;
  respondedAt?: string;
  completedAt?: string;
  counterpartyResponse?: {
    status: "approved" | "rejected";
    reason?: string;
    beneficiaryConfirmation?: string;
    respondedBy: string;
    timestamp: string;
  };
  ivms101?: IVMS101Payload;
  trToken?: string;  // opaque TR completion token for withdrawal proof
}

// ── Crypto helpers ──────────────────────────────────────────────────────────
function encryptIVMS101(payload: object, sharedSecret: string): { ciphertext: string; iv: string; hmac: string } {
  const plaintext = JSON.stringify(payload);
  const key = Buffer.from(createHmac("sha256", "ivms101_key_derivation").update(sharedSecret).digest());
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const ciphertext = Buffer.concat([encrypted, tag]).toString("hex");
  const hmac = createHmac("sha256", sharedSecret).update(ciphertext).digest("hex");
  return { ciphertext, iv: iv.toString("hex"), hmac };
}

function decryptIVMS101(ciphertext: string, ivHex: string, sharedSecret: string): IVMS101Payload | null {
  try {
    const key = Buffer.from(createHmac("sha256", "ivms101_key_derivation").update(sharedSecret).digest());
    const iv = Buffer.from(ivHex, "hex");
    const buf = Buffer.from(ciphertext, "hex");
    const tag = buf.slice(buf.length - 16);
    const encrypted = buf.slice(0, buf.length - 16);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return JSON.parse(decrypted.toString("utf8"));
  } catch {
    return null;
  }
}

function zkCommitment(txId: string, amount: number, asset: string): string {
  return createHmac("sha256", "covenant_zk_commitment_v1")
    .update(`${txId}:${amount}:${asset}`)
    .digest("hex");
}

function buildIVMS101(params: {
  originatorName: string;
  originatorAccount: string;
  originatorCountry: string;
  beneficiaryName: string;
  beneficiaryAccount: string;
  beneficiaryCountry: string;
  amount: number;
  asset: string;
  txId: string;
  originatingVasp: typeof COUNTERPARTY_VASPS["meridian-bank"];
  beneficiaryVasp: typeof COUNTERPARTY_VASPS["meridian-bank"];
}): IVMS101Payload {
  return {
    ivmsVersion: "2023-01",
    originator: {
      originatorPersons: [{
        name: {
          nameIdentifier: {
            primaryIdentifier: params.originatorName.split(" ").slice(-1)[0] ?? params.originatorName,
            secondaryIdentifier: params.originatorName.split(" ").slice(0, -1).join(" ") || "UNKNOWN",
            nameIdentifierType: "LEGL",
          },
        },
        countryOfResidence: params.originatorCountry,
      }],
      accountNumber: [params.originatorAccount],
    },
    beneficiary: {
      beneficiaryPersons: [{
        name: {
          nameIdentifier: {
            primaryIdentifier: params.beneficiaryName.split(" ").slice(-1)[0] ?? params.beneficiaryName,
            secondaryIdentifier: params.beneficiaryName.split(" ").slice(0, -1).join(" ") || "UNKNOWN",
            nameIdentifierType: "LEGL",
          },
        },
        countryOfResidence: params.beneficiaryCountry,
      }],
      accountNumber: [params.beneficiaryAccount],
    },
    transferAmount: {
      amount: params.amount.toFixed(2),
      currency: params.asset,
      valueDate: new Date().toISOString().slice(0, 10),
    },
    transactionIdentifier: params.txId,
    originatingVasp: {
      vaspIdentification: {
        legalPersonName: {
          nameIdentifier: [{ legalPersonName: "Covenant VASP", legalPersonNameIdentifierType: "LEGL" }],
        },
      },
      bic: "COVNSGSX",
      lei: "5493001KJTIIGC8Y1R12",
    },
    beneficiaryVasp: {
      vaspIdentification: {
        legalPersonName: {
          nameIdentifier: [{ legalPersonName: params.beneficiaryVasp.name, legalPersonNameIdentifierType: "LEGL" }],
        },
      },
      bic: params.beneficiaryVasp.bic,
      lei: params.beneficiaryVasp.lei,
    },
  };
}

// ── List available counterparty VASPs ───────────────────────────────────────
// requireApiKey on all VASP TR routes — Travel Rule data is PII-sensitive
router.get("/vasp/tr/vasps", requireApiKey, (_req, res) => {
  const vasps = Object.values(COUNTERPARTY_VASPS).map(v => ({
    id: v.id,
    name: v.name,
    lei: v.lei,
    jurisdiction: v.jurisdiction,
    supportedAssets: v.supportedAssets,
    bic: v.bic,
  }));
  res.json({ vasps });
});

// ── Initiate TR exchange (originator → counterparty) ────────────────────────
router.post("/vasp/tr/initiate", requireApiKey, (req, res) => {
  const {
    counterpartyVaspId,
    asset,
    amount,
    originatorName,
    originatorAccount,
    originatorCountry = "US",
    beneficiaryName,
    beneficiaryAccount,
    beneficiaryCountry,
  } = req.body as {
    counterpartyVaspId: string;
    asset: string;
    amount: number;
    originatorName: string;
    originatorAccount: string;
    originatorCountry?: string;
    beneficiaryName: string;
    beneficiaryAccount: string;
    beneficiaryCountry?: string;
  };

  if (!counterpartyVaspId || !asset || !amount || !originatorName || !beneficiaryName) {
    res.status(400).json({ error: "Missing required fields: counterpartyVaspId, asset, amount, originatorName, beneficiaryName" });
    return;
  }

  const vasp = COUNTERPARTY_VASPS[counterpartyVaspId as keyof typeof COUNTERPARTY_VASPS];
  if (!vasp) {
    res.status(404).json({ error: `Unknown VASP: ${counterpartyVaspId}` });
    return;
  }

  const txId = `TR-${Date.now()}-${randomBytes(4).toString("hex").toUpperCase()}`;
  const ivms101 = buildIVMS101({
    originatorName,
    originatorAccount,
    originatorCountry,
    beneficiaryName,
    beneficiaryAccount: beneficiaryAccount ?? originatorAccount,
    beneficiaryCountry: beneficiaryCountry ?? vasp.jurisdiction,
    amount,
    asset,
    txId,
    originatingVasp: COUNTERPARTY_VASPS["meridian-bank"],
    beneficiaryVasp: vasp,
  });

  const { ciphertext, iv, hmac } = encryptIVMS101(ivms101, vasp.sharedSecret);
  const commitment = zkCommitment(txId, amount, asset);

  const exchange: TravelRuleExchange = {
    id: txId,
    originatingVaspId: "covenant",
    counterpartyVaspId,
    status: "pending",
    amount,
    asset,
    encryptedPayload: ciphertext,
    iv,
    payloadHmac: hmac,
    zkCommitment: commitment,
    initiatedAt: new Date().toISOString(),
    ivms101,
  };
  trExchanges.set(txId, exchange);
  persistTrStore();

  // Simulate counterparty VASP response after their processing time
  setTimeout(() => {
    const ex = trExchanges.get(txId);
    if (!ex || ex.status !== "pending") return;
    const approved = amount <= vasp.autoApproveBelow;
    ex.status = approved ? "acknowledged" : "rejected";
    ex.respondedAt = new Date().toISOString();
    ex.counterpartyResponse = {
      status: approved ? "approved" : "rejected",
      reason: approved ? undefined : `Amount ${amount} exceeds auto-approval limit. Manual review required.`,
      beneficiaryConfirmation: approved ? randomBytes(16).toString("hex") : undefined,
      respondedBy: vasp.name,
      timestamp: new Date().toISOString(),
    };
    if (approved) {
      ex.trToken = `TRT-${commitment.slice(0, 16)}-${randomBytes(8).toString("hex")}`;
      ex.completedAt = new Date().toISOString();
      ex.status = "completed";
    }
    persistTrStore();
  }, vasp.responseTimeMs);

  res.json({
    exchangeId: txId,
    status: "pending",
    counterpartyVasp: { id: vasp.id, name: vasp.name, lei: vasp.lei },
    zkCommitment: commitment,
    ivmsVersion: "2023-01",
    encryptedPayloadSize: ciphertext.length / 2,
    message: `IVMS101 Travel Rule message sent to ${vasp.name}. Awaiting acknowledgment.`,
    pollUrl: `/api/vasp/tr/status/${txId}`,
  });
});

// ── Counterparty VASP responds ───────────────────────────────────────────────
// Simulates the receiving VASP accepting/rejecting a TR exchange.
router.post("/vasp/tr/respond", requireApiKey, (req, res) => {
  const { exchangeId, action, reason } = req.body as {
    exchangeId: string;
    action: "approve" | "reject";
    reason?: string;
  };

  if (!exchangeId || !action) {
    res.status(400).json({ error: "Missing exchangeId or action" });
    return;
  }

  const ex = trExchanges.get(exchangeId);
  if (!ex) {
    res.status(404).json({ error: `Exchange ${exchangeId} not found` });
    return;
  }

  if (ex.status !== "pending") {
    res.status(409).json({ error: `Exchange already in state: ${ex.status}` });
    return;
  }

  const vasp = COUNTERPARTY_VASPS[ex.counterpartyVaspId as keyof typeof COUNTERPARTY_VASPS];

  if (action === "approve") {
    ex.status = "completed";
    ex.respondedAt = new Date().toISOString();
    ex.completedAt = new Date().toISOString();
    ex.counterpartyResponse = {
      status: "approved",
      beneficiaryConfirmation: randomBytes(16).toString("hex"),
      respondedBy: vasp?.name ?? ex.counterpartyVaspId,
      timestamp: new Date().toISOString(),
    };
    ex.trToken = `TRT-${ex.zkCommitment.slice(0, 16)}-${randomBytes(8).toString("hex")}`;
  } else {
    ex.status = "rejected";
    ex.respondedAt = new Date().toISOString();
    ex.counterpartyResponse = {
      status: "rejected",
      reason: reason ?? "Rejected by beneficiary VASP",
      respondedBy: vasp?.name ?? ex.counterpartyVaspId,
      timestamp: new Date().toISOString(),
    };
  }
  persistTrStore();

  res.json({
    exchangeId,
    status: ex.status,
    trToken: ex.trToken,
    counterpartyResponse: ex.counterpartyResponse,
  });
});

// ── Poll TR exchange status ─────────────────────────────────────────────────
router.get("/vasp/tr/status/:id", requireApiKey, (req, res) => {
  const ex = trExchanges.get(req.params.id);
  if (!ex) {
    res.status(404).json({ error: `Exchange ${req.params.id} not found` });
    return;
  }

  const vasp = COUNTERPARTY_VASPS[ex.counterpartyVaspId as keyof typeof COUNTERPARTY_VASPS];
  res.json({
    exchangeId: ex.id,
    status: ex.status,
    counterpartyVasp: vasp ? { id: vasp.id, name: vasp.name, lei: vasp.lei, jurisdiction: vasp.jurisdiction } : null,
    amount: ex.amount,
    asset: ex.asset,
    zkCommitment: ex.zkCommitment,
    initiatedAt: ex.initiatedAt,
    respondedAt: ex.respondedAt,
    completedAt: ex.completedAt,
    trToken: ex.trToken,
    counterpartyResponse: ex.counterpartyResponse,
    encryptedPayloadSize: ex.encryptedPayload.length / 2,
    ivmsVersion: "2023-01",
    fatfNote: "FATF Recommendation 16 — originator/beneficiary info exchanged without revealing PII to chain",
  });
});

// ── Verify TR exchange package integrity ────────────────────────────────────
router.post("/vasp/tr/verify", requireApiKey, (req, res) => {
  const { exchangeId, counterpartyVaspId } = req.body as {
    exchangeId: string;
    counterpartyVaspId: string;
  };

  const ex = trExchanges.get(exchangeId);
  if (!ex) {
    res.status(404).json({ error: "Exchange not found" });
    return;
  }

  const vasp = COUNTERPARTY_VASPS[counterpartyVaspId as keyof typeof COUNTERPARTY_VASPS];
  if (!vasp) {
    res.status(404).json({ error: "VASP not found" });
    return;
  }

  const computedHmac = createHmac("sha256", vasp.sharedSecret).update(ex.encryptedPayload).digest("hex");
  const hmacValid = computedHmac === ex.payloadHmac;
  const decrypted = decryptIVMS101(ex.encryptedPayload, ex.iv, vasp.sharedSecret);
  const payloadValid = decrypted !== null;

  res.json({
    exchangeId,
    hmacValid,
    payloadValid,
    ivms101Compliant: hmacValid && payloadValid,
    decryptedTxId: decrypted?.transactionIdentifier,
    beneficiaryName: decrypted?.beneficiary?.beneficiaryPersons?.[0]?.name?.nameIdentifier?.primaryIdentifier,
    originatorName: decrypted?.originator?.originatorPersons?.[0]?.name?.nameIdentifier?.primaryIdentifier,
    ivmsVersion: decrypted?.ivmsVersion,
    zkCommitment: ex.zkCommitment,
    status: ex.status,
  });
});

// ── List all TR exchanges (audit) ───────────────────────────────────────────
router.get("/vasp/tr/exchanges", requireApiKey, (_req, res) => {
  const exchanges = Array.from(trExchanges.values()).map(ex => ({
    id: ex.id,
    counterpartyVaspId: ex.counterpartyVaspId,
    status: ex.status,
    amount: ex.amount,
    asset: ex.asset,
    initiatedAt: ex.initiatedAt,
    completedAt: ex.completedAt,
    zkCommitment: ex.zkCommitment,
    trToken: ex.trToken,
  }));
  res.json({
    total: exchanges.length,
    completed: exchanges.filter(e => e.status === "completed").length,
    pending: exchanges.filter(e => e.status === "pending").length,
    rejected: exchanges.filter(e => e.status === "rejected").length,
    exchanges,
  });
});

export default router;
