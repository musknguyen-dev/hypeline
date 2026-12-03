/**
 * Order book on the client: data hooks, a depth walker for previews, and
 * placing a signed order (with the one-time "enable trading" approval).
 */
import { Buffer } from "buffer";
import { useQuery } from "@tanstack/react-query";
import { PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { createApproveCheckedInstruction } from "@solana/spl-token";
import { BOOK_TAKER_FEE_BPS, newSalt, orderMessage, type Order } from "@hypeline/shared";
import { api, ApiError } from "./api";

export type Outcome = "YES" | "NO";
export type Side = "BUY" | "SELL";

export interface ClobConfig {
  ready: boolean;
  delegate: string;
  takerFeeBps: number;
  ammFeeBps: number;
}
interface RawLevel {
  price: number;
  size: string;
  orders?: number;
}
export interface BookResp {
  marketId: number;
  tradable: boolean;
  book: { yes: { bids: RawLevel[]; asks: RawLevel[] }; no: { bids: RawLevel[]; asks: RawLevel[] } };
  amm: { price: number; yes: { asks: RawLevel[]; bids: RawLevel[] }; no: { asks: RawLevel[]; bids: RawLevel[] } } | null;
  last: { outcome: string; price: number } | null;
  trades: { kind: string; outcome: string; side: string; price: number; size: string; tx: string; ts: number }[];
}
export interface OpenOrder {
  hash: string;
  market_id: number;
  outcome: Outcome;
  side: Side;
  price: number;
  size: string;
  remaining: string;
  expiry: number;
  created_ts: number;
}

const visible = (ms: number) => () => (document.visibilityState === "visible" ? ms : false);

export const useClobConfig = () => useQuery({ queryKey: ["clob-config"], queryFn: () => api<ClobConfig>("/clob/config"), staleTime: 60_000 });

export const useBook = (marketId: number, enabled = true) =>
  useQuery({
    queryKey: ["book", marketId],
    queryFn: () => api<BookResp>(`/clob/markets/${marketId}/book`),
    enabled: enabled && marketId > 0,
    refetchInterval: visible(2000),
  });

export const useMyOrders = (marketId: number | undefined, enabled: boolean) =>
  useQuery({
    queryKey: ["my-orders", marketId ?? "all"],
    queryFn: () => api<OpenOrder[]>(`/clob/me/orders${marketId ? `?marketId=${marketId}` : ""}`),
    enabled,
    refetchInterval: visible(5000),
  });

// ---------------------------------------------------------------- depth

export interface Level {
  price: number; // cents
  book: number; // shares (book incl. merge-able)
  amm: number; // shares the AMM offers at this price
  size: number;
}

const sh = (s: string) => Number(s) / 1e6;

function mergeLevels(parts: { price: number; size: number; src: "book" | "amm" }[], desc: boolean): Level[] {
  const by = new Map<number, Level>();
  for (const p of parts) {
    if (p.size <= 0 || p.price < 1 || p.price > 99) continue;
    const l = by.get(p.price) ?? { price: p.price, book: 0, amm: 0, size: 0 };
    l[p.src] += p.size;
    l.size += p.size;
    by.set(p.price, l);
  }
  return [...by.values()].sort((a, b) => (desc ? b.price - a.price : a.price - b.price));
}

/**
 * Everything a taker can hit for one outcome:
 * - asks: same-outcome asks + AMM
 * - bids: same-outcome bids + the other outcome's asks (merge: a NO ask at q
 *   buys YES at 100 − q) + AMM
 */
export function depth(r: BookResp | undefined, o: Outcome): { asks: Level[]; bids: Level[] } {
  if (!r) return { asks: [], bids: [] };
  const mine = o === "YES" ? r.book.yes : r.book.no;
  const other = o === "YES" ? r.book.no : r.book.yes;
  const amm = r.amm ? (o === "YES" ? r.amm.yes : r.amm.no) : { asks: [], bids: [] };
  const asks = mergeLevels(
    [...mine.asks.map((l) => ({ price: l.price, size: sh(l.size), src: "book" as const })), ...amm.asks.map((l) => ({ price: l.price, size: sh(l.size), src: "amm" as const }))],
    false,
  );
  const bids = mergeLevels(
    [
      ...mine.bids.map((l) => ({ price: l.price, size: sh(l.size), src: "book" as const })),
      ...other.asks.map((l) => ({ price: 100 - l.price, size: sh(l.size), src: "book" as const })),
      ...amm.bids.map((l) => ({ price: l.price, size: sh(l.size), src: "amm" as const })),
    ],
    true,
  );
  return { asks, bids };
}

export interface Fill {
  shares: number;
  usdc: number; // before fees
  fee: number;
  avg: number; // cents per share before fees
  worst: number; // worst price level touched, cents
  complete: boolean;
}

/**
 * Walk the depth like the engine does: buy spends `amount` dollars, sell sells
 * `amount` shares. Book fills pay the 1% taker fee, AMM fills pm-AMM's 2%.
 */
export function walk(levels: Level[], side: Side, amount: number): Fill | null {
  if (amount <= 0 || !levels.length) return null;
  let shares = 0;
  let usdc = 0;
  let fee = 0;
  let worst = 0;
  let left = amount;
  const bookFee = BOOK_TAKER_FEE_BPS / 10_000;
  for (const l of levels) {
    const p = l.price / 100;
    for (const [qty, f] of [
      [l.book, bookFee],
      [l.amm, 0.02],
    ] as const) {
      if (qty <= 0 || left <= 1e-9) continue;
      if (side === "BUY") {
        const cost = p * (1 + f);
        const take = Math.min(qty, left / cost);
        shares += take;
        usdc += take * p;
        fee += take * p * f;
        left -= take * cost;
      } else {
        const take = Math.min(qty, left);
        shares += take;
        usdc += take * p;
        fee += take * p * f;
        left -= take;
      }
      worst = l.price;
    }
    if (left <= 1e-9) break;
  }
  if (shares <= 0) return null;
  return { shares, usdc, fee, avg: (usdc / shares) * 100, worst, complete: left <= 1e-6 };
}

// ---------------------------------------------------------------- place

export interface PlaceInput {
  marketId: number;
  side: Side;
  outcome: Outcome;
  shares: number;
  price: number; // limit, cents
  tif: "GTC" | "IOC" | "FOK";
  postOnly?: boolean;
  expiry: number; // unix seconds
}
export interface PlaceResult {
  hash: string;
  status: "filled" | "partial" | "resting" | "cancelled";
  filled: string;
  rested: string;
  usdc: string;
  fee: string;
  fills: { kind: string; size: string; price: number; ok: boolean; tx: string | null; error: string | null }[];
}

interface Signer {
  address: string | null;
  publicKey: PublicKey | null;
  signMessage: (m: string) => Promise<string>;
  sendTx: (tx: Transaction) => Promise<string>;
}

/** Default USDC allowance so traders don't approve before every order. */
const USDC_ALLOWANCE = 100_000_000n; // 100 mUSDC

export async function placeOrder(acc: Signer, input: PlaceInput, onApprove?: () => void): Promise<PlaceResult> {
  if (!acc.address || !acc.publicKey) throw new Error("Connect a wallet first");
  const { nonce } = await api<{ nonce: number }>("/clob/nonce");
  const order: Order = {
    side: input.side,
    outcome: input.outcome,
    size: BigInt(Math.floor(input.shares * 1e6)),
    price: Math.round(input.price),
    marketId: input.marketId,
    expiry: input.expiry,
    nonce,
    salt: newSalt(),
  };
  const signature = await acc.signMessage(orderMessage(order));
  const body = { ...order, size: order.size.toString(), signature, tif: input.tif, postOnly: !!input.postOnly };
  try {
    return await api<PlaceResult>("/clob/orders", { method: "POST", json: body });
  } catch (e) {
    if (!(e instanceof ApiError) || e.data?.error !== "approval_needed") throw e;
    // one-time: let the keeper settle trades from this token account (capped allowance)
    onApprove?.();
    const d = e.data as { mint: string; mintAddress: string; account: string; delegate: string; required: string };
    const required = BigInt(d.required);
    const amount = d.mint === "USDC" ? (required > USDC_ALLOWANCE ? required : USDC_ALLOWANCE) : required;
    const tx = new Transaction().add(
      createApproveCheckedInstruction(new PublicKey(d.account), new PublicKey(d.mintAddress), new PublicKey(d.delegate), acc.publicKey, amount, 6),
    );
    await acc.sendTx(tx);
    return api<PlaceResult>("/clob/orders", { method: "POST", json: body });
  }
}

export const cancelOrder = (hash: string) => api(`/clob/orders/${hash}`, { method: "DELETE" });

/**
 * Cancel orders. A global cancel-all with the on-chain exchange bumps the
 * wallet's nonce in the program itself (the user signs), so every order signed
 * before can never be filled again, whatever the server does.
 */
export async function cancelAll(marketId?: number, acc?: Pick<Signer, "publicKey" | "sendTx">) {
  if (!marketId && acc?.publicKey) {
    const cfg = await api<ClobConfig & { mode?: string; program?: string | null }>("/clob/config");
    if (cfg.mode === "contract" && cfg.program) {
      const program = new PublicKey(cfg.program);
      const [nonce] = PublicKey.findProgramAddressSync([new TextEncoder().encode("nonce"), acc.publicKey.toBytes()], program);
      await acc.sendTx(
        new Transaction().add(
          new TransactionInstruction({
            programId: program,
            keys: [
              { pubkey: acc.publicKey, isSigner: true, isWritable: true },
              { pubkey: nonce, isSigner: false, isWritable: true },
              { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            ],
            data: Buffer.from([3]),
          }),
        ),
      );
    }
  }
  return api<{ cancelled: number }>("/clob/orders/cancel-all", { method: "POST", json: { marketId } });
}
