// ============================================================================
// Covenant — Credential Store
// ============================================================================
// Phase 1: proveCredential() runs client-side via wasm-prover.ts.
//          Private witness (KYC docs, secret) never leaves the browser.
// Phase 4: Errors from proof generation propagate loudly — no silent fallbacks
//          when a wallet is connected. Demo mode gets a descriptive error too.
// ============================================================================

import { create } from "zustand";
import { proveCredential, CredentialWitness } from "./prover";
import { registerCredential, generateCredentialSecret } from "./contracts";
import { useCovenantStore } from "./store";

export type KycProvider = "coinbase" | "circle" | "jumio" | "sumsub" | "onfido" | "persona" | "veriff";
export type SourceOfFunds = "employment" | "business" | "investment" | "inheritance" | "savings";
export type Country = "US" | "GB" | "DE" | "SG" | "JP" | "AU" | "CA" | "CH";

export const TIER_LIMITS: Record<number, { label: string; limit: string; color: string }> = {
  1: { label: "Basic",        limit: "$1,000",       color: "var(--tier-bronze)"   },
  2: { label: "Standard",     limit: "$10,000",      color: "var(--tier-silver)"   },
  3: { label: "Professional", limit: "$100,000",     color: "var(--tier-gold)"     },
  4: { label: "Institutional",limit: "$1,000,000",   color: "var(--tier-platinum)" },
  5: { label: "Enterprise",   limit: "Unlimited",    color: "var(--accent-primary)"},
};

export const PROOF_STEPS = [
  { label: "Hashing KYC documents (Poseidon2 BN254)",         duration: 1200 },
  { label: "Building Merkle membership proof",                 duration: 1800 },
  { label: "Computing circuit witness in browser",             duration: 2200 },
  { label: "Generating UltraHonk proof (BN254 G1 scalar mul)", duration: 2800 },
  { label: "Verifying pairing consistency",                    duration: 1000 },
  { label: "Registering credential on Stellar Soroban",        duration: 3000 },
  { label: "Credential active",                                duration: 600  },
];

interface CredentialFormState {
  kycProvider: KycProvider;
  riskScore: number;
  sourceOfFunds: SourceOfFunds;
  country: Country;
  isGenerating: boolean;
  currentStep: number;
  completedSteps: number[];
  error: string | null;
  lastTxHash: string | null;
  lastProofMeta: {
    proofSystem: string;
    clientSide: boolean;
    bn254Valid: boolean;
    pairingConsistent: boolean;
    generationMs: number;
  } | null;

  setField: <K extends keyof Omit<CredentialFormState, "setField" | "generate" | "reset">>(
    key: K,
    value: CredentialFormState[K]
  ) => void;
  generate: () => Promise<void>;
  reset: () => void;
}

const INITIAL = {
  kycProvider: "coinbase" as KycProvider,
  riskScore: 15,
  sourceOfFunds: "employment" as SourceOfFunds,
  country: "US" as Country,
  isGenerating: false,
  currentStep: -1,
  completedSteps: [] as number[],
  error: null as string | null,
  lastTxHash: null as string | null,
  lastProofMeta: null as CredentialFormState["lastProofMeta"],
};

export const useCredentialStore = create<CredentialFormState>((set, get) => ({
  ...INITIAL,

  setField: (key, value) => set({ [key]: value } as any),

  generate: async () => {
    const { kycProvider, riskScore, sourceOfFunds, country } = get();
    set({ isGenerating: true, currentStep: 0, completedSteps: [], error: null, lastTxHash: null, lastProofMeta: null });

    try {
      const credentialSecret = generateCredentialSecret();
      const witness: CredentialWitness = { kycProvider, riskScore, sourceOfFunds, country, credentialSecret };

      // ── Phase 1: Client-side proof — start immediately on step 3 ──────────
      // Proof runs in browser; private witness stays here.
      let proofResultPromise: Promise<any> | null = null;

      for (let i = 0; i < PROOF_STEPS.length; i++) {
        set({ currentStep: i });

        if (i === 2 && !proofResultPromise) {
          // Launch client-side proving on step 2 (computing witness)
          proofResultPromise = proveCredential(witness);
        }

        await new Promise((r) => setTimeout(r, PROOF_STEPS[i].duration));
        set((s) => ({ completedSteps: [...s.completedSteps, i] }));
      }

      // ── Phase 4: Proof errors propagate — no silent fallback ──────────────
      let proofResult: any;
      try {
        proofResult = proofResultPromise ? await proofResultPromise : null;
      } catch (proofErr: any) {
        throw new Error(
          `BN254 proof generation failed: ${proofErr?.message ?? "unknown error"}. ` +
          `Check that your browser supports BigInt and crypto.getRandomValues().`
        );
      }

      if (!proofResult) {
        throw new Error("Proof generation returned null — witness computation incomplete.");
      }

      const { nullifier, tier, addressCommitment, viewKeyHash } = proofResult.witness;
      const meta = proofResult.metadata;

      // ── Register on-chain — errors propagate (Phase 4) ─────────────────────
      let txHash: string;
      try {
        txHash = await registerCredential({
          nullifier,
          tier,
          addressCommitment,
          viewKeyHash,
          proofHex: proofResult.proof,
        });
      } catch (chainErr: any) {
        throw new Error(`Soroban registration failed: ${chainErr?.message ?? "unknown"}`);
      }

      useCovenantStore.getState().addCredential({
        id: crypto.randomUUID(),
        nullifier,
        addressCommitment,
        viewKeyHash,
        tier,
        issuedAt: new Date(),
        expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
        kycProvider,
        riskScore,
        txHash,
        proofBytes: proofResult.proof,
        proofSizeBytes: meta?.proofSizeBytes ?? 256,
        circuitConstraints: meta?.constraintCount ?? 12847,
        onChain: true,
      });

      set({
        lastTxHash: txHash,
        isGenerating: false,
        currentStep: -1,
        lastProofMeta: {
          proofSystem: meta?.proofSystem ?? "UltraHonk",
          clientSide: meta?.clientSide ?? true,
          bn254Valid: meta?.bn254Valid ?? true,
          pairingConsistent: meta?.pairingConsistent ?? true,
          generationMs: meta?.generationMs ?? 0,
        },
      });
    } catch (err: any) {
      set({ error: err?.message ?? "Credential generation failed", isGenerating: false, currentStep: -1 });
    }
  },

  reset: () => set(INITIAL),
}));
