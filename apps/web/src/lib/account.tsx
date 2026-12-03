/**
 * One account abstraction over two kinds of wallets:
 *  - "wallet": Phantom / Solflare / any Wallet-Standard wallet (wallet-adapter)
 *  - "burner": a guest wallet created in the browser and funded by the faucet
 * Both give a signing pm-AMM client, balances, and Sign-In With Solana.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import type { PmAmmClient } from "@pm-amm/sdk";
import nacl from "tweetnacl";
import bs58 from "bs58";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import i18n from "../i18n";
import type { UserDTO } from "@hypeline/shared";
import { api, useMe } from "./api";
import { connection, makeClient, type SignerWallet } from "./solana";
import {
  ensureFunded,
  exportBurner as exportBurnerKey,
  fundBurner,
  getBalances,
  importBurner as importBurnerKey,
  keypairWallet,
  loadOrCreateBurner,
  resetBurner as resetBurnerKey,
  type Balances,
} from "../vendor/burner";

const BURNER_KEY = "hypeline-burner";
const KIND_KEY = "hl-account-kind";

export type AccountKind = "wallet" | "burner";
export type AccountStatus = "idle" | "connecting" | "funding" | "ready" | "error";

interface Ctx {
  kind: AccountKind | null;
  publicKey: PublicKey | null;
  address: string | null;
  client: PmAmmClient | null;
  status: AccountStatus;
  error: string | null;
  balances: Balances | null;
  refreshBalances: () => Promise<void>;
  user: UserDTO | null;
  signedIn: boolean;
  signingIn: boolean;
  signIn: () => Promise<boolean>;
  connectOpen: boolean;
  openConnect: () => void;
  closeConnect: () => void;
  useGuest: () => void;
  disconnect: () => Promise<void>;
  sendTx: (tx: Transaction) => Promise<string>;
  requestFunds: () => Promise<{ ok: boolean; reason?: string }>;
  exportGuestKey: () => string | null;
  importGuestKey: (secret: string) => void;
  resetGuest: () => void;
  /** Resolves with true once signed in (opens the connect dialog if needed). */
  ensureSignedIn: () => Promise<boolean>;
  /** Sign a UTF-8 message with the active wallet (guests sign silently). Returns base58. */
  signMessage: (message: string) => Promise<string>;
}

const AccountCtx = createContext<Ctx | null>(null);

export function AccountProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const adapter = useWallet();
  const me = useMe();
  const [kind, setKind] = useState<AccountKind | null>(() => (localStorage.getItem(KIND_KEY) as AccountKind) || null);
  const [burner, setBurner] = useState<Keypair | null>(() => (localStorage.getItem(KIND_KEY) === "burner" ? loadOrCreateBurner(BURNER_KEY) : null));
  const [status, setStatus] = useState<AccountStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [balances, setBalances] = useState<Balances | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const pendingSignIn = useRef<((ok: boolean) => void) | null>(null);

  // ---- active signer -------------------------------------------------------
  const signer: SignerWallet | null = useMemo(() => {
    if (kind === "burner" && burner) return keypairWallet(burner) as unknown as SignerWallet;
    if (kind === "wallet" && adapter.publicKey && adapter.signTransaction && adapter.signAllTransactions)
      return {
        publicKey: adapter.publicKey,
        signTransaction: adapter.signTransaction,
        signAllTransactions: adapter.signAllTransactions,
      } as SignerWallet;
    return null;
  }, [kind, burner, adapter.publicKey, adapter.signTransaction, adapter.signAllTransactions]);

  const publicKey = signer?.publicKey ?? null;
  const address = publicKey?.toBase58() ?? null;
  const made = useMemo(() => (signer ? makeClient(signer) : null), [signer]);

  // adapter connected → becomes the active account
  useEffect(() => {
    if (adapter.connected && adapter.publicKey && kind !== "wallet") {
      setKind("wallet");
      localStorage.setItem(KIND_KEY, "wallet");
      setBurner(null);
    }
  }, [adapter.connected, adapter.publicKey, kind]);

  const refreshBalances = useCallback(async () => {
    if (!publicKey) return setBalances(null);
    try {
      setBalances(await getBalances(connection, publicKey));
    } catch {
      /* rate limited: keep the last value */
    }
  }, [publicKey]);

  // burner: create + fund on first use
  useEffect(() => {
    if (kind !== "burner" || !burner) return;
    let cancelled = false;
    (async () => {
      setStatus("funding");
      const { balances: b, fund } = await ensureFunded(connection, burner.publicKey);
      if (cancelled) return;
      setBalances(b);
      if (fund && !fund.funded && b.usdc < 1) {
        setError(fund.reason);
        setStatus("error");
      } else {
        setError(null);
        setStatus("ready");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [kind, burner]);

  useEffect(() => {
    if (kind === "wallet") {
      setStatus(adapter.connected ? "ready" : adapter.connecting ? "connecting" : "idle");
      void refreshBalances();
    }
  }, [kind, adapter.connected, adapter.connecting, refreshBalances]);

  useEffect(() => {
    if (!publicKey) return;
    const id = setInterval(() => document.visibilityState === "visible" && void refreshBalances(), 30_000);
    return () => clearInterval(id);
  }, [publicKey, refreshBalances]);

  // ---- sign-in with Solana -------------------------------------------------
  const user = me.data && address && me.data.wallet === address ? me.data : null;

  const signMessage = useCallback(
    async (message: string): Promise<string> => {
      const bytes = new TextEncoder().encode(message);
      if (kind === "burner" && burner) return bs58.encode(nacl.sign.detached(bytes, burner.secretKey));
      if (!adapter.signMessage) throw new Error("This wallet cannot sign messages");
      return bs58.encode(await adapter.signMessage(bytes));
    },
    [kind, burner, adapter],
  );

  const signIn = useCallback(async () => {
    if (!address) return false;
    setSigningIn(true);
    try {
      const { message } = await api<{ message: string }>(`/auth/nonce?wallet=${address}`);
      const signature = await signMessage(message);
      const u = await api<UserDTO>("/auth/verify", { method: "POST", json: { wallet: address, message, signature } });
      qc.setQueryData(["me"], u);
      return true;
    } catch (e) {
      // say why (wallet refused, wrong network, server error…) instead of a generic "sign in" toast
      const msg = e instanceof Error ? e.message : String(e);
      if (!/reject|cancel|denied|declined/i.test(msg)) toast.error(`${i18n.t("account.signInError")}: ${msg}`);
      console.warn("[account] sign-in failed", e);
      return false;
    } finally {
      setSigningIn(false);
    }
  }, [address, signMessage, qc]);

  // auto sign-in once the account is ready (burner: silent; wallet: one prompt)
  const autoTried = useRef<string | null>(null);
  useEffect(() => {
    if (!address || me.isLoading || user || signingIn) return;
    if (kind === "wallet" && !adapter.connected) return;
    if (autoTried.current === address) return;
    autoTried.current = address;
    void signIn().then((ok) => {
      pendingSignIn.current?.(ok);
      pendingSignIn.current = null;
    });
  }, [address, me.isLoading, user, signingIn, kind, adapter.connected, signIn]);

  useEffect(() => {
    if (user && pendingSignIn.current) {
      pendingSignIn.current(true);
      pendingSignIn.current = null;
    }
  }, [user]);

  const ensureSignedIn = useCallback(async () => {
    if (user) return true;
    if (address) return signIn();
    setConnectOpen(true);
    return new Promise<boolean>((resolve) => {
      pendingSignIn.current = resolve;
    });
  }, [user, address, signIn]);

  // ---- actions -------------------------------------------------------------
  const useGuest = useCallback(() => {
    if (adapter.connected) void adapter.disconnect();
    const kp = loadOrCreateBurner(BURNER_KEY);
    localStorage.setItem(KIND_KEY, "burner");
    setBurner(kp);
    setKind("burner");
    setConnectOpen(false);
  }, [adapter]);

  const disconnect = useCallback(async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    qc.setQueryData(["me"], null);
    if (adapter.connected) await adapter.disconnect().catch(() => {});
    localStorage.removeItem(KIND_KEY);
    autoTried.current = null;
    setKind(null);
    setBurner(null);
    setBalances(null);
    setStatus("idle");
  }, [adapter, qc]);

  const sendTx = useCallback(
    async (tx: Transaction) => {
      if (!made) throw new Error("No wallet connected");
      const sig = await made.provider.sendAndConfirm(tx, []);
      void refreshBalances();
      return sig;
    },
    [made, refreshBalances],
  );

  /** Keeper-sponsored devnet SOL for fees (the faucet only drips mUSDC). */
  const sponsorGas = useCallback(async () => {
    try {
      await api("/gas", { method: "POST" });
      return true;
    } catch {
      return false;
    }
  }, []);

  const requestFunds = useCallback(async () => {
    if (!publicKey) return { ok: false, reason: "no wallet" };
    // the public pm-AMM faucet first; when it refuses or is down, Hypeline's own daily drip
    const r = await fundBurner(connection, publicKey);
    let ok = r.funded;
    let reason = r.funded ? undefined : r.reason;
    if (!ok && user) {
      try {
        await api("/deposit/free", { method: "POST" });
        ok = true;
      } catch (e) {
        reason = e instanceof Error ? e.message : String(e);
      }
    }
    if (user) await sponsorGas();
    await refreshBalances();
    return ok ? { ok: true } : { ok: false, reason };
  }, [publicKey, refreshBalances, sponsorGas, user]);

  // once signed in with little SOL, ask the keeper to sponsor gas
  const gasTried = useRef<string | null>(null);
  useEffect(() => {
    if (!user || !balances || balances.sol >= 0.005 || gasTried.current === user.wallet) return;
    gasTried.current = user.wallet;
    void sponsorGas().then((ok) => {
      if (ok) void refreshBalances();
    });
  }, [user, balances, sponsorGas, refreshBalances]);

  const value: Ctx = {
    kind: signer ? kind : null,
    publicKey,
    address,
    client: made?.client ?? null,
    status: signer ? status : kind === "wallet" && adapter.connecting ? "connecting" : "idle",
    error,
    balances,
    refreshBalances,
    user,
    signedIn: !!user,
    signingIn,
    signIn,
    connectOpen,
    openConnect: () => setConnectOpen(true),
    closeConnect: () => {
      setConnectOpen(false);
      if (!address) {
        pendingSignIn.current?.(false);
        pendingSignIn.current = null;
      }
    },
    useGuest,
    disconnect,
    sendTx,
    signMessage,
    requestFunds,
    exportGuestKey: () => exportBurnerKey(BURNER_KEY),
    importGuestKey: (secret) => {
      const kp = importBurnerKey(secret, BURNER_KEY);
      localStorage.setItem(KIND_KEY, "burner");
      autoTried.current = null;
      setBurner(kp);
      setKind("burner");
    },
    resetGuest: () => {
      resetBurnerKey(BURNER_KEY);
      autoTried.current = null;
      setBurner(loadOrCreateBurner(BURNER_KEY));
    },
    ensureSignedIn,
  };
  return <AccountCtx.Provider value={value}>{children}</AccountCtx.Provider>;
}

export function useAccount() {
  const c = useContext(AccountCtx);
  if (!c) throw new Error("useAccount outside AccountProvider");
  return c;
}
