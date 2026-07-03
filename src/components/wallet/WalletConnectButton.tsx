import { useState, useEffect, useRef } from "react";
import {
  Globe, Shield, Loader2, ChevronDown, LogOut, ExternalLink,
  Copy, Check, Wallet, FlaskConical, X, AlertCircle,
} from "lucide-react";
import { useWalletStore, SUPPORTED_WALLET_COUNT } from "../../lib/walletStore";
import { shortKey, explorerAccount } from "../../lib/stellar";
import { toast } from "sonner";

// ── Wallet Picker Modal ───────────────────────────────────────────────────────
function WalletPickerModal({ onClose }: { onClose: () => void }) {
  const { connect, connectDemo, connecting } = useWalletStore();
  const firstButtonRef = useRef<HTMLButtonElement>(null);

  // Close on Escape key
  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", handler);
    // Shift focus into modal on open
    firstButtonRef.current?.focus();
    return () => document.removeEventListener("keydown", handler);
  }, [onClose]);

  const handleDemo = () => {
    connectDemo();
    onClose();
    toast.success("Demo account connected — all flows use server-side signing");
  };

  const handleRealWallet = async () => {
    onClose();
    await connect();
    const state = useWalletStore.getState();
    if (state.error) {
      toast.error(state.error);
    } else if (state.address && !state.usingDemo) {
      toast.success("Wallet connected");
    }
  };

  return (
    <>
      {/* backdrop */}
      <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm" onClick={onClose} />

      {/* modal */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Connect account"
        className="fixed left-1/2 top-1/2 z-50 w-full max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-2xl p-6"
        style={{
          background: "var(--bg-surface)",
          border: "1px solid var(--border-default)",
          boxShadow: "var(--shadow-lg)",
        }}
      >
        {/* header */}
        <div className="flex items-center justify-between mb-5">
          <div>
            <h2 className="text-base font-semibold" style={{ color: "var(--text-primary)" }}>
              Connect Account
            </h2>
            <p className="text-xs mt-0.5" style={{ color: "var(--text-tertiary)" }}>
              Choose how you want to sign transactions
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 transition-colors"
            style={{ color: "var(--text-tertiary)" }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Demo option */}
        <button
          ref={firstButtonRef}
          onClick={handleDemo}
          className="w-full rounded-xl p-4 text-left mb-3 transition-all"
          style={{
            background: "var(--accent-primary-subtle, rgba(124,58,237,0.1))",
            border: "1px solid var(--accent-primary)",
          }}
        >
          <div className="flex items-start gap-3">
            <div
              className="mt-0.5 flex-shrink-0 rounded-lg p-2"
              style={{ background: "var(--accent-primary)", color: "#fff" }}
            >
              <FlaskConical size={16} />
            </div>
            <div>
              <p className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
                Demo Account
                <span
                  className="ml-2 rounded-full px-2 py-0.5 text-xs font-medium"
                  style={{ background: "var(--accent-primary)", color: "#fff" }}
                >
                  Recommended
                </span>
              </p>
              <p className="text-xs mt-1" style={{ color: "var(--text-secondary)" }}>
                Pre-funded testnet account — no extension needed. All ZK proofs
                and Stellar transactions are signed server-side for the demo.
              </p>
            </div>
          </div>
        </button>

        {/* Real wallet option */}
        <button
          onClick={handleRealWallet}
          disabled={connecting}
          className="w-full rounded-xl p-4 text-left transition-all"
          style={{
            background: "var(--bg-elevated)",
            border: "1px solid var(--border-default)",
            opacity: connecting ? 0.7 : 1,
          }}
        >
          <div className="flex items-start gap-3">
            <div
              className="mt-0.5 flex-shrink-0 rounded-lg p-2"
              style={{ background: "var(--bg-surface)", border: "1px solid var(--border-default)", color: "var(--text-secondary)" }}
            >
              {connecting ? <Loader2 size={16} className="animate-spin" /> : <Wallet size={16} />}
            </div>
            <div>
              <p className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
                {connecting ? "Opening wallet picker…" : "Connect Wallet Extension"}
              </p>
              <p className="text-xs mt-1" style={{ color: "var(--text-secondary)" }}>
                {SUPPORTED_WALLET_COUNT}+ wallets supported — Freighter, Albedo, Lobstr, xBull, and more.
                Your key never leaves your device.
              </p>
            </div>
          </div>
        </button>

        {/* note */}
        <div
          className="mt-4 flex items-start gap-2 rounded-lg p-3 text-xs"
          style={{ background: "var(--bg-elevated)", color: "var(--text-tertiary)" }}
        >
          <AlertCircle size={13} className="flex-shrink-0 mt-0.5" />
          <span>
            Wallet extensions require a browser with Freighter or Albedo installed.
            In Replit preview, use the Demo Account.
          </span>
        </div>
      </div>
    </>
  );
}

// ── Connected Dropdown Menu ───────────────────────────────────────────────────
function ConnectedMenu({
  address,
  usingDemo,
  onClose,
  onDisconnect,
}: {
  address: string;
  usingDemo: boolean;
  onClose: () => void;
  onDisconnect: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const { connect } = useWalletStore();

  const handleCopy = () => {
    navigator.clipboard.writeText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleSwitchToReal = async () => {
    onClose();
    await connect();
    const state = useWalletStore.getState();
    if (state.error) toast.error(state.error);
    else if (state.address && !state.usingDemo) toast.success("Wallet connected");
  };

  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <div
        className="absolute right-0 top-full mt-2 w-72 rounded-xl overflow-hidden z-50"
        style={{
          background: "var(--bg-surface)",
          border: "1px solid var(--border-default)",
          boxShadow: "var(--shadow-lg)",
        }}
      >
        {/* address header */}
        <div className="px-4 py-3" style={{ borderBottom: "1px solid var(--border-subtle)" }}>
          <div className="flex items-center gap-2 mb-1">
            <p className="text-xs" style={{ color: "var(--text-tertiary)" }}>
              {usingDemo ? "Demo account" : "Connected address"}
            </p>
            {usingDemo && (
              <span
                className="rounded-full px-1.5 py-0.5 text-xs font-medium"
                style={{ background: "var(--accent-primary)", color: "#fff", fontSize: "10px" }}
              >
                DEMO
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-sm font-mono" style={{ color: "var(--text-primary)" }}>
              {shortKey(address)}
            </span>
            <button onClick={handleCopy} style={{ color: "var(--text-tertiary)" }}>
              {copied ? <Check size={13} /> : <Copy size={13} />}
            </button>
          </div>
          {usingDemo && (
            <p className="text-xs mt-1.5" style={{ color: "var(--text-tertiary)" }}>
              Signing via server-side demo key. Switch to a real wallet below.
            </p>
          )}
        </div>

        {/* actions */}
        <a
          href={explorerAccount(address)}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-2 px-4 py-2.5 text-sm w-full"
          style={{ color: "var(--text-secondary)" }}
        >
          <ExternalLink size={14} /> View on Stellar Expert
        </a>

        {usingDemo && (
          <button
            onClick={handleSwitchToReal}
            className="flex items-center gap-2 px-4 py-2.5 text-sm w-full text-left"
            style={{ color: "var(--accent-primary)" }}
          >
            <Wallet size={14} /> Switch to real wallet
          </button>
        )}

        <button
          onClick={onDisconnect}
          className="flex items-center gap-2 px-4 py-2.5 text-sm w-full text-left"
          style={{
            color: usingDemo ? "var(--text-tertiary)" : "var(--accent-danger)",
            borderTop: "1px solid var(--border-subtle)",
          }}
        >
          <LogOut size={14} />
          {usingDemo ? "Reset to demo account" : "Disconnect wallet"}
        </button>
      </div>
    </>
  );
}

// ── Main button ───────────────────────────────────────────────────────────────
export function WalletConnectButton() {
  const { address, connecting, usingDemo, connectDemo, disconnect } = useWalletStore();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const isConnected = !!address;

  const handleButtonClick = () => {
    if (isConnected) {
      setMenuOpen((v) => !v);
    } else {
      setPickerOpen(true);
    }
  };

  const handleDisconnect = () => {
    if (usingDemo) {
      // Re-connect demo (reset)
      connectDemo();
    } else {
      disconnect();
    }
    setMenuOpen(false);
    toast(usingDemo ? "Demo account reset" : "Wallet disconnected — switched to demo mode");
  };

  return (
    <div className="relative">
      <button
        onClick={handleButtonClick}
        disabled={connecting}
        className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-all min-h-[40px]"
        style={{
          background: isConnected ? "var(--bg-elevated)" : "var(--accent-primary)",
          color: isConnected ? "var(--text-primary)" : "#fff",
          border: `1px solid ${isConnected ? "var(--border-default)" : "transparent"}`,
        }}
      >
        {connecting ? (
          <>
            <Loader2 size={14} className="animate-spin" /> Connecting…
          </>
        ) : isConnected ? (
          <>
            <Shield
              size={14}
              style={{ color: usingDemo ? "var(--accent-primary)" : "var(--accent-success)" }}
            />
            <span className="hidden sm:inline">{address ? shortKey(address) : ""}</span>
            {usingDemo && (
              <span
                className="hidden sm:inline rounded-full px-1.5 text-xs"
                style={{ background: "var(--accent-primary)", color: "#fff", fontSize: "9px" }}
              >
                DEMO
              </span>
            )}
            <ChevronDown size={13} />
          </>
        ) : (
          <>
            <Globe size={14} />
            <span>Connect Wallet</span>
          </>
        )}
      </button>

      {menuOpen && address && (
        <ConnectedMenu
          address={address}
          usingDemo={usingDemo}
          onClose={() => setMenuOpen(false)}
          onDisconnect={handleDisconnect}
        />
      )}

      {pickerOpen && <WalletPickerModal onClose={() => setPickerOpen(false)} />}
    </div>
  );
}

export function NetworkBadge() {
  return (
    <div
      className="hidden md:flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium"
      style={{ background: "var(--accent-success-subtle)", color: "var(--accent-success)" }}
    >
      <span className="status-dot online" />
      Stellar Testnet
    </div>
  );
}
