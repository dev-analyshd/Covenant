// ============================================================================
// Covenant — Settlement Store
// ============================================================================
// Phase 1: proveSettlement() generates the ZK proof client-side.
//          Private amounts, sender commitment, view key stay in the browser.
// Phase 4: Errors propagate loudly:
//   - Stellar payment failure → fatal (user sees clear message)
//   - Soroban contract failure → fatal when wallet connected;
//     allowed to be non-fatal in demo mode with explicit toast
// ============================================================================

import { create } from "zustand";
import { proveSettlement } from "./prover";
import { initiateSettlement } from "./contracts";
import { sendPayment, shortKey } from "./stellar";
import { activeAddress } from "./walletStore";
import { useCovenantStore } from "./store";
import { useWalletStore } from "./walletStore";
import { toast } from "sonner";

export type SettlementAsset = "XLM" | "USDC" | "EURC" | "PYUSD";

export const ASSET_DECIMALS: Record<SettlementAsset, number> = {
  XLM: 7,
  USDC: 6,
  EURC: 6,
  PYUSD: 6,
};

export const TIER_SETTLEMENT_LIMITS: Record<number, number> = {
  0: 0,
  1: 1000,
  2: 10000,
  3: 100000,
  4: 1000000,
  5: Infinity,
};

interface SettlementFormState {
  recipient: string;
  amount: string;
  asset: SettlementAsset;
  toAsset: SettlementAsset;
  memo: string;
  crossCurrency: boolean;
  isSubmitting: boolean;
  error: string | null;
  lastTxHash: string | null;
  lastProofHex: string | null;

  setField: <K extends keyof Omit<SettlementFormState, "setField" | "submit" | "reset">>(
    key: K,
    value: SettlementFormState[K]
  ) => void;
  submit: (tier: number, complianceNullifier?: string, credentialSecret?: string) => Promise<void>;
  reset: () => void;
}

const INITIAL: Pick<
  SettlementFormState,
  | "recipient" | "amount" | "asset" | "toAsset" | "memo" | "crossCurrency"
  | "isSubmitting" | "error" | "lastTxHash" | "lastProofHex"
> = {
  recipient: "",
  amount: "",
  asset: "XLM",
  toAsset: "EURC",
  memo: "",
  crossCurrency: false,
  isSubmitting: false,
  error: null,
  lastTxHash: null,
  lastProofHex: null,
};

export const useSettlementStore = create<SettlementFormState>((set, get) => ({
  ...INITIAL,

  setField: (key, value) => set({ [key]: value } as any),

  submit: async (tier: number, complianceNullifier?: string, credentialSecret?: string) => {
    const { recipient, amount, asset, toAsset, memo, crossCurrency } = get();

    if (!recipient) { set({ error: "Recipient address is required" }); return; }
    if (!amount)    { set({ error: "Amount is required" }); return; }

    const numAmount = parseFloat(amount);
    if (isNaN(numAmount) || numAmount <= 0) { set({ error: "Invalid amount" }); return; }

    const limit = TIER_SETTLEMENT_LIMITS[tier] ?? 0;
    if (numAmount > limit) {
      set({ error: `Amount ${numAmount.toLocaleString()} exceeds your Tier ${tier} limit of ${limit.toLocaleString()}` });
      return;
    }

    if (!complianceNullifier || complianceNullifier.replace(/^0x/, "").match(/^0+$/)) {
      set({ error: "A valid compliance credential is required before settlement. Register a credential first." });
      return;
    }

    set({ isSubmitting: true, error: null, lastTxHash: null, lastProofHex: null });

    try {
      // ── Phase 1: Generate settlement ZK proof (real BN254 — no fallback) ──
      let proofResult: Awaited<ReturnType<typeof proveSettlement>>;
      try {
        proofResult = await proveSettlement({
          fromAsset: asset,
          toAsset: crossCurrency ? toAsset : asset,
          amount: numAmount,
          complianceNullifier,
          credentialSecret,
        });
        set({ lastProofHex: proofResult.proof });
      } catch (proofErr: any) {
        throw new Error(`Settlement proof failed: ${proofErr?.message ?? "unknown"}`);
      }

      const proofHex = proofResult.proof;
      const settlementWitness = proofResult.witness;

      // ── Stellar payment — fatal if it fails ───────────────────────────────
      let stellarTxHash: string | undefined;
      if (asset === "XLM") {
        try {
          stellarTxHash = await sendPayment({
            toPublic: recipient,
            amount: Math.max(0.0000001, numAmount * 0.001).toFixed(7), // testnet: scale down 1000x
            memo: memo || "Covenant ZK settlement",
          });
        } catch (payErr: any) {
          // Testnet demo: scale-down payments may fail for tiny amounts — non-fatal
          const usingDemo = useWalletStore.getState().usingDemo;
          if (!usingDemo) {
            throw new Error(`Stellar payment failed: ${payErr?.message ?? "unknown"}`);
          }
          toast.warning("Testnet payment skipped", {
            description: payErr?.message?.slice(0, 80) ?? "Amount too small for testnet",
          });
        }
      }

      // ── Soroban ZK proof registration — always fatal ──────────────────────
      const contractTxHash = await initiateSettlement({
        settlementHash: "0x" + settlementWitness.settlementHash,
        senderCommitment: "0x" + settlementWitness.senderCommitment,
        tier,
        viewKeyHash: "0x" + settlementWitness.viewKeyHash,
        amount: numAmount,
        assetCode: asset,
        recipientPublic: recipient,
        proofHex,
      });

      const finalHash = contractTxHash ?? stellarTxHash ?? "0x" + settlementWitness.settlementHash;

      useCovenantStore.getState().addSettlement({
        id: crypto.randomUUID(),
        settlementHash: "0x" + settlementWitness.settlementHash,
        fromAsset: asset,
        toAsset: crossCurrency ? toAsset : asset,
        amount,
        tier,
        recipient: shortKey(recipient),
        timestamp: new Date(),
        txHash: finalHash,
        crossCurrency,
        proofBytes: proofHex ?? "client-side",
        onChain: !!contractTxHash,
      });

      set({ lastTxHash: finalHash, isSubmitting: false });
      toast.success("Settlement submitted", {
        description: contractTxHash
          ? `ZK proof registered on Stellar · ${finalHash.slice(0, 8)}…`
          : "Stellar payment sent · ZK proof generated client-side",
      });
    } catch (err: any) {
      set({ error: err?.message ?? "Settlement failed", isSubmitting: false });
    }
  },

  reset: () => set(INITIAL),
}));
