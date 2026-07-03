// ============================================================================
// Covenant — KYC Issuer Registry Admin Panel
// ============================================================================
// Lists trusted KYC issuers, lets an admin add/revoke/remove issuers, and
// shows the current Poseidon2 Merkle root with a one-click "Push on-chain"
// action that calls CovenantRegistry::update_issuer_root.
// ============================================================================

import { useState, useEffect, useCallback } from "react";
import {
  Shield, Plus, Trash2, RefreshCw, CheckCircle2, AlertTriangle,
  ChevronDown, ChevronRight, Globe, Lock, Unlock, ExternalLink,
  GitBranch, Key, Upload
} from "lucide-react";
import {
  fetchIssuers, addIssuer, updateIssuer, removeIssuer,
  type IssuerEntry, type IssuerListResponse,
} from "../lib/issuerClient";
import { updateIssuerRoot } from "../lib/contracts";
import { toast } from "sonner";

const STATUS_COLORS: Record<IssuerEntry["status"], string> = {
  active: "var(--accent-success)",
  revoked: "var(--accent-danger)",
  pending: "var(--accent-warning)",
};

const STATUS_BG: Record<IssuerEntry["status"], string> = {
  active: "var(--accent-success-subtle)",
  revoked: "var(--accent-danger-subtle)",
  pending: "var(--accent-warning-subtle)",
};

const JURISDICTIONS = ["GLOBAL", "US", "EU", "UK", "SG", "JP", "AU", "CA", "CH"];

function IssuerRow({
  issuer,
  adminKey,
  onMutated,
}: {
  issuer: IssuerEntry;
  adminKey: string;
  onMutated: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleRevoke = async () => {
    if (!adminKey) { toast.error("Admin key required"); return; }
    setLoading(true);
    try {
      await updateIssuer(issuer.name, { status: "revoked" }, adminKey);
      toast.success(`${issuer.name} revoked — update on-chain root to take effect`);
      onMutated();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setLoading(false);
    }
  };

  const handleReactivate = async () => {
    if (!adminKey) { toast.error("Admin key required"); return; }
    setLoading(true);
    try {
      await updateIssuer(issuer.name, { status: "active" }, adminKey);
      toast.success(`${issuer.name} reactivated — update on-chain root to take effect`);
      onMutated();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setLoading(false);
    }
  };

  const handleRemove = async () => {
    if (!adminKey) { toast.error("Admin key required"); return; }
    if (!confirm(`Permanently remove ${issuer.name}? This cannot be undone.`)) return;
    setLoading(true);
    try {
      await removeIssuer(issuer.name, adminKey);
      toast.success(`${issuer.name} removed`);
      onMutated();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="rounded-xl overflow-hidden transition-all"
      style={{ border: "1px solid var(--border-default)", background: "var(--bg-elevated)" }}
    >
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center justify-between px-4 py-3 text-left"
      >
        <div className="flex items-center gap-3">
          <div
            className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0"
            style={{ background: "var(--accent-primary-subtle)", color: "var(--accent-primary)" }}
          >
            <Shield size={14} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
                {issuer.name}
              </span>
              <span
                className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                style={{ background: STATUS_BG[issuer.status], color: STATUS_COLORS[issuer.status] }}
              >
                {issuer.status}
              </span>
              <span
                className="text-[10px] font-medium px-2 py-0.5 rounded-full flex items-center gap-1"
                style={{ background: "var(--bg-base)", color: "var(--text-tertiary)", border: "1px solid var(--border-subtle)" }}
              >
                <Globe size={9} /> {issuer.jurisdiction}
              </span>
            </div>
          </div>
        </div>
        {expanded ? (
          <ChevronDown size={14} style={{ color: "var(--text-tertiary)" }} />
        ) : (
          <ChevronRight size={14} style={{ color: "var(--text-tertiary)" }} />
        )}
      </button>

      {expanded && (
        <div className="px-4 pb-4 space-y-3" style={{ borderTop: "1px solid var(--border-subtle)" }}>
          <div className="pt-3 grid grid-cols-1 gap-2">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wider mb-1" style={{ color: "var(--text-tertiary)" }}>
                Pubkey (32-byte leaf)
              </p>
              <p className="text-xs font-mono break-all" style={{ color: "var(--text-secondary)" }}>
                0x{issuer.pubkeyHex}
              </p>
            </div>
            {issuer.legalAgreementRef && (
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wider mb-1" style={{ color: "var(--text-tertiary)" }}>
                  Legal Agreement
                </p>
                <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                  {issuer.legalAgreementRef}
                </p>
              </div>
            )}
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wider mb-1" style={{ color: "var(--text-tertiary)" }}>
                Added
              </p>
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                {new Date(issuer.addedAt).toLocaleDateString()}
                {issuer.revokedAt && ` · Revoked ${new Date(issuer.revokedAt).toLocaleDateString()}`}
              </p>
            </div>
          </div>

          {adminKey && (
            <div className="flex gap-2 pt-1">
              {issuer.status === "active" ? (
                <button
                  onClick={handleRevoke}
                  disabled={loading}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all"
                  style={{ background: "var(--accent-warning-subtle)", color: "var(--accent-warning)", border: "1px solid var(--accent-warning)" }}
                >
                  <Lock size={11} /> Revoke
                </button>
              ) : (
                <button
                  onClick={handleReactivate}
                  disabled={loading}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all"
                  style={{ background: "var(--accent-success-subtle)", color: "var(--accent-success)", border: "1px solid var(--accent-success)" }}
                >
                  <Unlock size={11} /> Reactivate
                </button>
              )}
              <button
                onClick={handleRemove}
                disabled={loading}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all"
                style={{ background: "var(--accent-danger-subtle)", color: "var(--accent-danger)", border: "1px solid var(--accent-danger)" }}
              >
                <Trash2 size={11} /> Remove
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function AddIssuerForm({ adminKey, onAdded }: { adminKey: string; onAdded: () => void }) {
  const [name, setName] = useState("");
  const [pubkeyHex, setPubkeyHex] = useState("");
  const [jurisdiction, setJurisdiction] = useState("GLOBAL");
  const [legalRef, setLegalRef] = useState("");
  const [loading, setLoading] = useState(false);

  const handleAdd = async () => {
    if (!name.trim()) { toast.error("Name required"); return; }
    if (!/^[0-9a-fA-F]{64}$/.test(pubkeyHex.trim())) {
      toast.error("Pubkey must be exactly 64 hex chars (32 bytes)"); return;
    }
    if (!adminKey) { toast.error("Admin key required"); return; }
    setLoading(true);
    try {
      await addIssuer(
        { name: name.trim(), pubkeyHex: pubkeyHex.trim().toLowerCase(), jurisdiction, legalAgreementRef: legalRef.trim() || undefined },
        adminKey
      );
      toast.success(`${name} added — update on-chain root to take effect`);
      setName(""); setPubkeyHex(""); setLegalRef("");
      onAdded();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="rounded-xl p-4 space-y-3"
      style={{ background: "var(--bg-elevated)", border: "1px solid var(--border-default)" }}
    >
      <h3 className="text-sm font-semibold flex items-center gap-2" style={{ color: "var(--text-primary)" }}>
        <Plus size={14} /> Add KYC Issuer
      </h3>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-[10px] font-semibold uppercase tracking-wider mb-1" style={{ color: "var(--text-tertiary)" }}>
            Issuer Name
          </label>
          <input
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="e.g. Stripe Identity"
            className="input-field text-sm w-full"
          />
        </div>
        <div>
          <label className="block text-[10px] font-semibold uppercase tracking-wider mb-1" style={{ color: "var(--text-tertiary)" }}>
            Jurisdiction
          </label>
          <select value={jurisdiction} onChange={e => setJurisdiction(e.target.value)} className="input-field text-sm w-full">
            {JURISDICTIONS.map(j => <option key={j} value={j}>{j}</option>)}
          </select>
        </div>
      </div>
      <div>
        <label className="block text-[10px] font-semibold uppercase tracking-wider mb-1" style={{ color: "var(--text-tertiary)" }}>
          Pubkey Hex (64 chars / 32 bytes)
        </label>
        <input
          value={pubkeyHex}
          onChange={e => setPubkeyHex(e.target.value)}
          placeholder="0102...abcd (32-byte canonical identifier)"
          className="input-field text-xs font-mono w-full"
        />
      </div>
      <div>
        <label className="block text-[10px] font-semibold uppercase tracking-wider mb-1" style={{ color: "var(--text-tertiary)" }}>
          Legal Agreement Ref (optional)
        </label>
        <input
          value={legalRef}
          onChange={e => setLegalRef(e.target.value)}
          placeholder="AGR-2026-001"
          className="input-field text-sm w-full"
        />
      </div>
      <button
        onClick={handleAdd}
        disabled={loading || !adminKey}
        className="w-full flex items-center justify-center gap-2 py-2.5 rounded-lg text-sm font-semibold transition-all"
        style={{ background: adminKey ? "var(--accent-primary)" : "var(--bg-base)", color: adminKey ? "#fff" : "var(--text-tertiary)" }}
      >
        <Plus size={14} /> {loading ? "Adding…" : "Add Issuer"}
      </button>
      {!adminKey && (
        <p className="text-[10px] text-center" style={{ color: "var(--text-tertiary)" }}>
          Enter admin key above to enable mutations
        </p>
      )}
    </div>
  );
}

export default function IssuerAdmin() {
  const [data, setData] = useState<IssuerListResponse | null>(null);
  const [adminKey, setAdminKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await fetchIssuers();
      setData(result);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const handlePushOnChain = async () => {
    if (!data) return;
    setPushing(true);
    try {
      const txHash = await updateIssuerRoot(data.merkleRoot);
      toast.success("Issuer root updated on-chain", { description: txHash });
    } catch (e: any) {
      toast.error(`Failed to push root: ${e.message}`);
    } finally {
      setPushing(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Admin key entry */}
      <div
        className="rounded-xl p-4"
        style={{ background: "var(--bg-elevated)", border: "1px solid var(--border-default)" }}
      >
        <div className="flex items-center gap-2 mb-3">
          <Key size={14} style={{ color: "var(--accent-primary)" }} />
          <span className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>Admin Access</span>
          <span className="text-[10px] px-2 py-0.5 rounded-full" style={{ background: adminKey ? "var(--accent-success-subtle)" : "var(--bg-base)", color: adminKey ? "var(--accent-success)" : "var(--text-tertiary)", border: "1px solid var(--border-subtle)" }}>
            {adminKey ? "Authenticated" : "Read-only"}
          </span>
        </div>
        <div className="flex gap-2">
          <input
            type={showKey ? "text" : "password"}
            value={adminKey}
            onChange={e => setAdminKey(e.target.value)}
            placeholder="ADMIN_API_KEY — required for add/revoke/remove"
            className="input-field text-sm flex-1"
          />
          <button
            onClick={() => setShowKey(!showKey)}
            className="px-3 rounded-lg text-xs"
            style={{ background: "var(--bg-base)", color: "var(--text-secondary)", border: "1px solid var(--border-default)" }}
          >
            {showKey ? "Hide" : "Show"}
          </button>
        </div>
        <p className="text-[10px] mt-2" style={{ color: "var(--text-tertiary)" }}>
          Key is not stored — only used for this session's admin calls.
        </p>
      </div>

      {/* Merkle root card */}
      {data && (
        <div
          className="rounded-xl p-4 flex items-start justify-between gap-4"
          style={{ background: "var(--shielded-subtle)", border: "1px solid var(--border-default)" }}
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 mb-1">
              <GitBranch size={14} style={{ color: "var(--shielded-primary)" }} />
              <span className="text-xs font-semibold" style={{ color: "var(--text-primary)" }}>
                Poseidon2 Merkle Root — v{data.version}
              </span>
            </div>
            <p className="text-xs font-mono break-all" style={{ color: "var(--accent-primary)" }}>
              0x{data.merkleRoot}
            </p>
            <p className="text-[10px] mt-1" style={{ color: "var(--text-tertiary)" }}>
              {data.activeCount} active issuers · {data.totalCount} total · updated {new Date(data.updatedAt).toLocaleString()}
            </p>
          </div>
          <button
            onClick={handlePushOnChain}
            disabled={pushing}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold flex-shrink-0 transition-all"
            style={{ background: "var(--accent-primary)", color: "#fff" }}
          >
            <Upload size={12} />
            {pushing ? "Pushing…" : "Push On-Chain"}
          </button>
        </div>
      )}

      {/* Issuer list */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
            Trusted Issuers {data && `(${data.totalCount})`}
          </h3>
          <button
            onClick={load}
            disabled={loading}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs transition-all"
            style={{ background: "var(--bg-elevated)", color: "var(--text-secondary)", border: "1px solid var(--border-default)" }}
          >
            <RefreshCw size={11} className={loading ? "animate-spin" : ""} />
            Refresh
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2 p-3 rounded-lg mb-3 text-xs" style={{ background: "var(--accent-danger-subtle)", color: "var(--accent-danger)" }}>
            <AlertTriangle size={13} /> {error}
          </div>
        )}

        {loading && !data ? (
          <div className="text-center py-8 text-sm" style={{ color: "var(--text-tertiary)" }}>Loading issuer registry…</div>
        ) : data?.issuers.length === 0 ? (
          <div className="text-center py-8 text-sm" style={{ color: "var(--text-tertiary)" }}>No issuers registered yet</div>
        ) : (
          <div className="space-y-2">
            {data?.issuers.map(issuer => (
              <IssuerRow key={issuer.name} issuer={issuer} adminKey={adminKey} onMutated={load} />
            ))}
          </div>
        )}
      </div>

      {/* Add issuer form */}
      <AddIssuerForm adminKey={adminKey} onAdded={load} />

      {/* Mainnet readiness note */}
      <div
        className="rounded-xl p-4"
        style={{ background: "var(--bg-elevated)", border: "1px solid var(--border-default)" }}
      >
        <div className="flex items-start gap-3">
          <AlertTriangle size={14} className="flex-shrink-0 mt-0.5" style={{ color: "var(--accent-warning)" }} />
          <div>
            <p className="text-xs font-semibold mb-1" style={{ color: "var(--text-primary)" }}>Mainnet deployment requirements</p>
            <ul className="text-xs space-y-1" style={{ color: "var(--text-secondary)" }}>
              <li>• Each issuer needs a signed legal agreement (GDPR/FATF compliant)</li>
              <li>• Issuer pubkeys should be public keys from a real KYC provider API</li>
              <li>• Merkle root updates require governance vote or multi-sig admin key</li>
              <li>• Root updates must match the VK stored in CovenantRegistry on-chain</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
