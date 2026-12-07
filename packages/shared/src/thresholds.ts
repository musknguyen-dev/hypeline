import { RULES } from "./constants";
import type { MarketType } from "./types";

const NICE = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 8];

/** Smallest "nice" number (1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 8 × 10^k) ≥ n. */
export function niceCeil(n: number): number {
  if (n <= 0) return 0;
  const exp = Math.floor(Math.log10(n));
  for (let e = exp; e <= exp + 1; e++) {
    const p = 10 ** e;
    for (const m of NICE) if (m * p >= n - 1e-9) return Math.round(m * p);
  }
  return Math.round(10 ** (exp + 1));
}

/**
 * The YouTube API rounds public subscriber counts to 3 significant figures,
 * so a subscriber threshold must itself be representable at 3 s.f.
 */
export function roundSubs(n: number): number {
  if (n < 1000) return Math.ceil(n);
  const p = 10 ** (Math.floor(Math.log10(n)) - 2);
  return Math.ceil(n / p - 1e-9) * p;
}

/** X follower targets: rounded UP to 4 significant figures (4,208,734 → 4,209,000). */
export function roundFollowers(n: number): number {
  if (n < 10_000) return Math.ceil(n);
  const p = 10 ** (Math.floor(Math.log10(n)) - 3);
  return Math.ceil(n / p - 1e-9) * p;
}

export function normalizeThreshold(type: MarketType, n: number): number {
  return type === "channel_subs" ? roundSubs(n) : type === "x_followers" ? roundFollowers(n) : Math.ceil(n);
}

/**
 * Lowest target a market may be listed at. Most counters must grow ≥ 10%, but a
 * big X account adds ~0.1% a week, so a follower target only has to be a real
 * step up: ≥ 0.1% and ≥ 100 followers above the current count.
 */
export function minThresholdFor(type: MarketType, current: number): number {
  if (type === "x_followers") return normalizeThreshold(type, Math.max(current * 1.001, current + 100));
  return normalizeThreshold(type, Math.ceil(current * RULES.minThresholdMultiple));
}
