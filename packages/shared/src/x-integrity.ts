import type { IntegritySignal, MarketType, Snapshot } from "./types";
import { metricOf } from "./market-types";

/**
 * Integrity engine for X (Twitter) markets. Pure function of the published
 * snapshots, so anyone can recompute the score.
 *
 * Bought X engagement has a recognisable shape. Like farms and repost bots
 * deliver a sudden block of one action and nothing else:
 *   - no conversation: real attention brings replies, quotes and bookmarks along
 *     with likes. A farm sells likes (or reposts) only, so the mix collapses.
 *   - no reach: every like / repost from a real reader comes from an
 *     impression. A bot hitting the like endpoint creates none, so views stall
 *     while likes jump.
 *   - the reverse for view markets: views bought by refresh bots bring no likes.
 *   - X later purges the fakes, so the counter goes DOWN (audit drop).
 * Accounts: bought followers land as one step far above the usual daily pace,
 * and X's spam sweeps take them back.
 *
 * Every signal compares a BURST with the post's own RECENT behaviour (not
 * with a global constant), because a post's mix of likes / replies / views
 * changes naturally as it spreads from followers to strangers.
 *
 * Finally the data itself is cross-checked: the like count is read from two
 * independent sources (FxTwitter and X's own syndication service) in the same
 * round. A persistent disagreement means a source is stale or was tampered
 * with, and is scored as a (milder) signal of its own.
 */

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

interface Iv {
  ts: number;
  dt: number;
  likes: number;
  reposts: number;
  replies: number;
  quotes: number;
  bookmarks: number;
  views: number;
  followers: number;
  /** totals at the end of the interval */
  at: Snapshot;
  /** both ends carry a view count */
  hasViews: boolean;
}

const pos = (n: number) => Math.max(n, 0);

function intervals(series: Snapshot[]): Iv[] {
  const out: Iv[] = [];
  for (let i = 1; i < series.length; i++) {
    const a = series[i - 1];
    const b = series[i];
    const dt = b.ts - a.ts;
    if (dt <= 0) continue;
    out.push({
      ts: b.ts,
      dt,
      likes: b.likes - a.likes,
      reposts: (b.reposts ?? 0) - (a.reposts ?? 0),
      replies: b.comments - a.comments,
      quotes: (b.quotes ?? 0) - (a.quotes ?? 0),
      bookmarks: (b.bookmarks ?? 0) - (a.bookmarks ?? 0),
      views: b.views - a.views,
      followers: b.subs - a.subs,
      at: b,
      hasViews: a.views > 0 && b.views > 0,
    });
  }
  return out;
}

/** Tunables, exported for the docs page and the tests. */
export const X_RULES = {
  /** an interval is a burst when its velocity is ≥ this × the median of the earlier intervals */
  burst: 2.5,
  /** …and it adds at least this share of the total (and `minBurst` units) */
  burstShare: 0.02,
  minBurst: 30,
  /** rolling baseline: the last N intervals */
  recent: 12,
  /** a burst's ratio under this share of the recent ratio starts to count */
  ratioFloor: 0.35,
  /** source mismatch: median relative gap over the last rounds */
  mismatchRel: 0.03,
  mismatchAbs: 25,
  /** follower spike: velocity ≥ this × usual, adding ≥ followerShare of the account */
  followerBurst: 4,
  followerShare: 0.005,
  minFollowers: 200,
} as const;

type Pick = (iv: Iv) => number;

/** Velocity of `pick` per second, over intervals. */
const vel = (ivs: Iv[], pick: Pick) => ivs.map((x) => pos(pick(x)) / x.dt);

/**
 * The strongest burst in `pick` whose companion ratio (`num / pick`) fell far
 * below its recent level. Returns a signal or null.
 */
function burstRatio(
  ivs: Iv[],
  key: IntegritySignal["key"],
  pick: Pick,
  total: (s: Snapshot) => number,
  num: Pick,
  usable: (iv: Iv) => boolean = () => true,
): IntegritySignal | null {
  let best: IntegritySignal | null = null;
  for (let i = 3; i < ivs.length; i++) {
    const iv = ivs[i];
    const d = pick(iv);
    if (!usable(iv) || d < Math.max(X_RULES.minBurst, total(iv.at) * X_RULES.burstShare)) continue;
    const medV = median(vel(ivs.slice(0, i), pick));
    if (medV <= 0 || d / iv.dt / medV < X_RULES.burst) continue; // not a burst
    const earlier = ivs.slice(Math.max(0, i - X_RULES.recent), i).filter((x) => pick(x) > 0 && usable(x));
    const ratios = earlier.map((x) => pos(num(x)) / pick(x));
    const base = ratios.length >= 3 ? median(ratios) : 0;
    if (base <= 0) continue;
    const value = pos(num(iv)) / d;
    const severity = clamp01((X_RULES.ratioFloor - value / base) / X_RULES.ratioFloor);
    if (severity > 0 && (!best || severity > best.severity)) best = { key, severity, value, baseline: base, ts: iv.ts };
  }
  return best;
}

/** A sudden jump of `pick` far above the median pace of the earlier intervals. */
function velocitySpike(ivs: Iv[], key: IntegritySignal["key"], pick: Pick, total: (s: Snapshot) => number, opts: { ratio: number; share: number; min: number; span: number }) {
  let best: IntegritySignal | null = null;
  for (let i = 3; i < ivs.length; i++) {
    const iv = ivs[i];
    const d = pick(iv);
    if (d < Math.max(opts.min, total(iv.at) * opts.share)) continue;
    const med = median(vel(ivs.slice(0, i), pick));
    if (med <= 0) continue;
    const ratio = d / iv.dt / med;
    const severity = clamp01((ratio - opts.ratio) / opts.span);
    if (severity > 0 && (!best || severity > best.severity)) best = { key, severity, value: ratio, baseline: 1, ts: iv.ts };
  }
  return best;
}

/** The counter fell from its peak: X removed fake engagement (or the post lost it). */
function auditDrop(series: Snapshot[], total: (s: Snapshot) => number, minRel: number, minAbs: number): IntegritySignal | null {
  const peak = series.reduce((m, s) => (total(s) > total(m) ? s : m), series[0]);
  const last = series[series.length - 1];
  const p = total(peak);
  if (p <= 0 || last.ts <= peak.ts) return null;
  const lost = p - total(last);
  const drop = lost / p;
  if (drop <= minRel || lost < minAbs) return null;
  return { key: "audit_drop", severity: clamp01(drop / 0.05), value: drop, baseline: 0, ts: last.ts };
}

/** The two independent sources disagree on the like count, round after round. */
function sourceMismatch(series: Snapshot[]): IntegritySignal | null {
  const checked = series.filter((s) => s.altLikes != null && s.likes > 0).slice(-8);
  if (checked.length < 3) return null;
  const gaps = checked.map((s) => ({ rel: Math.abs(s.likes - (s.altLikes as number)) / s.likes, abs: Math.abs(s.likes - (s.altLikes as number)) }));
  const rel = median(gaps.map((g) => g.rel));
  const abs = median(gaps.map((g) => g.abs));
  if (rel <= X_RULES.mismatchRel || abs < X_RULES.mismatchAbs) return null;
  const last = checked[checked.length - 1];
  return { key: "source_mismatch", severity: clamp01((rel - X_RULES.mismatchRel) / 0.1), value: rel, baseline: 0, ts: last.ts };
}

export function analyzeXSignals(series: Snapshot[], type: MarketType): IntegritySignal[] {
  const sorted = [...series].sort((a, b) => a.ts - b.ts);
  const out: IntegritySignal[] = [];
  if (sorted.length < 3) return out;
  const ivs = intervals(sorted);
  const push = (s: IntegritySignal | null) => s && out.push(s);

  if (type === "x_followers") {
    push(
      velocitySpike(ivs, "follower_spike", (x) => x.followers, (s) => s.subs, {
        ratio: X_RULES.followerBurst,
        share: X_RULES.followerShare,
        min: X_RULES.minFollowers,
        span: 8,
      }),
    );
    push(auditDrop(sorted, (s) => s.subs, 0.005, X_RULES.minFollowers));
    return out;
  }

  const metric = metricOf(type);
  const main: Pick = metric === "likes" ? (x) => x.likes : metric === "reposts" ? (x) => x.reposts : (x) => x.views;
  const mainTotal = (s: Snapshot) => (metric === "likes" ? s.likes : metric === "reposts" ? (s.reposts ?? 0) : s.views);

  // 1. the settled counter jumps far above its own recent pace
  push(velocitySpike(ivs, "velocity_spike", main, mainTotal, { ratio: 3, share: 0.01, min: metric === "views" ? 2000 : 50, span: 7 }));

  // 2. a burst of likes / reposts with no conversation around it
  const mix = [
    burstRatio(ivs, "x_mix", (x) => x.likes, (s) => s.likes, (x) => x.replies + x.quotes + x.bookmarks + x.reposts),
    burstRatio(ivs, "x_mix", (x) => x.reposts, (s) => s.reposts ?? 0, (x) => x.likes + x.replies + x.quotes),
  ].filter(Boolean) as IntegritySignal[];
  push(mix.sort((a, b) => b.severity - a.severity)[0] ?? null);

  // 3. engagement nobody saw (or views nobody engaged with)
  const withViews = (x: Iv) => x.hasViews;
  const reach = [
    burstRatio(ivs, "x_reach", (x) => x.likes, (s) => s.likes, (x) => x.views, withViews),
    burstRatio(ivs, "x_reach", (x) => x.reposts, (s) => s.reposts ?? 0, (x) => x.views, withViews),
    burstRatio(ivs, "x_reach", (x) => x.views, (s) => s.views, (x) => x.likes + x.reposts + x.replies, withViews),
  ].filter(Boolean) as IntegritySignal[];
  push(reach.sort((a, b) => b.severity - a.severity)[0] ?? null);

  // 4. X purged fakes: the settled counter (or likes) went down
  push(auditDrop(sorted, mainTotal, 0.01, metric === "views" ? 2000 : 20));

  // 5. the two data sources disagree
  push(sourceMismatch(sorted));
  return out;
}
