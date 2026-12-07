import { RULES } from "./constants";
import type { MarketType } from "./types";
import { minThresholdFor, niceCeil, roundFollowers, roundSubs } from "./thresholds";
import { isVideoGrowth, isXPost } from "./market-types";

/** Standard normal CDF (Abramowitz–Stegun 7.1.26, |err| < 1.5e-7). */
export function normCdf(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly =
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
  const erf = 1 - poly * Math.exp(-x * x);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

export interface GrowthInput {
  type: MarketType;
  current: number;
  /** Observed growth per day (views/day or subs/day). */
  perDay: number;
  /** Age of the video / channel in days (velocity decays with age for videos). */
  ageDays: number;
}

/**
 * Expected value at horizon. Video views decay roughly as a power law of age
 * (most views come early); channel subscribers grow ~linearly short-term.
 */
export function expectedAt(g: GrowthInput, horizonDays: number): number {
  const perDay = Math.max(g.perDay, 0);
  if (isVideoGrowth(g.type)) {
    // X posts burn out within hours (most engagement lands on day one); videos keep a long tail
    const a = Math.max(g.ageDays, isXPost(g.type) ? 0.02 : 0.25);
    const k = isXPost(g.type) ? 0.85 : 0.6; // velocity(t) = perDay · (a / t)^k
    const gain = perDay * a ** k * (((a + horizonDays) ** (1 - k) - a ** (1 - k)) / (1 - k));
    return g.current + gain;
  }
  return g.current + perDay * horizonDays;
}

/**
 * Log-normal uncertainty on the GROWTH over the horizon (not on the total:
 * the current count is already locked in). Videos are burstier than channels
 * (a resurfacing or a viral spike can multiply the pace), and the band widens
 * with the horizon.
 */
export function sigmaFor(type: MarketType, horizonDays: number): number {
  const base = isXPost(type) ? 0.7 : isVideoGrowth(type) ? 0.55 : 0.35;
  return base + 0.15 * Math.sqrt(Math.max(horizonDays, 0.01) / 7);
}

/** P(value at horizon ≥ threshold), clamped to the allowed opening range. */
export function modelProbability(g: GrowthInput, threshold: number, horizonDays: number): number {
  if (threshold <= g.current) return RULES.openingPriceMax;
  // P(growth ≥ what is still needed), growth ~ log-normal around its expectation
  const gain = Math.max(expectedAt(g, horizonDays) - g.current, 1);
  const needed = threshold - g.current;
  const s = sigmaFor(g.type, horizonDays);
  const p = normCdf((Math.log(gain) - Math.log(needed)) / s);
  return Math.min(RULES.openingPriceMax, Math.max(RULES.openingPriceMin, p));
}

/** Suggested thresholds around the expected value, from "likely" to "long shot". */
export function suggestThresholds(g: GrowthInput, horizonDays: number) {
  const gain = Math.max(expectedAt(g, horizonDays) - g.current, 0);
  const minT = minThresholdFor(g.type, g.current);
  // X followers: 4 significant figures (the next "nice" number can be years away)
  const round = (n: number) => (g.type === "channel_subs" ? roundSubs(niceCeil(n)) : g.type === "x_followers" ? roundFollowers(n) : niceCeil(n));
  // from "likely" (60% of the expected growth) to "long shot" (3×)
  const raw = [0.6, 1, 1.8, 3].map((f) => round(Math.max(g.current + gain * f, minT)));
  const uniq = [...new Set(raw)].filter((n) => n >= minT).sort((a, b) => a - b);
  return uniq.slice(0, 4).map((threshold) => ({
    threshold,
    probability: modelProbability(g, threshold, horizonDays),
  }));
}

/**
 * Current growth per day.
 * 1. From observed snapshots when they span ≥ 1 hour (the best evidence).
 * 2. Otherwise from the video's age: with views(t) ∝ t^(1−k) (the same
 *    power law as expectedAt), today's velocity is (1−k)·views/age.
 *    Channels grow ~linearly, so subs/age.
 */
export function estimatePerDay(
  series: { ts: number; value: number }[],
  current: number,
  ageDays: number,
  type: MarketType = "video_views",
): number {
  if (series.length >= 2) {
    const b = series[series.length - 1];
    const a = [...series].reverse().find((s) => b.ts - s.ts >= 6 * 3600) ?? series[0];
    const days = (b.ts - a.ts) / 86_400;
    if (days >= 1 / 24 && b.value >= a.value) return (b.value - a.value) / days;
  }
  const age = Math.max(ageDays, 0.05);
  if (isXPost(type)) return (0.15 * current) / age; // (1 − 0.85) · total / age
  return isVideoGrowth(type) ? (0.4 * current) / age : current / Math.max(age, 1);
}

/**
 * Head-to-head: P(views of A > views of B at the horizon). Each side's growth
 * is projected with the same video model; the uncertainty of each gain is its
 * log-normal sigma applied to the gain, and the two are treated as independent.
 */
export function duelProbability(a: Omit<GrowthInput, "type">, b: Omit<GrowthInput, "type">, horizonDays: number): number {
  const ga = Math.max(expectedAt({ ...a, type: "video_duel" }, horizonDays) - a.current, 0);
  const gb = Math.max(expectedAt({ ...b, type: "video_duel" }, horizonDays) - b.current, 0);
  const s = sigmaFor("video_duel", horizonDays);
  const margin = a.current + ga - (b.current + gb);
  // spread of the final margin: both gains are uncertain, plus a floor so a tie is never "certain"
  const sd = Math.sqrt((s * ga) ** 2 + (s * gb) ** 2) + Math.max(1, 0.002 * (a.current + b.current));
  const p = normCdf(margin / sd);
  return Math.min(RULES.openingPriceMax, Math.max(RULES.openingPriceMin, p));
}
