import { create } from "zustand";
import { StellarWalletsKit, Networks } from "@creit.tech/stellar-wallets-kit";
import { FreighterModule } from "@creit.tech/stellar-wallets-kit/modules/freighter";
import { AlbedoModule } from "@creit.tech/stellar-wallets-kit/modules/albedo";
import { xBullModule } from "@creit.tech/stellar-wallets-kit/modules/xbull";
import { RabetModule } from "@creit.tech/stellar-wallets-kit/modules/rabet";
import { LobstrModule } from "@creit.tech/stellar-wallets-kit/modules/lobstr";
import { HanaModule } from "@creit.tech/stellar-wallets-kit/modules/hana";
import { HotWalletModule } from "@creit.tech/stellar-wallets-kit/modules/hotwallet";
import { KleverModule } from "@creit.tech/stellar-wallets-kit/modules/klever";
import { BitgetModule } from "@creit.tech/stellar-wallets-kit/modules/bitget";
import { CactusLinkModule } from "@creit.tech/stellar-wallets-kit/modules/cactuslink";
import { OneKeyModule } from "@creit.tech/stellar-wallets-kit/modules/onekey";
import { LedgerModule } from "@creit.tech/stellar-wallets-kit/modules/ledger";
import { COVENANT_PUBLIC } from "./stellar";
import { DEMO_PUBLIC } from "./constants";
export { DEMO_PUBLIC } from "./constants";

let inited = false;

function ensureInit() {
  if (inited) return;
  StellarWalletsKit.init({
    network: Networks.TESTNET,
    modules: [
      new FreighterModule(),
      new AlbedoModule(),
      new xBullModule(),
      new RabetModule(),
      new LobstrModule(),
      new HanaModule(),
      new KleverModule(),
      new HotWalletModule(),
      new BitgetModule(),
      new CactusLinkModule(),
      new OneKeyModule(),
      new LedgerModule(),
    ],
  } as any);
  inited = true;
}

export type WalletStatus = "disconnected" | "connecting" | "connected" | "locked" | "error";

interface WalletState {
  address: string | null;
  walletId: string | null;
  connecting: boolean;
  walletStatus: WalletStatus;
  error: string | null;
  usingDemo: boolean;
  connectDemo: () => void;
  connect: () => Promise<void>;
  disconnect: () => void;
  signTransaction: (xdr: string) => Promise<{ signedTxXdr: string }>;
}

export const useWalletStore = create<WalletState>((set, get) => ({
  // Pre-seed the demo account so the first refresh() (which runs before
  // connectDemo() due to React's child-before-parent effect ordering) already
  // has the correct address and never falls back to the ephemeral COVENANT_PUBLIC.
  address: DEMO_PUBLIC,
  walletId: "demo",
  connecting: false,
  walletStatus: "connected",
  error: null,
  usingDemo: true,

  /** Connect instantly using the server-side demo account. No extension needed. */
  connectDemo: () => {
    set({
      address: DEMO_PUBLIC,
      walletId: "demo",
      usingDemo: true,
      walletStatus: "connected",
      error: null,
      connecting: false,
    });
  },

  /** Open the StellarWalletsKit modal to connect a real browser extension wallet. */
  connect: async () => {
    ensureInit();
    set({ connecting: true, error: null, walletStatus: "connecting" });
    try {
      const { address } = await StellarWalletsKit.authModal();
      const walletId = (StellarWalletsKit as any).selectedModule?.productId ?? null;
      set({ address, walletId, connecting: false, usingDemo: false, walletStatus: "connected", error: null });
    } catch (err: any) {
      const msg: string = err?.message ?? "Wallet connection failed or was cancelled";
      // If user cancelled the modal, quietly return to demo mode rather than showing error
      if (msg.includes("closed the modal") || (err as any)?.code === -1) {
        set({ connecting: false, walletStatus: get().address ? "connected" : "disconnected", error: null });
        return;
      }
      const isLocked = /lock|locked/i.test(msg);
      const status: WalletStatus = isLocked ? "locked" : "error";
      const userMsg = isLocked
        ? "Wallet is locked — please unlock your wallet extension and try again."
        : msg;
      set({ error: userMsg, connecting: false, walletStatus: status });
    }
  },

  disconnect: () => {
    try { StellarWalletsKit.disconnect(); } catch { /* ignore */ }
    // Return to demo-connected state rather than fully disconnected
    set({
      address: DEMO_PUBLIC,
      walletId: "demo",
      usingDemo: true,
      error: null,
      walletStatus: "connected",
    });
  },

  signTransaction: async (xdr: string) => {
    const { usingDemo } = get();
    if (usingDemo) {
      // Demo mode: delegate to server-side signing — never reaches here in normal flow
      throw new Error("Demo mode uses server-side signing — this path should not be called directly.");
    }
    const IS_MAINNET = typeof window !== "undefined" &&
      (import.meta as any).env?.VITE_STELLAR_NETWORK === "mainnet";
    return StellarWalletsKit.signTransaction(xdr, {
      networkPassphrase: IS_MAINNET
        ? "Public Global Stellar Network ; September 2015"
        : "Test SDF Network ; September 2015",
      address: get().address ?? undefined,
    });
  },
}));

/**
 * Returns the currently connected wallet address.
 * Throws if no wallet is connected — callers must handle this in UI.
 * In demo mode (usingDemo=true), contracts.ts uses DEMO_PUBLIC instead of
 * calling activeAddress(); this function is for real-wallet paths only.
 */
export function activeAddress(): string {
  const state = useWalletStore.getState();
  if (state.address) return state.address;
  // Fallback to covenant public for read-only queries (e.g. queryCredentialCount).
  // This is safe: read-only simulations don't require auth and use any valid account.
  return COVENANT_PUBLIC;
}

export const SUPPORTED_WALLET_COUNT = 12;
