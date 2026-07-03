// ============================================================================
// Covenant — KYC Issuer Registry Routes
// ============================================================================
// Public (read-only):
//   GET  /api/issuers              — list all issuers with status
//   GET  /api/issuers/root         — current Poseidon2 Merkle root + metadata
//   GET  /api/issuers/:name/proof  — Merkle inclusion proof for one issuer
//
// Admin (ADMIN_API_KEY required):
//   POST   /api/issuers            — add new issuer
//   PUT    /api/issuers/:name      — update status / jurisdiction / agreement ref
//   DELETE /api/issuers/:name      — permanently remove issuer
//
// After any mutation, the admin must call CovenantRegistry::update_issuer_root
// on-chain with the new root to synchronise the circuit's trusted set.
// ============================================================================

import { Router } from "express";
import { requireAdminKey } from "../middleware/auth.js";
import { auditLog } from "../lib/auditLog.js";
import {
  getAllIssuers,
  getIssuer,
  computeIssuerRoot,
  getIssuerProof,
  addIssuer,
  updateIssuer,
  removeIssuer,
} from "../lib/issuerRegistry.js";

const router = Router();

// ── GET /api/issuers — list all (public) ─────────────────────────────────────
router.get("/issuers", (_req, res) => {
  const issuers = getAllIssuers();
  const rootInfo = computeIssuerRoot();
  return res.json({
    issuers,
    activeCount: issuers.filter(i => i.status === "active").length,
    totalCount: issuers.length,
    merkleRoot: rootInfo.root,
    version: rootInfo.version,
    updatedAt: rootInfo.updatedAt,
  });
});

// ── GET /api/issuers/root — Merkle root metadata (public) ────────────────────
router.get("/issuers/root", (_req, res) => {
  return res.json(computeIssuerRoot());
});

// ── GET /api/issuers/:name/proof — inclusion proof (public) ──────────────────
router.get("/issuers/:name/proof", (req, res) => {
  const result = getIssuerProof(req.params.name);
  if (!result.found) {
    return res.status(404).json({ error: `Issuer "${req.params.name}" not found or not active` });
  }
  return res.json(result);
});

// ── GET /api/issuers/:name — single issuer (public) ──────────────────────────
router.get("/issuers/:name", (req, res) => {
  const issuer = getIssuer(req.params.name);
  if (!issuer) {
    return res.status(404).json({ error: `Issuer "${req.params.name}" not found` });
  }
  return res.json(issuer);
});

// ── POST /api/issuers — add issuer (admin) ───────────────────────────────────
router.post("/issuers", requireAdminKey, (req, res) => {
  const { name, pubkeyHex, jurisdiction = "GLOBAL", status = "active", legalAgreementRef } = req.body;
  if (!name || typeof name !== "string") {
    return res.status(400).json({ error: "name is required" });
  }
  if (!pubkeyHex || !/^[0-9a-fA-F]{64}$/.test(pubkeyHex)) {
    return res.status(400).json({ error: "pubkeyHex must be 64 hex chars (32 bytes)" });
  }
  try {
    const entry = addIssuer({ name, pubkeyHex: pubkeyHex.toLowerCase(), jurisdiction, status, legalAgreementRef });
    const rootInfo = computeIssuerRoot();
    auditLog("issuer_added", { admin: req.ip, name, jurisdiction, newRoot: rootInfo.root });
    return res.status(201).json({ issuer: entry, newMerkleRoot: rootInfo.root, newVersion: rootInfo.version });
  } catch (err: any) {
    return res.status(409).json({ error: err.message });
  }
});

// ── PUT /api/issuers/:name — update issuer (admin) ────────────────────────────
router.put("/issuers/:name", requireAdminKey, (req, res) => {
  const { jurisdiction, status, legalAgreementRef } = req.body;
  const allowedStatuses = ["active", "revoked", "pending"];
  if (status && !allowedStatuses.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${allowedStatuses.join(", ")}` });
  }
  try {
    const entry = updateIssuer(req.params.name, { jurisdiction, status, legalAgreementRef });
    const rootInfo = computeIssuerRoot();
    auditLog("issuer_updated", { admin: req.ip, name: req.params.name, patch: req.body, newRoot: rootInfo.root });
    return res.json({ issuer: entry, newMerkleRoot: rootInfo.root, newVersion: rootInfo.version });
  } catch (err: any) {
    return res.status(404).json({ error: err.message });
  }
});

// ── DELETE /api/issuers/:name — remove issuer (admin) ────────────────────────
router.delete("/issuers/:name", requireAdminKey, (req, res) => {
  try {
    removeIssuer(req.params.name);
    const rootInfo = computeIssuerRoot();
    auditLog("issuer_removed", { admin: req.ip, name: req.params.name, newRoot: rootInfo.root });
    return res.json({ removed: req.params.name, newMerkleRoot: rootInfo.root, newVersion: rootInfo.version });
  } catch (err: any) {
    return res.status(404).json({ error: err.message });
  }
});

export default router;
