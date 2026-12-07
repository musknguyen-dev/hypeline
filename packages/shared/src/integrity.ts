import { INTEGRITY_LEVELS } from "./constants";
import type { IntegrityLevel, IntegrityReport, IntegritySignal, MarketType, Snapshot } from "./types";
import { isX } from "./market-types";
import { analyzeXSignals } from "./x-integrity";

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** How much each signal contributes to the 0–100 score at full severity. */
export const SIGNAL_WEIGHTS: Record<IntegritySignal["key"], number> = {
  velocity_spike: 0.5,
  like_ratio: 0.6,
  comment_ratio: 0.35,
  audit_drop: 0.8,
  sub_spike: 0.6,
  unavailable: 0,
  x_mix: 0.6,
  x_reach: 0.55,
  follower_spike: 0.6,
  source_mismatch: 0.4,
};

/** Combine signals into the 0–100 score: each one removes a share of the remaining "clean". */
export function scoreSignals(signals: IntegritySignal[]): IntegrityReport {
  const keep = 1 - signals.reduce((acc, s) => acc * (1 - SIGNAL_WEIGHTS[s.key] * s.severity), 1);
  const score = Math.round(100 * keep);
  return { score, level: levelFor(score), signals };
}

export function levelFor(score: number): IntegrityLevel {
  if (score >= INTEGRITY_LEVELS.flagged) return "flagged";
  if (score >= INTEGRITY_LEVELS.watch) return "watch";
  return "clean";
}

interface Interval {
  ts: number;
  dt: number; // secs
  dv: number;
  dl: number;
  dc: number;
  ds: number;
  views: number;
}

function intervals(series: Snapshot[]): Interval[] {
  const out: Interval[] = [];
  for (let i = 1; i < series.length; i++) {
    const a = series[i - 1];
    const b = series[i];
    const dt = b.ts - a.ts;
    if (dt <= 0) continue;
    out.push({
      ts: b.ts,
      dt,
      dv: b.views - a.views,
      dl: b.likes - a.likes,
      dc: b.comments - a.comments,
      ds: b.subs - a.subs,
      views: b.views,
    });
  }
  return out;
}

/**
 * Score a snapshot series for signs of bought engagement. Pure function, so
 * the same report can be recomputed by anyone from the published snapshots.
 *
 * Signals
 * - velocity_spike: an interval's views/sec ≫ the median of earlier intervals
 * - like_ratio:     a burst of views arrives with far fewer likes than usual
 * - comment_ratio:  same, for comments
 * - audit_drop:     views go DOWN (YouTube purged invalid views)
 * - sub_spike:      subscriber jump without matching view growth (channels)
 */
export interface IntegrityOptions {
  /**
   * Use like/comment ratios. Off when the source's engagement counts are not
   * reliable enough to accuse anyone (e.g. RSS star ratings that refresh on a
   * different schedule than views).
   */
  engagement?: boolean;
  /** Resample to this bucket (secs) first: sources that refresh in batches would otherwise look "spiky". */
  resampleSecs?: number;
  /**
   * Snapshot times of platform-wide counter refreshes: YouTube's public view
   * counter lags and then catches up in a batch, so many unrelated videos
   * "spike" in the same round. Intervals ending at these times are not
   * evidence of bought views and are skipped by the burst signals.
   */
  ignoreTs?: ReadonlySet<number>;
}

/** Keep the last snapshot of every time bucket. */
export function resample(series: Snapshot[], bucketSecs: number): Snapshot[] {
  const out = new Map<number, Snapshot>();
  for (const s of series) out.set(Math.floor(s.ts / bucketSecs), s);
  return [...out.values()].sort((a, b) => a.ts - b.ts);
}

export function analyzeIntegrity(series: Snapshot[], type: MarketType, opts: IntegrityOptions = {}): IntegrityReport {
  if (isX(type)) return scoreSignals(analyzeXSignals(series, type));
  const engagement = opts.engagement ?? true;
  let sorted = [...series].sort((a, b) => a.ts - b.ts);
  if (opts.resampleSecs) sorted = resample(sorted, opts.resampleSecs);
  const signals: IntegritySignal[] = [];
  if (sorted.length < 3) return { score: 0, level: "clean", signals };

  const ivs = intervals(sorted);
  const first = sorted[0];
  const baseLike = first.views > 0 ? first.likes / first.views : 0;
  const baseComment = first.views > 0 ? first.comments / first.views : 0;

  // velocity spike
  let spike: IntegritySignal | null = null;
  for (let i = 3; i < ivs.length; i++) {
    const prev = ivs.slice(0, i).map((x) => Math.max(x.dv, 0) / x.dt);
    const med = median(prev);
    const iv = ivs[i];
    const v = Math.max(iv.dv, 0) / iv.dt;
    if (med <= 0 || iv.dv < iv.views * 0.005 || opts.ignoreTs?.has(iv.ts)) continue;
    const ratio = v / med;
    const severity = clamp01((ratio - 3) / 7);
    if (severity > 0 && (!spike || severity > spike.severity))
      spike = { key: "velocity_spike", severity, value: ratio, baseline: 1, ts: iv.ts };
  }
  if (spike) signals.push(spike);

  // Engagement ratios during BURSTS only. Bought views arrive as a sudden surge
  // with almost no likes or comments. Steady growth whose like rate slowly
  // falls is organic: a video's first viewers are fans who like a lot, later
  // ones (suggested / browse traffic) like less. So an interval counts only
  // when its view velocity jumps above the recent trend, and its ratio is
  // compared with the video's RECENT ratio, not with the first snapshot.
  const BURST = 2.5; // × the median velocity of the earlier intervals
  const RECENT = 12; // intervals in the rolling engagement baseline
  const ratioSignal = (key: "like_ratio" | "comment_ratio", pick: (iv: Interval) => number, fallback: number) => {
    let best: IntegritySignal | null = null;
    for (let i = 3; i < ivs.length; i++) {
      const iv = ivs[i];
      // a burst big enough to matter: ≥ 2% of the video's views in one interval
      if (iv.dv < iv.views * 0.02 || opts.ignoreTs?.has(iv.ts)) continue;
      const earlier = ivs.slice(Math.max(0, i - RECENT), i);
      const medV = median(ivs.slice(0, i).map((x) => Math.max(x.dv, 0) / x.dt));
      if (medV <= 0 || Math.max(iv.dv, 0) / iv.dt / medV < BURST) continue; // not a burst
      const recent = earlier.filter((x) => x.dv > 0).map((x) => Math.max(pick(x), 0) / x.dv);
      const base = recent.length >= 3 ? median(recent) : fallback;
      if (base <= 0) continue;
      const value = Math.max(pick(iv), 0) / iv.dv;
      const severity = clamp01((0.4 - value / base) / 0.4); // under 40% of the recent rate starts to count
      if (severity > 0 && (!best || severity > best.severity)) best = { key, severity, value, baseline: base, ts: iv.ts };
    }
    if (best) signals.push(best);
  };
  if (engagement) {
    ratioSignal("like_ratio", (iv) => iv.dl, baseLike);
    ratioSignal("comment_ratio", (iv) => iv.dc, baseComment);
  }

  // audit drop: views removed after the peak
  const peak = sorted.reduce((m, s) => (s.views > m.views ? s : m), sorted[0]);
  const last = sorted[sorted.length - 1];
  if (peak.views > 0 && last.ts > peak.ts) {
    const drop = (peak.views - last.views) / peak.views;
    if (drop > 0.005)
      signals.push({
        key: "audit_drop",
        severity: clamp01(drop / 0.05),
        value: drop,
        baseline: 0,
        ts: last.ts,
      });
  }

  // subscriber spike without view growth (channel markets)
  if (type === "channel_subs") {
    let best: IntegritySignal | null = null;
    for (let i = 3; i < ivs.length; i++) {
      const prevS = median(ivs.slice(0, i).map((x) => Math.max(x.ds, 0) / x.dt));
      const prevV = median(ivs.slice(0, i).map((x) => Math.max(x.dv, 0) / x.dt));
      const iv = ivs[i];
      if (prevS <= 0) continue;
      const sRatio = Math.max(iv.ds, 0) / iv.dt / prevS;
      const vRatio = prevV > 0 ? Math.max(iv.dv, 0) / iv.dt / prevV : 1;
      if (vRatio > 2) continue; // organic: views grew too
      const severity = clamp01((sRatio - 4) / 8);
      if (severity > 0 && (!best || severity > best.severity))
        best = { key: "sub_spike", severity, value: sRatio, baseline: 1, ts: iv.ts };
    }
    if (best) signals.push(best);
  }

  return scoreSignals(signals);
}
