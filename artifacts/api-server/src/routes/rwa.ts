// ============================================================================
// RWA Reserve Coherence & Cross-Reality Settlement — routes
// ============================================================================
// Inspiration: two ideas from the TRION/PRIMORDIUM research documents
// (attached_assets/), restated in Covenant's own terms and trust model —
// see docs/COVENANT_CONTINUUM.md for the full synthesis and honest limits.
//
// 1. "RWA Collateralization" use case (PRIMORDIUM §51) + "Resurrection
//    Inference" (§11): a real-world-asset-backed instrument (invoice,
//    warehouse receipt, T-bill basket, trade-finance note) is registered
//    with a *banded* reserve ratio — never the exact reserve amount or
//    custodian identity — and must be periodically re-attested or it is
//    marked DORMANT. This is the direct analogue of Covenant's existing
//    compliance-tier gating, applied to collateral instead of KYC.
//
// 2. "Cross-Reality Settlement Interface" (PRIMORDIUM §44): many
//    institutional settlements involve one counterparty that only
//    recognizes on-chain execution and another that requires a legally
//    recognized off-chain settlement document. Covenant already produces a
//    real settlement_hash; this module additionally emits a signed
//    "settlement certificate" — a structured, HMAC-authenticated document
//    that anchors to that hash — in one of three modes taken directly from
//    the source material: onchain-native, hybrid, or traditional-reference.
//
// Neither of these is a new ZK circuit. Both are honest, buildable
// extensions of the disk-backed-store + HMAC-signing pattern already used
// by asp.ts / auditLog.ts / vasp.ts. Exact reserve amounts and instrument
// face values are never persisted in plaintext-comparable form to any
// public endpoint — only bands, exactly like /api/asp/stats.
//
// POST /api/rwa/register              — register an RWA-backed instrument
// POST /api/rwa/:id/attest            — refresh reserve-coherence attestation
// GET  /api/rwa/registry              — public, banded view of instruments
// GET  /api/rwa/jurisdiction-matrix   — static Cross-Reality settlement matrix
// POST /api/rwa/certificate           — issue a Cross-Reality settlement certificate
// GET  /api/rwa/stats                 — aggregate stats
// ============================================================================

import { Router } from "express";
import crypto, { createHmac } from "crypto";
import fs from "fs";
import path from "path";
import { poseidon2 } from "../lib/poseidon2.js";
import { requireApiKey } from "../middleware/auth.js";
import { auditLog } from "../lib/auditLog.js";
import { logger } from "../lib/logger.js";
import { getActiveAttestors } from "../lib/attestorRegistry.js";
import { buildRwaCoherenceProof } from "./prove.js";

const router = Router();

const INSTRUMENT_TYPES = new Set([
  "invoice", "warehouse_receipt", "tbill_basket", "trade_finance", "real_estate",
]);

// Minimum compliance tier required to register an RWA instrument — mirrors
// the min_tier gating pattern CovenantSettlement already enforces on-chain.
const MIN_REGISTRATION_TIER = 3;

// Re-attestation window — if an instrument is not re-attested within this
// many days, it flips to DORMANT. This is Covenant's version of PRIMORDIUM's
// "Resurrection Inference": intermittent activity should degrade confidence,
// not silently keep a stale attestation looking current.
const ATTESTATION_VALIDITY_DAYS = 30;

const RWA_STORE_PATH = process.env.RWA_STORE_PATH
  ?? path.join(process.cwd(), "data", "rwa-store.json");

// ── Jurisdictional Settlement Matrix ─────────────────────────────────────────
// Directly modeled on PRIMORDIUM §44.3. This is an illustrative starting
// table for a demo, NOT verified legal research — stated explicitly in every
// response that returns it, the same way VASP counterparty simulation is
// disclosed elsewhere in this codebase.
const JURISDICTION_MATRIX: Record<string, { mode: "onchain-native" | "hybrid" | "traditional-reference"; rationale: string }> = {
  "US-WY":      { mode: "onchain-native",        rationale: "Wyoming DAO/digital-asset statutes recognize on-chain settlement as legally binding for qualifying entities." },
  "CH":         { mode: "onchain-native",        rationale: "Swiss DLT Act (2021) recognizes ledger-based securities settlement directly." },
  "AE-ADGM":    { mode: "onchain-native",        rationale: "Abu Dhabi Global Market's digital securities framework treats on-chain transfer as the register of title." },
  "SG":         { mode: "hybrid",                rationale: "MAS recognizes tokenized settlement for licensed entities, but many counterparties still require a traditional confirmation for internal audit." },
  "US":         { mode: "hybrid",                rationale: "No uniform federal statute yet; state-level recognition varies, so a legally formatted confirmation document is generated alongside the on-chain settlement." },
  "EU":         { mode: "hybrid",                rationale: "MiCA covers crypto-assets but traditional settlement finality law (Settlement Finality Directive) still governs most institutional counterparties." },
  "DEFAULT":    { mode: "traditional-reference", rationale: "No jurisdiction-specific rule configured — the Covenant settlement hash is treated as an authoritative timestamped reference price/event, not a legally binding settlement itself, exactly like a Bloomberg terminal print." },
};

interface RWAInstrument {
  id: string;
  instrumentType: string;
  issuerNullifier: string;   // from the issuer's compliance credential — never a raw identity
  complianceTier: number;
  faceValueBand: string;     // bucketed, never exact
  reserveRatioBand: string;  // bucketed, e.g. "100-110%"
  coherent: boolean;         // reserveRatio >= 100% at last attestation
  reserveCommitment: string; // poseidon2 commitment binding the exact (private) ratio
  jurisdiction: string;
  settlementMode: "onchain-native" | "hybrid" | "traditional-reference";
  status: "ACTIVE" | "DORMANT";
  registeredAt: string;
  lastAttestedAt: string;
  attestationCount: number;
  // ZK proof fields — present when registered/attested via the real
  // rwa_reserve_coherence circuit (attestorName + issuerSecret supplied).
  // Absent (undefined) for legacy/no-attestor registrations, which fall back
  // to the server-computed boolean and are labeled as such below.
  zkProof?: string;
  zkPublicInputs?: string[];
  instrumentNullifier?: string;
  attestorName?: string;
}

interface SettlementCertificate {
  id: string;
  settlementHash: string;
  instrumentId?: string;
  jurisdiction: string;
  settlementMode: "onchain-native" | "hybrid" | "traditional-reference";
  issuedAt: string;
  hmacSignature: string;
  legalText: string;
}

let instruments: RWAInstrument[] = [];
let certificates: SettlementCertificate[] = [];

try {
  fs.mkdirSync(path.dirname(RWA_STORE_PATH), { recursive: true });
  if (fs.existsSync(RWA_STORE_PATH)) {
    const raw = fs.readFileSync(RWA_STORE_PATH, "utf8");
    const parsed = JSON.parse(raw) as { instruments?: RWAInstrument[]; certificates?: SettlementCertificate[] };
    instruments = Array.isArray(parsed.instruments) ? parsed.instruments : [];
    certificates = Array.isArray(parsed.certificates) ? parsed.certificates : [];
    logger.info({ instruments: instruments.length, certificates: certificates.length, path: RWA_STORE_PATH },
      "RWA store loaded from disk");
  }
} catch (err) {
  logger.warn({ err }, "Could not load RWA store from disk — starting fresh");
}

function persistRwaStore(): void {
  const tmp = RWA_STORE_PATH + ".tmp";
  try {
    fs.writeFileSync(tmp, JSON.stringify({ instruments, certificates }, null, 2), "utf8");
    fs.renameSync(tmp, RWA_STORE_PATH);
  } catch (err) {
    logger.error({ err }, "RWA store disk write failed");
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
}

function bandFaceValue(usdAmount: number): string {
  if (usdAmount < 10000) return "0–10K";
  if (usdAmount < 100000) return "10K–100K";
  if (usdAmount < 1000000) return "100K–1M";
  if (usdAmount < 10000000) return "1M–10M";
  return "10M+";
}

function bandReserveRatio(ratioBps: number): string {
  if (ratioBps < 10000) return "<100% (undercollateralized)";
  if (ratioBps < 11000) return "100–110%";
  if (ratioBps < 12500) return "110–125%";
  if (ratioBps < 15000) return "125–150%";
  return "150%+";
}

function refreshDormancy(instrument: RWAInstrument): RWAInstrument {
  const ageMs = Date.now() - new Date(instrument.lastAttestedAt).getTime();
  const ageDays = ageMs / (1000 * 60 * 60 * 24);
  instrument.status = ageDays > ATTESTATION_VALIDITY_DAYS ? "DORMANT" : "ACTIVE";
  return instrument;
}

function getSettlementMode(jurisdiction: string): "onchain-native" | "hybrid" | "traditional-reference" {
  return (JURISDICTION_MATRIX[jurisdiction] ?? JURISDICTION_MATRIX.DEFAULT).mode;
}

function certHmacSecret(): string {
  return process.env.RWA_CERT_HMAC_SECRET ?? process.env.AUDIT_HMAC_SECRET ?? process.env.REGULATOR_API_KEY ?? "covenant-dev-rwa-cert-secret";
}

function buildLegalText(mode: string, settlementHash: string, jurisdiction: string): string {
  switch (mode) {
    case "onchain-native":
      return `This certificate confirms that settlement hash ${settlementHash} constitutes final, legally binding settlement under the on-chain settlement recognition framework applicable in jurisdiction "${jurisdiction}". No additional off-chain settlement action is required.`;
    case "hybrid":
      return `This certificate is generated in addition to, and anchored to, on-chain settlement hash ${settlementHash}. In jurisdiction "${jurisdiction}", this document — together with the on-chain record — serves as the legally recognized evidence of settlement for counterparties requiring traditional settlement confirmation.`;
    default:
      return `Settlement hash ${settlementHash} is published as a timestamped, cryptographically verifiable reference for jurisdiction "${jurisdiction}". It is not, by itself, a legally binding settlement instrument in this jurisdiction; counterparties should rely on their traditional legal settlement infrastructure, using this reference the way a market data terminal price is used as an authoritative third-party reference.`;
  }
}

// ── GET /api/rwa/attestors — public list of trusted custodian/auditor attestors ─
router.get("/rwa/attestors", async (_req, res) => {
  return res.json({
    attestors: getActiveAttestors().map(a => ({
      name: a.name,
      pubkeyHex: a.pubkeyHex,
      jurisdiction: a.jurisdiction,
      status: a.status,
    })),
    note: "Attestors are the trusted custodians/auditors whose Merkle-tree membership the rwa_reserve_coherence circuit proves against — same trust-anchoring role the KYC issuer registry plays for compliance_credential.",
  });
});

// ── POST /api/rwa/register ───────────────────────────────────────────────────
router.post("/rwa/register", requireApiKey, async (req, res) => {
  try {
    const {
      instrumentType,
      issuerNullifier,
      complianceTier,
      faceValueUsd,
      reserveRatioBps,
      jurisdiction = "DEFAULT",
      attestorName,
      issuerSecret,
    } = req.body;

    if (!instrumentType || !INSTRUMENT_TYPES.has(String(instrumentType))) {
      return res.status(400).json({ error: `instrumentType required; must be one of: ${[...INSTRUMENT_TYPES].join(", ")}` });
    }
    if (!issuerNullifier || !/^(0x)?[0-9a-fA-F]{1,64}$/.test(String(issuerNullifier))) {
      return res.status(400).json({ error: "issuerNullifier required (hex string up to 64 chars, from compliance credential)" });
    }
    const tier = Number(complianceTier);
    if (!Number.isInteger(tier) || tier < 1 || tier > 5) {
      return res.status(400).json({ error: "complianceTier required, integer 1-5" });
    }
    if (tier < MIN_REGISTRATION_TIER) {
      return res.status(403).json({
        error: `RWA registration requires compliance tier ≥ ${MIN_REGISTRATION_TIER}`,
        detail: "Real-world-asset-backed instruments carry higher counterparty risk than a standard settlement — gated the same way CovenantSettlement gates min_tier on-chain.",
      });
    }
    const faceValue = Number(faceValueUsd);
    if (!Number.isFinite(faceValue) || faceValue <= 0 || faceValue > 1_000_000_000_000) {
      return res.status(400).json({ error: "faceValueUsd must be a positive finite number" });
    }
    const ratioBps = Number(reserveRatioBps);
    if (!Number.isInteger(ratioBps) || ratioBps < 0 || ratioBps > 100000) {
      return res.status(400).json({ error: "reserveRatioBps required, integer 0-100000 (10000 = 100%)" });
    }
    if (!(String(jurisdiction) in JURISDICTION_MATRIX)) {
      return res.status(400).json({
        error: `Unknown jurisdiction code`,
        knownJurisdictions: Object.keys(JURISDICTION_MATRIX),
        note: "Use DEFAULT for traditional-reference settlement mode",
      });
    }

    const now = new Date().toISOString();
    const instrumentId = `RWA-${crypto.randomBytes(8).toString("hex").toUpperCase()}`;

    // ── Real ZK proof path (rwa_reserve_coherence circuit) ────────────────
    // If an attestorName is supplied, coherent/ratioTier are bound inside a
    // real BN254 proof via buildRwaCoherenceProof — otherwise this endpoint
    // falls back to the legacy server-computed boolean for backward
    // compatibility with existing callers that don't yet pass an attestor.
    let reserveCommitment: string;
    let coherent: boolean;
    let zkProof: string | undefined;
    let zkPublicInputs: string[] | undefined;
    let instrumentNullifier: string | undefined;

    if (attestorName) {
      const reserveBalance = (ratioBps / 10000) * faceValue;
      const proofResult = buildRwaCoherenceProof({
        attestorName: String(attestorName),
        reserveBalance,
        faceValue,
        instrumentId,
        issuerSecret,
      });
      reserveCommitment = proofResult.witness.reserveCommitment;
      coherent = proofResult.witness.coherent;
      zkProof = proofResult.proof;
      zkPublicInputs = proofResult.publicInputs;
      instrumentNullifier = proofResult.witness.instrumentNullifier;
    } else {
      const domainTag = Buffer.alloc(32, 0);
      domainTag[31] = 0xB2; // RWA reserve-coherence commitment domain
      const nullifierBytes = Buffer.from(String(issuerNullifier).replace("0x", ""), "hex").subarray(0, 32);
      const payload = Buffer.concat([nullifierBytes, Buffer.from(String(ratioBps)), Buffer.from(String(faceValue))]);
      reserveCommitment = poseidon2([domainTag, payload]).toString("hex");
      coherent = ratioBps >= 10000;
    }

    const instrument: RWAInstrument = {
      id: instrumentId,
      instrumentType,
      issuerNullifier: String(issuerNullifier),
      complianceTier: tier,
      faceValueBand: bandFaceValue(faceValue),
      reserveRatioBand: bandReserveRatio(ratioBps),
      coherent,
      reserveCommitment,
      jurisdiction: String(jurisdiction),
      settlementMode: getSettlementMode(String(jurisdiction)),
      status: "ACTIVE",
      registeredAt: now,
      lastAttestedAt: now,
      attestationCount: 1,
      zkProof,
      zkPublicInputs,
      instrumentNullifier,
      attestorName: attestorName ? String(attestorName) : undefined,
    };

    instruments.push(instrument);
    persistRwaStore();
    auditLog("rwa_instrument_registered", { instrumentId: instrument.id, instrumentType, jurisdiction: instrument.jurisdiction, zkVerified: !!zkProof });

    return res.json({
      success: true,
      instrumentId: instrument.id,
      faceValueBand: instrument.faceValueBand,
      reserveRatioBand: instrument.reserveRatioBand,
      coherent: instrument.coherent,
      reserveCommitment,
      settlementMode: instrument.settlementMode,
      status: instrument.status,
      attestationValidityDays: ATTESTATION_VALIDITY_DAYS,
      zkVerified: !!zkProof,
      instrumentNullifier,
      note: "Exact face value and reserve ratio are never stored in a form exposed by any public endpoint — only bands, matching /api/asp/stats.",
      limitation: zkProof
        ? "coherent/reserveCommitment are now bound inside a real BN254 UltraHonk proof over the rwa_reserve_coherence circuit — see /api/prove/rwa-coherence for the full proof and witness detail."
        : "No attestorName supplied — coherent is a server-computed boolean from a caller-supplied ratio, not a ZK proof of reserve backing. Pass attestorName (see GET /api/rwa/attestors) to register with a real proof instead.",
    });
  } catch (err: any) {
    if (err.knownAttestors) return res.status(400).json({ error: err.message, knownAttestors: err.knownAttestors });
    return res.status(500).json({ error: err.message });
  }
});

// ── POST /api/rwa/:id/attest ─────────────────────────────────────────────────
router.post("/rwa/:id/attest", requireApiKey, async (req, res) => {
  try {
    const instrument = instruments.find(i => i.id === req.params.id);
    if (!instrument) return res.status(404).json({ error: "Instrument not found" });

    const { reserveRatioBps, faceValueUsd, attestorName, issuerSecret } = req.body;
    const ratioBps = Number(reserveRatioBps);
    if (!Number.isInteger(ratioBps) || ratioBps < 0 || ratioBps > 100000) {
      return res.status(400).json({ error: "reserveRatioBps required, integer 0-100000" });
    }

    let zkProof: string | undefined;
    let zkPublicInputs: string[] | undefined;
    let instrumentNullifier: string | undefined;

    if (attestorName) {
      const faceValue = Number(faceValueUsd);
      if (!Number.isFinite(faceValue) || faceValue <= 0) {
        return res.status(400).json({ error: "faceValueUsd required (positive number) when attesting with a real proof" });
      }
      const reserveBalance = (ratioBps / 10000) * faceValue;
      const proofResult = buildRwaCoherenceProof({
        attestorName: String(attestorName),
        reserveBalance,
        faceValue,
        instrumentId: instrument.id,
        issuerSecret,
      });
      instrument.reserveCommitment = proofResult.witness.reserveCommitment;
      instrument.coherent = proofResult.witness.coherent;
      zkProof = proofResult.proof;
      zkPublicInputs = proofResult.publicInputs;
      instrumentNullifier = proofResult.witness.instrumentNullifier;
      instrument.zkProof = zkProof;
      instrument.zkPublicInputs = zkPublicInputs;
      instrument.instrumentNullifier = instrumentNullifier;
      instrument.attestorName = String(attestorName);
    } else {
      const domainTag = Buffer.alloc(32, 0);
      domainTag[31] = 0xB2;
      const nullifierBytes = Buffer.from(instrument.issuerNullifier.replace("0x", ""), "hex").subarray(0, 32);
      const payload = Buffer.concat([nullifierBytes, Buffer.from(String(ratioBps)), Buffer.from(String(Date.now()))]);
      instrument.reserveCommitment = poseidon2([domainTag, payload]).toString("hex");
      instrument.coherent = ratioBps >= 10000;
    }

    instrument.reserveRatioBand = bandReserveRatio(ratioBps);
    instrument.lastAttestedAt = new Date().toISOString();
    instrument.attestationCount += 1;
    refreshDormancy(instrument);

    persistRwaStore();
    auditLog("rwa_instrument_attested", { instrumentId: instrument.id, coherent: instrument.coherent, zkVerified: !!zkProof });

    return res.json({
      success: true,
      instrumentId: instrument.id,
      reserveRatioBand: instrument.reserveRatioBand,
      coherent: instrument.coherent,
      status: instrument.status,
      attestationCount: instrument.attestationCount,
      lastAttestedAt: instrument.lastAttestedAt,
      zkVerified: !!zkProof,
      instrumentNullifier,
    });
  } catch (err: any) {
    if (err.knownAttestors) return res.status(400).json({ error: err.message, knownAttestors: err.knownAttestors });
    return res.status(500).json({ error: err.message });
  }
});

// ── GET /api/rwa/registry ─────────────────────────────────────────────────────
router.get("/rwa/registry", async (_req, res) => {
  instruments.forEach(refreshDormancy);
  persistRwaStore();

  return res.json({
    instruments: instruments.map(i => ({
      id: i.id,
      instrumentType: i.instrumentType,
      faceValueBand: i.faceValueBand,
      reserveRatioBand: i.reserveRatioBand,
      coherent: i.coherent,
      jurisdiction: i.jurisdiction,
      settlementMode: i.settlementMode,
      status: i.status,
      complianceTier: i.complianceTier,
      registeredAt: i.registeredAt,
      lastAttestedAt: i.lastAttestedAt,
      attestationCount: i.attestationCount,
    })),
    note: "Banded/aggregate fields only — exact face value, exact reserve ratio, and issuer identity are never exposed here.",
  });
});

// ── GET /api/rwa/jurisdiction-matrix ─────────────────────────────────────────
router.get("/rwa/jurisdiction-matrix", async (_req, res) => {
  return res.json({
    matrix: JURISDICTION_MATRIX,
    disclosure: "Illustrative starting table for demo purposes only — NOT verified legal research. A production deployment requires review by licensed counsel in each listed jurisdiction before relying on the stated settlement mode.",
  });
});

// ── POST /api/rwa/certificate ─────────────────────────────────────────────────
// Cross-Reality Settlement Certificate — bridges an on-chain settlement_hash
// to a legally formatted confirmation document, per the three-mode model
// (onchain-native / hybrid / traditional-reference).
router.post("/rwa/certificate", requireApiKey, async (req, res) => {
  try {
    const { settlementHash, jurisdiction = "DEFAULT", instrumentId } = req.body;

    if (!settlementHash || !/^(0x)?[0-9a-fA-F]{8,64}$/.test(String(settlementHash))) {
      return res.status(400).json({ error: "settlementHash required (hex string, 4-32 bytes)" });
    }
    if (!(String(jurisdiction) in JURISDICTION_MATRIX)) {
      return res.status(400).json({
        error: "Unknown jurisdiction code",
        knownJurisdictions: Object.keys(JURISDICTION_MATRIX),
      });
    }
    if (instrumentId && !instruments.find(i => i.id === instrumentId)) {
      return res.status(404).json({ error: "instrumentId not found" });
    }

    const mode = getSettlementMode(String(jurisdiction));
    const legalText = buildLegalText(mode, String(settlementHash), String(jurisdiction));
    const now = new Date().toISOString();
    const certId = `CERT-${crypto.randomBytes(8).toString("hex").toUpperCase()}`;

    const signaturePayload = [certId, settlementHash, jurisdiction, mode, now].join("|");
    const hmacSignature = createHmac("sha256", certHmacSecret()).update(signaturePayload).digest("hex");

    const certificate: SettlementCertificate = {
      id: certId,
      settlementHash: String(settlementHash),
      instrumentId,
      jurisdiction: String(jurisdiction),
      settlementMode: mode,
      issuedAt: now,
      hmacSignature,
      legalText,
    };
    certificates.push(certificate);
    persistRwaStore();
    auditLog("rwa_settlement_certificate_issued", { certId, settlementHash, jurisdiction, mode });

    return res.json({
      success: true,
      certificate,
      verification: "hmacSignature = HMAC-SHA256(id|settlementHash|jurisdiction|settlementMode|issuedAt, RWA_CERT_HMAC_SECRET) — re-derive server-side to verify this certificate has not been altered.",
      limitation: "This is a cryptographically signed record generated by Covenant's own API server (same trust model as /api/regulator's HMAC-chained audit log), not a court-recognized legal instrument by itself. Real production use requires counsel review per jurisdiction and, for hybrid mode, likely a notarization or e-signature integration on top of this record.",
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ── GET /api/rwa/stats ────────────────────────────────────────────────────────
router.get("/rwa/stats", async (_req, res) => {
  instruments.forEach(refreshDormancy);
  const byType = instruments.reduce<Record<string, number>>((acc, i) => {
    acc[i.instrumentType] = (acc[i.instrumentType] ?? 0) + 1;
    return acc;
  }, {});
  const byMode = instruments.reduce<Record<string, number>>((acc, i) => {
    acc[i.settlementMode] = (acc[i.settlementMode] ?? 0) + 1;
    return acc;
  }, {});

  return res.json({
    totalInstruments: instruments.length,
    activeInstruments: instruments.filter(i => i.status === "ACTIVE").length,
    dormantInstruments: instruments.filter(i => i.status === "DORMANT").length,
    coherentInstruments: instruments.filter(i => i.coherent).length,
    byType,
    bySettlementMode: byMode,
    totalCertificatesIssued: certificates.length,
    attestationValidityDays: ATTESTATION_VALIDITY_DAYS,
  });
});

export default router;
