import { create } from "zustand";
import {
  StellarAccount,
  StellarTransaction,
  NetworkStats,
  fetchAccount,
  fetchTransactions,
  fetchNetworkStats,
  fetchOperations,
  getDemoPubKey,
} from "./stellar";
import { useWalletStore } from "./walletStore";

export interface CredentialRecord {
  id: string;
  nullifier: string;
  addressCommitment: string;
  viewKeyHash: string;
  tier: number;
  issuedAt: Date;
  expiresAt: Date;
  kycProvider: string;
  riskScore: number;
  txHash?: string;
  proofBytes: string;
  proofSizeBytes: number;
  circuitConstraints: number;
  onChain?: boolean;
  backupExported?: boolean;
}

export interface SettlementRecord {
  id: string;
  settlementHash: string;
  fromAsset: string;
  toAsset: string;
  amount: string;
  tier: number;
  recipient: string;
  timestamp: Date;
  txHash?: string;
  crossCurrency: boolean;
  proofBytes: string;
  ledger?: number;
  gasUsed?: number;
  gasXlm?: string;
  gasUsd?: string;
  onChain?: boolean;
}

export interface AuditLogEntry {
  id: string;
  settlementId: string;
  viewKey: string;
  regulatorId: string;
  timestamp: Date;
  jurisdiction: string;
  accessLogged: boolean;
}

export interface ASPDeposit {
  id: string;
  commitmentHash: string;
  asset: string;
  amountBand: string;
  privacySetSize: number;
  timestamp: Date;
  travelRuleRequired: boolean;
  travelRuleCompleted: boolean;
  vasp: string;
}

export interface ASPWithdrawal {
  id: string;
  depositId: string;
  membershipProof: string;
  asset: string;
  amountBand: string;
  timestamp: Date;
  recipientVasp: string;
  travelRuleExchange: boolean;
  privacySetSize: number;
}

interface CovenantState {
  account: StellarAccount | null;
  transactions: StellarTransaction[];
  operations: any[];
  networkStats: NetworkStats | null;
  loading: boolean;
  error: string | null;
  lastRefresh: Date | null;
  walletConnected: boolean;

  credentials: CredentialRecord[];
  settlements: SettlementRecord[];
  auditLog: AuditLogEntry[];
  aspDeposits: ASPDeposit[];
  aspWithdrawals: ASPWithdrawal[];

  totalProofsGenerated: number;
  totalProofBytes: number;

  // Shielded (private) balance is a ZK circuit witness — never stored on-chain
  // in plaintext by design. This tracks the sum of amounts this browser session
  // has actually shielded via Treasury "Make Private", so the dashboard shows a
  // real running total instead of a fabricated formula.
  shieldedBalance: number;

  setWalletConnected: (v: boolean) => void;
  refresh: () => Promise<void>;
  addCredential: (c: CredentialRecord) => void;
  updateCredential: (id: string, updates: Partial<CredentialRecord>) => void;
  addSettlement: (s: SettlementRecord) => void;
  addAuditEntry: (a: AuditLogEntry) => void;
  addASPDeposit: (d: ASPDeposit) => void;
  addASPWithdrawal: (w: ASPWithdrawal) => void;
  addShieldedAmount: (amount: number) => void;
}

export const useCovenantStore = create<CovenantState>((set, get) => ({
  account: null,
  transactions: [],
  operations: [],
  networkStats: null,
  loading: false,
  error: null,
  lastRefresh: null,
  walletConnected: false,
  credentials: [],
  settlements: [],
  auditLog: [],
  aspDeposits: [],
  aspWithdrawals: [],
  totalProofsGenerated: 0,
  totalProofBytes: 0,
  shieldedBalance: 0,

  setWalletConnected: (v) => set({ walletConnected: v }),

  addShieldedAmount: (amount) =>
    set((s) => ({ shieldedBalance: s.shieldedBalance + amount })),

  refresh: async () => {
    set({ loading: true, error: null });
    try {
      // Resolve the account to actually query: the connected wallet address if
      // present, otherwise the real server-held demo account public key.
      // COVENANT_KEYPAIR (COVENANT_PUBLIC) is an ephemeral random key with no
      // on-chain presence — it must never be used to load account state.
      const walletAddress = useWalletStore.getState().address;
      const queryAddress = walletAddress ?? (await getDemoPubKey());
      const [account, transactions, networkStats, operations] = await Promise.all([
        fetchAccount(queryAddress),
        fetchTransactions(queryAddress, 20),
        fetchNetworkStats(),
        fetchOperations(queryAddress, 30),
      ]);
      set({
        account,
        transactions,
        networkStats,
        operations,
        loading: false,
        lastRefresh: new Date(),
      });
    } catch (err: any) {
      set({ error: err.message || "Failed to load Stellar data", loading: false });
    }
  },

  addCredential: (c) =>
    set((s) => ({
      credentials: [c, ...s.credentials],
      totalProofsGenerated: s.totalProofsGenerated + 1,
      totalProofBytes: s.totalProofBytes + c.proofSizeBytes,
    })),

  updateCredential: (id, updates) =>
    set((s) => ({
      credentials: s.credentials.map((c) => (c.id === id ? { ...c, ...updates } : c)),
    })),

  addSettlement: (s) =>
    set((st) => ({
      settlements: [s, ...st.settlements],
      totalProofsGenerated: st.totalProofsGenerated + 1,
      totalProofBytes: st.totalProofBytes + 256,
    })),

  addAuditEntry: (a) =>
    set((s) => ({ auditLog: [a, ...s.auditLog] })),

  addASPDeposit: (d) =>
    set((s) => ({ aspDeposits: [d, ...s.aspDeposits] })),

  addASPWithdrawal: (w) =>
    set((s) => ({ aspWithdrawals: [w, ...s.aspWithdrawals] })),
}));
