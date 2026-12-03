/**
 * pm-AMM quotes on the server: exact swap maths (port of the vendored
 * apps/web/src/vendor/pm-amm-helpers.ts), the price ladder the matching engine
 * routes against, and the "AMM levels" shown in the order book so a new market
 * has depth from its first second (the pool seeded at creation).
 */
import { createRequire } from "node:module";
import type { MarketAccount } from "@pm-amm/sdk";
import { fetchMarkets } from "../chain";

const require = createRequire(import.meta.url);
const math = require("@pm-amm/sdk/math") as typeof import("@pm-amm/sdk/math");

const FEE_BPS = 200;
const Z_CLAMP = 5.9;
type Dir = "usdcToYes" | "usdcToNo" | "yesToUsdc" | "noToUsdc";

interface State {
  x: number;
  y: number;
  lEff: number;
  price: number;
  expired: boolean;
  resolved: boolean;
}

const nowSecs = () => Math.floor(Date.now() / 1000);

export function marketState(m: MarketAccount, now = nowSecs()): State {
  const endTs = m.endTs.toNumber();
  const resolved = m.resolved || m.winningSide === 1 || m.winningSide === 2;
  const lZero = math.i80f48ToNumber(m.lZero);
  const lEff = lZero * Math.sqrt(Math.max(endTs - now, 1));
  const lLast = lZero * Math.sqrt(Math.max(endTs - m.lastAccrualTs.toNumber(), 1));
  const scale = lLast > 0 ? lEff / lLast : 0;
  const x = math.i80f48ToNumber(m.reserveYes) * scale;
  const y = math.i80f48ToNumber(m.reserveNo) * scale;
  const price = resolved ? (m.winningSide === 1 ? 1 : 0) : lEff > 0 ? math.capitalPhi((y - x) / lEff) : 0.5;
  return { x, y, lEff, price, expired: Math.max(endTs - now, 0) === 0, resolved };
}

// ---- the pm-AMM curve, verbatim from apps/web/src/vendor/pm-amm-helpers.ts ----
// x = L(uΦ(u)+φ(u)−u), y = L(uΦ(u)+φ(u)), u = (y−x)/L
const base = (u: number) => u * math.capitalPhi(u) + math.phi(u);
function solveU(f: (u: number) => number, target: number, increasing: boolean): number {
  let lo = -40;
  let hi = 40;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const v = f(mid);
    if (increasing ? v < target : v > target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
const xFromY = (y: number, L: number) => y - L * solveU(base, y / L, true);
const yFromX = (x: number, L: number) => {
  const u = solveU((v) => base(v) - v, x / L, false);
  return x + u * L;
};

/** Gross curve output for `dIn` (raw units, after the input fee). */
function curveOut(s: State, dir: Dir, dIn: number): number {
  const { x, y, lEff: L } = s;
  const clampZ = (z: number) => Math.max(-Z_CLAMP, Math.min(Z_CLAMP, z));
  switch (dir) {
    case "usdcToYes":
      return dIn + (x - xFromY(y + dIn, L));
    case "usdcToNo":
      return dIn + (y - yFromX(x + dIn, L));
    case "yesToUsdc":
      return y - L * base(clampZ((y - x - dIn) / L));
    case "noToUsdc": {
      const z = clampZ((y - x + dIn) / L);
      return x - L * (base(z) - z);
    }
  }
}

export function quote(m: MarketAccount, dir: Dir, amountIn: number, now = nowSecs()) {
  const s = marketState(m, now);
  if (s.resolved || s.expired) return null;
  const usdcIn = dir === "usdcToYes" || dir === "usdcToNo";
  const feeIn = usdcIn ? Math.floor((amountIn * FEE_BPS) / 10_000) : 0;
  const gross = Math.max(Math.floor(curveOut(s, dir, amountIn - feeIn)), 0);
  const feeOut = usdcIn ? 0 : Math.floor((gross * FEE_BPS) / 10_000);
  return { out: gross - feeOut, fee: feeIn + feeOut };
}

/** Smallest USDC input that buys at least `shares` (raw) of `outcome`. */
export function usdcForShares(m: MarketAccount, outcome: "YES" | "NO", shares: number) {
  const dir: Dir = outcome === "YES" ? "usdcToYes" : "usdcToNo";
  let lo = 1;
  let hi = Math.max(shares * 2, 2_000_000);
  while ((quote(m, dir, hi)?.out ?? 0) < shares) {
    hi *= 2;
    if (hi > 1e15) return null;
  }
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if ((quote(m, dir, mid)?.out ?? 0) >= shares) hi = mid;
    else lo = mid;
  }
  return hi;
}

export interface Rung {
  price: number; // cents, before fees
  effBps: number; // per share incl. fee (cost for buyers / proceeds for sellers), 1/10_000 USDC
  size: string; // raw shares
}

const GRID = Array.from({ length: 36 }, (_, i) => Math.round(250_000 * 1.32 ** i)); // $0.25 … ~$4.6k / shares

/**
 * The AMM as a stack of price levels for one outcome and side.
 * - buy:  what a buyer pays per share, rung by rung, as size grows
 * - sell: what a seller receives per share
 */
export function ladder(m: MarketAccount, outcome: "YES" | "NO", side: "BUY" | "SELL"): Rung[] {
  const rungs: Rung[] = [];
  let prevIn = 0;
  let prevOut = 0;
  for (const amt of GRID) {
    const dir: Dir = side === "BUY" ? (outcome === "YES" ? "usdcToYes" : "usdcToNo") : outcome === "YES" ? "yesToUsdc" : "noToUsdc";
    const q = quote(m, dir, amt);
    if (!q || q.out <= 0) break;
    const dIn = amt - prevIn;
    const dOut = q.out - prevOut;
    prevIn = amt;
    prevOut = q.out;
    if (dIn <= 0 || dOut <= 0) continue;
    if (side === "BUY") {
      const eff = (dIn / dOut) * 10_000; // USDC per share, fee included
      const pre = Math.ceil((eff * (1 - FEE_BPS / 10_000)) / 100);
      if (pre > 99) break;
      rungs.push({ price: Math.max(1, pre), effBps: Math.ceil(eff), size: String(Math.floor(dOut)) });
    } else {
      const eff = (dOut / dIn) * 10_000;
      const pre = Math.floor(eff / (1 - FEE_BPS / 10_000) / 100);
      if (pre < 1) break;
      rungs.push({ price: Math.min(99, pre), effBps: Math.floor(eff), size: String(Math.floor(dIn)) });
    }
  }
  return rungs;
}

/** AMM depth shown in the book: rungs merged by price. */
export function ammDepth(m: MarketAccount) {
  const merge = (rs: Rung[]) => {
    const by = new Map<number, bigint>();
    for (const r of rs) by.set(r.price, (by.get(r.price) ?? 0n) + BigInt(r.size));
    return [...by.entries()].map(([price, size]) => ({ price, size: size.toString() }));
  };
  return {
    price: marketState(m).price,
    yes: { asks: merge(ladder(m, "YES", "BUY")), bids: merge(ladder(m, "YES", "SELL")) },
    no: { asks: merge(ladder(m, "NO", "BUY")), bids: merge(ladder(m, "NO", "SELL")) },
  };
}

const accountCache = new Map<string, { at: number; acct: MarketAccount | null }>();
/** pm-AMM market account, cached ~3 s (the public RPC is rate-limited). */
export async function marketAccount(pda: string, maxAgeMs = 3000) {
  const c = accountCache.get(pda);
  if (c && Date.now() - c.at < maxAgeMs) return c.acct;
  const [acct] = await fetchMarkets([pda]);
  accountCache.set(pda, { at: Date.now(), acct });
  return acct;
}
export const invalidateAccount = (pda: string) => accountCache.delete(pda);
