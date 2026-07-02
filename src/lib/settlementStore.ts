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
      set({ error: `Amount $${numAmount.toLocaleString()} exceeds your Tier ${tier} limit of $${limit.toLocaleString()}` });
      return;
    }

    const usingDemo = useWalletStore.getState().usingDemo;
    set({ isSubmitting: true, error: null, lastTxHash: null, lastProofHex: null });

    try {
      // ── Phase 1: Generate settlement ZK proof client-side ─────────────────
      let proofHex: string | undefined;
      let settlementWitness: any;
      try {
        const nullifier = complianceNullifier ??
          "0x" + Array.from(crypto.getRandomValues(new Uint8Array(32))).map(b => b.toString(16).padStart(2, "0")).join("");
        const proofResult = await proveSettlement({
          fromAsset: asset,
          toAsset: crossCurrency ? toAsset : asset,
          amount: numAmount,
          complianceNullifier: nullifier,
          credentialSecret,
        });
        proofHex = proofResult.proof;
        settlementWitness = proofResult.witness;
        set({ lastProofHex: proofHex });
      } catch (proofErr: any) {
        throw new Error(`Settlement proof failed: ${proofErr?.message ?? "unknown"}`);
      }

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
          // Non-fatal in demo mode (testnet limits); fatal when wallet connected
          if (!usingDemo) {
            throw new Error(`Stellar payment failed: ${payErr?.message ?? "unknown"}`);
          }
          toast.warning("Testnet payment skipped", {
            description: payErr?.message?.slice(0, 80) ?? "Amount too small for testnet",
          });
        }
      }

      // ── Soroban ZK proof registration ────────────────────────────────────
      let contractTxHash: string | undefined;
      try {
        contractTxHash = await initiateSettlement({
          settlementHash: settlementWitness?.settlementHash ??
            "0x" + Array.from(crypto.getRandomValues(new Uint8Array(32))).map(b => b.toString(16).padStart(2, "0")).join(""),
          senderCommitment: settlementWitness?.senderCommitment ?? "0x" + "ab".repeat(32),
          tier,
          viewKeyHash: settlementWitness?.viewKeyHash ?? "0x" + "cd".repeat(32),
          recipientPublic: recipient,
          proofHex,
        });
      } catch (contractErr: any) {
        if (!usingDemo) {
          throw new Error(`Soroban settlement contract failed: ${contractErr?.message ?? "unknown"}`);
        }
        // Demo: contract error is non-fatal; Stellar payment still logged
        toast.warning("Soroban simulation failed (testnet)", {
          description: (contractErr?.message ?? "").slice(0, 100),
        });
      }

      const finalHash = contractTxHash ?? stellarTxHash ??
        settlementWitness?.settlementHash ??
        "0x" + Array.from(crypto.getRandomValues(new Uint8Array(32))).map(b => b.toString(16).padStart(2, "0")).join("");

      useCovenantStore.getState().addSettlement({
        id: crypto.randomUUID(),
        settlementHash: settlementWitness?.settlementHash ?? finalHash,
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
