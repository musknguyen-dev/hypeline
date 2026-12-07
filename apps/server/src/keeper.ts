/**
 * The keeper: one idempotent loop that drives every market through its
 * lifecycle. All state lives in SQLite, so it is safe to restart at any time.
 *
 *   pending → live → closed → auditing → proposed (→ disputed) → resolved
 */
import crypto from "node:crypto";
import {
  computeTimeline,
  duelProbability,
  isDuel,
  isX,
  isXPost,
  modelProbability,
  RULES,
  X_ACCOUNT_PREFIX,
  X_POST_PREFIX,
  xAccountUrl,
  xPostUrl,
  type AnyTarget,
  type MarketType,
  type Snapshot,
  type XMeta,
  type YtVideo,
} from "@hypeline/shared";
import * as chain from "./chain";
import { db, logEvent, now } from "./db";
import { env } from "./env";
import {
  getMarket,
  insertSnapshot,
  backfillPlatformRefreshes,
  detectPlatformRefresh,
  lastSnapshot,
  marketValue,
  recomputeIntegrity,
  recordPrice,
  seriesFor,
  valueOf,
  type MarketRow,
} from "./markets";
import { authoritativeMissing, fetchTargets, isSim, simBackfill } from "./youtube";
import { fetchXAccounts, fetchXPosts } from "./x";
import { backfillFees, settleMission } from "./creators";
import { closeDueVotes, dismissFalseAlarm, executeRefund, hasElectorate, needsVote, openVote, restoreFalseRefunds } from "./votes";
import { backfillTerms, flushRecords } from "./onchain";

const log = (...a: unknown[]) => console.log("[keeper]", ...a);

// ---------------------------------------------------------------- listing

export interface ListingInput {
  target: AnyTarget;
  type: MarketType;
  threshold: number;
  deadlineTs: number;
  proposer: string | null;
  bondTx: string | null;
  perDay: number;
  ageDays: number;
  featured?: boolean;
  /** head-to-head: video B, with its own growth estimate */
  versus?: { target: YtVideo; perDay: number; ageDays: number } | null;
  /** pool seed (mUSDC); defaults to RULES.seedLiquidity */
  seedUsdc?: number;
}

/** The counter a target starts from, for a given market type. */
export function startValue(type: MarketType, t: AnyTarget): number {
  if (t.kind === "x_post")
    return type === "x_post_likes" ? t.likes : type === "x_post_reposts" ? t.reposts : type === "x_post_views" ? (t.views ?? 0) : 0;
  if (t.kind === "x_account") return type === "x_followers" ? t.followers : 0;
  if (type === "video_views" || type === "video_duel") return t.kind === "video" ? t.views : 0;
  if (type === "channel_views") return t.kind === "channel" ? t.views : 0;
  return t.kind === "channel" ? t.subs : t.channelSubs;
}

/** Card / page fields of any target: who it belongs to and how it looks. */
export function targetMeta(t: AnyTarget): { title: string; channelId: string; channelTitle: string; channelAvatar: string | null; thumbnail: string; x: XMeta | null } {
  if (t.kind === "x_post") {
    const lead = t.media[0];
    return {
      title: (t.text || `Post by @${t.handle}`).replace(/\s+/g, " ").slice(0, 280),
      channelId: t.authorId,
      channelTitle: t.authorName,
      channelAvatar: t.authorAvatar,
      // a post with an image or video uses it; a text post is drawn as a post card by the web app
      thumbnail: lead?.url ?? t.authorAvatar ?? "",
      x: {
        kind: "x_post",
        handle: t.handle,
        name: t.authorName,
        avatar: t.authorAvatar,
        verified: t.verified,
        text: t.text,
        media: t.media,
        quote: t.quote,
        url: xPostUrl(t.handle, t.postId),
        publishedAt: t.publishedAt,
      },
    };
  }
  if (t.kind === "x_account")
    return {
      title: t.name,
      channelId: t.id,
      channelTitle: t.name,
      channelAvatar: t.avatar,
      thumbnail: t.banner ?? t.avatar ?? "",
      x: {
        kind: "x_account",
        handle: t.handle,
        name: t.name,
        avatar: t.avatar,
        verified: t.verified,
        text: t.bio,
        media: [],
        quote: null,
        url: xAccountUrl(t.handle),
        publishedAt: t.publishedAt,
        banner: t.banner,
      },
    };
  return {
    title: t.title,
    channelId: t.kind === "video" ? t.channelId : t.id,
    channelTitle: t.kind === "video" ? t.channelTitle : t.title,
    channelAvatar: t.kind === "video" ? t.channelAvatar : t.avatar,
    thumbnail: t.thumbnail,
    x: null,
  };
}

/** Snapshot of a freshly fetched target (X posts keep their extra counters). */
export function snapshotOf(v: AnyTarget, ts: number, prev?: Snapshot | null): Snapshot & { available: boolean } {
  if (v.kind === "x_post")
    return {
      ts,
      views: v.views ?? prev?.views ?? 0,
      likes: v.likes ?? prev?.likes ?? 0,
      comments: v.replies ?? prev?.comments ?? 0,
      subs: v.authorFollowers ?? prev?.subs ?? 0,
      reposts: v.reposts ?? prev?.reposts ?? 0,
      quotes: v.quotes ?? prev?.quotes ?? 0,
      bookmarks: v.bookmarks ?? prev?.bookmarks ?? 0,
      altLikes: v.available ? v.altLikes : null,
      available: v.available,
    };
  if (v.kind === "x_account") return { ts, views: v.posts || prev?.views || 0, likes: 0, comments: 0, subs: v.followers ?? prev?.subs ?? 0, available: v.available };
  if (v.kind === "video") return { ts, views: v.views, likes: v.likes, comments: v.comments, subs: v.channelSubs, available: v.available };
  return { ts, views: v.views, likes: 0, comments: 0, subs: v.subs, available: v.available };
}

/** Insert a market as `pending`; the keeper creates it on-chain next tick. */
export function createListing(i: ListingInput): number {
  const t = now();
  const tl = computeTimeline(t, i.deadlineTs);
  const horizon = (i.deadlineTs - t) / 86_400;
  const a = startValue(i.type, i.target);
  const vs = isDuel(i.type) ? i.versus : null;
  if (isDuel(i.type) && !vs) throw new Error("a head-to-head needs video B");
  // head-to-head: the market tracks the margin views(A) - views(B) against threshold 1
  const current = vs ? a - vs.target.views : a;
  const p = vs
    ? duelProbability({ current: a, perDay: i.perDay, ageDays: i.ageDays }, { current: vs.target.views, perDay: vs.perDay, ageDays: vs.ageDays }, horizon)
    : modelProbability({ type: i.type, current, perDay: i.perDay, ageDays: i.ageDays }, i.threshold, horizon);
  const v = i.target;
  const meta = targetMeta(v);
  const res = db
    .prepare(
      `INSERT INTO markets (type, target_id, channel_id, title, channel_title, channel_avatar, thumbnail, threshold, start_value, current,
        created_ts, close_ts, deadline_ts, audit_end_ts, dispute_end_ts, status, proposer, model_p, price, bond_tx, bond_status, seed_usdc, featured,
        versus_id, versus_title, versus_channel_id, versus_channel_title, versus_channel_avatar, versus_thumbnail, x_json)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      i.type,
      v.id,
      meta.channelId,
      meta.title,
      meta.channelTitle,
      meta.channelAvatar,
      meta.thumbnail,
      i.threshold,
      current,
      current,
      tl.createdTs,
      tl.closeTs,
      tl.deadlineTs,
      tl.auditEndTs,
      tl.disputeEndTs,
      i.proposer,
      p,
      p,
      i.bondTx,
      i.bondTx ? "held" : null,
      i.seedUsdc ?? RULES.seedLiquidity,
      i.featured ? 1 : 0,
      vs?.target.id ?? null,
      vs?.target.title ?? null,
      vs?.target.channelId ?? null,
      vs?.target.channelTitle ?? null,
      vs?.target.channelAvatar ?? null,
      vs?.target.thumbnail ?? null,
      meta.x ? JSON.stringify(meta.x) : null,
    );
  const id = Number(res.lastInsertRowid);
  // X: the listing reading is the first point of the chart
  if (isX(i.type) && !lastSnapshot(v.id)) insertSnapshot(v.id, snapshotOf(v, t));
  // simulation targets get a chart from day one
  for (const sid of [v.id, vs?.target.id]) {
    if (sid && isSim(sid) && !lastSnapshot(sid)) for (const s of simBackfill(sid, t - 2 * 86_400, t - 60, 30 * 60)) insertSnapshot(sid, { ...s, available: true });
  }
  logEvent(id, "listed", { proposer: i.proposer, threshold: i.threshold, deadline: i.deadlineTs, modelP: p });
  return id;
}

const marketName = (r: MarketRow) => {
  const n = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 2 }).format(r.threshold);
  const d = new Date(r.deadline_ts * 1000).toISOString().slice(0, 10);
  const what = {
    video_views: `views>=${n}`,
    channel_subs: `subs>=${n}`,
    channel_views: `chviews>=${n}`,
    video_duel: "A>B views",
    x_post_likes: `X likes>=${n}`,
    x_post_reposts: `X reposts>=${n}`,
    x_post_views: `X views>=${n}`,
    x_followers: `X followers>=${n}`,
  }[r.type];
  return `HL#${r.id} ${what} by ${d}`.slice(0, 64);
};

async function createPending() {
  const rows = db.prepare("SELECT * FROM markets WHERE status = 'pending' ORDER BY id LIMIT 5").all() as unknown as MarketRow[];
  if (!rows.length) return;
  const funds = await chain.ensureKeeperFunds(RULES.seedLiquidity + 20);
  for (const r of rows) {
    if (funds.usdc < r.seed_usdc + 1 || funds.sol < 0.045) {
      db.prepare("UPDATE markets SET last_error = ? WHERE id = ?").run("waiting for keeper funds", r.id);
      continue;
    }
    if (now() > r.close_ts - 300) {
      await reject(r, "deadline too close to list on-chain");
      continue;
    }
    try {
      const out = await chain.createMarket({
        name: marketName(r),
        durationSecs: r.close_ts - now(),
        initialPriceBps: r.model_p * 10_000,
        depositUsdc: r.seed_usdc,
      });
      db.prepare("UPDATE markets SET status='live', pda=?, chain_market_id=?, create_tx=?, last_error=NULL WHERE id=?").run(
        out.marketPda,
        out.marketId,
        out.signature,
        r.id,
      );
      db.prepare("INSERT INTO price_history (market_id, ts, price) VALUES (?, ?, ?)").run(r.id, now(), r.model_p);
      logEvent(r.id, "created", { tx: out.signature, pda: out.marketPda });
      log(`market #${r.id} live → ${out.marketPda}`);
      funds.usdc -= r.seed_usdc;
      funds.sol -= 0.045;
    } catch (e) {
      const msg = (e as Error).message.slice(0, 300);
      const attempts = r.create_attempts + 1;
      db.prepare("UPDATE markets SET create_attempts=?, last_error=? WHERE id=?").run(attempts, msg, r.id);
      log(`create #${r.id} failed (${attempts}): ${msg}`);
      if (attempts >= 3) await reject(r, "on-chain creation failed");
    }
  }
}

async function reject(r: MarketRow, reason: string) {
  db.prepare("UPDATE markets SET status='rejected', outcome_reason=? WHERE id=?").run(reason, r.id);
  logEvent(r.id, "rejected", { reason });
  await settleBond(getMarket(r.id)!, "refund");
}

// ---------------------------------------------------------------- snapshots

/**
 * Adaptive snapshot cadence.
 *  - base: every 15 min, faster for short markets (≥ 40 points per market)
 *  - X posts: engagement is front-loaded, so 5 min while the post is under
 *    6 h old and 10 min under 24 h (the burst detectors need that resolution)
 *  - the final hour before the deadline: every 5 min for everyone, so the
 *    deadline value is interpolated between two close readings
 */
export function cadenceFor(r: Pick<MarketRow, "type" | "created_ts" | "deadline_ts" | "x_json">, t = now()) {
  let c = Math.max(45, Math.min(RULES.snapshotEverySecs, Math.round((r.deadline_ts - r.created_ts) / 40)));
  if (isXPost(r.type)) {
    const posted = r.x_json ? (JSON.parse(r.x_json) as XMeta).publishedAt : r.created_ts;
    const age = t - posted;
    if (age < 6 * 3600) c = Math.min(c, 5 * 60);
    else if (age < 24 * 3600) c = Math.min(c, 10 * 60);
  }
  if (t < r.deadline_ts && r.deadline_ts - t <= 3600) c = Math.min(c, 5 * 60);
  return Math.max(45, c);
}

async function takeSnapshots() {
  const rows = db
    .prepare("SELECT * FROM markets WHERE status NOT IN ('resolved','rejected','voided')")
    .all() as unknown as MarketRow[];
  const t = now();
  const due = new Map<string, MarketType>();
  for (const r of rows) {
    const last = lastSnapshot(r.target_id);
    const boundary = [r.deadline_ts, r.audit_end_ts, r.dispute_end_ts].some((b) => t >= b && (!last || last.ts < b));
    if (!last || t - last.ts >= cadenceFor(r) || boundary) due.set(r.target_id, r.type);
    // head-to-head: both videos on the same clock
    if (r.versus_id) {
      const lb = lastSnapshot(r.versus_id);
      const bBoundary = [r.deadline_ts, r.audit_end_ts, r.dispute_end_ts].some((b) => t >= b && (!lb || lb.ts < b));
      if (!lb || t - lb.ts >= cadenceFor(r) || bBoundary || due.has(r.target_id)) {
        due.set(r.versus_id, r.type);
        due.set(r.target_id, r.type);
      }
    }
  }
  if (!due.size) return;
  const ids = [...due.keys()];
  const xPosts = ids.filter((id) => id.startsWith(X_POST_PREFIX));
  const xAccounts = ids.filter((id) => id.startsWith(X_ACCOUNT_PREFIX));
  const yt = ids.filter((id) => !id.startsWith(X_POST_PREFIX) && !id.startsWith(X_ACCOUNT_PREFIX));
  const videos = yt.filter((id) => !id.startsWith("UC") && !id.startsWith("demo_c_"));
  const channels = yt.filter((id) => id.startsWith("UC") || id.startsWith("demo_c_"));
  const [vs, cs, xp, xa] = await Promise.all([
    videos.length ? fetchTargets(videos, "video") : new Map(),
    channels.length ? fetchTargets(channels, "channel") : new Map(),
    xPosts.length ? fetchXPosts(xPosts) : new Map(),
    xAccounts.length ? fetchXAccounts(xAccounts) : new Map(),
  ]);
  // X: a round where neither source answered is "unknown", never "deleted" (that needs both sources to agree)
  for (const id of [...xPosts, ...xAccounts]) {
    const v = xp.get(id) ?? xa.get(id);
    if (v) insertSnapshot(id, snapshotOf(v, t, lastSnapshot(id)));
  }
  for (const id of [...videos, ...channels]) {
    const v = vs.get(id) ?? cs.get(id);
    const prev = lastSnapshot(id);
    // key-less (RSS) mode cannot prove a video was removed: skip instead of marking it unavailable
    if (!v && !isSim(id) && !authoritativeMissing()) continue;
    const snap = v
      ? snapshotOf(v, t)
      : { ts: t, views: prev?.views ?? 0, likes: prev?.likes ?? 0, comments: prev?.comments ?? 0, subs: prev?.subs ?? 0, available: false };
    insertSnapshot(id, snap);
  }
  // a spike shared by many unrelated videos is YouTube catching up its counters, not bought views
  if (detectPlatformRefresh(t)) log(`platform-wide counter refresh at ${t}: ignored by the integrity engine`);
  // refresh current value + integrity of affected markets
  for (const r of rows) {
    if (!due.has(r.target_id) && !(r.versus_id && due.has(r.versus_id))) continue;
    const value = marketValue(r);
    if (value === null) continue;
    db.prepare("UPDATE markets SET current = ? WHERE id = ?").run(value, r.id);
    const report = recomputeIntegrity(r);
    // suspicious growth: pause and let the traders decide (continue / refund)
    const fresh = getMarket(r.id)!;
    if (dismissFalseAlarm(fresh as never, report)) log(`market #${r.id}: vote dismissed (score ${report.score}, platform refresh)`);
    else if (needsVote(fresh as never, report)) openVote(fresh, report);
  }
}

// ---------------------------------------------------------------- lifecycle

/**
 * X: the value AT the deadline, interpolated between the last reading before it
 * and the first one after it (both must be within 20 min of the deadline,
 * otherwise the first reading after it is used as is). A post can gain
 * thousands of likes in the minutes after the bell; those must not count.
 */
export function deadlineValue(r: Pick<MarketRow, "type" | "target_id" | "deadline_ts">, after: Snapshot) {
  const vAfter = valueOf(r.type, after);
  const before = db
    .prepare("SELECT * FROM snapshots WHERE target_id = ? AND ts < ? AND available = 1 ORDER BY ts DESC LIMIT 1")
    .get(r.target_id, r.deadline_ts) as (Snapshot & { reposts?: number }) | undefined;
  if (!before || after.ts === r.deadline_ts) return vAfter;
  if (r.deadline_ts - before.ts > 20 * 60 || after.ts - r.deadline_ts > 20 * 60) return vAfter;
  const vBefore = valueOf(r.type, { ...before, reposts: before.reposts ?? 0 });
  const w = (r.deadline_ts - before.ts) / (after.ts - before.ts);
  return Math.round(vBefore + (vAfter - vBefore) * w);
}

function decide(r: MarketRow): { outcome: "yes" | "no"; reason: string; finalValue: number } {
  const last = lastSnapshot(r.target_id);
  const integrity = recomputeIntegrity(r);
  // a flag the community already voted "continue" on no longer decides the outcome
  const cleared = (r as MarketRow & { vote_state?: string }).vote_state === "cleared";
  if (isDuel(r.type)) {
    const lastB = r.versus_id ? lastSnapshot(r.versus_id) : undefined;
    // after the audit window both sides have had invalid views purged, so the latest margin is the fair one
    const finalValue = last && lastB ? last.views - lastB.views : 0;
    if (!last || !last.available) return { outcome: "no", reason: "unavailable", finalValue };
    if (!lastB || !lastB.available) return { outcome: "yes", reason: "versus_unavailable", finalValue };
    if (integrity.level === "flagged" && !cleared) return { outcome: "no", reason: "integrity", finalValue };
    return finalValue >= r.threshold ? { outcome: "yes", reason: "duel_won", finalValue } : { outcome: "no", reason: "duel_lost", finalValue };
  }
  const latest = last ? valueOf(r.type, last) : 0;
  const measured = r.measured ?? latest;
  // purged views lower the count: take the smaller of deadline vs. after-audit value
  const finalValue = Math.min(measured, latest);
  if (!last || !last.available) return { outcome: "no", reason: "unavailable", finalValue };
  if (integrity.level === "flagged" && !cleared) return { outcome: "no", reason: "integrity", finalValue };
  return finalValue >= r.threshold
    ? { outcome: "yes", reason: "threshold_met", finalValue }
    : { outcome: "no", reason: "threshold_missed", finalValue };
}

async function advance() {
  const t = now();
  const rows = db
    .prepare("SELECT * FROM markets WHERE status IN ('live','closed','auditing','proposed','disputed','voiding')")
    .all() as unknown as MarketRow[];
  for (const r of rows) {
    try {
      if (r.status === "live" && t >= r.close_ts) {
        db.prepare("UPDATE markets SET status='closed' WHERE id=?").run(r.id);
        logEvent(r.id, "closed");
      } else if (r.status === "closed" && t >= r.deadline_ts) {
        const at = db
          .prepare("SELECT * FROM snapshots WHERE target_id = ? AND ts >= ? ORDER BY ts LIMIT 1")
          .get(r.target_id, r.deadline_ts) as any;
        if (!at) continue; // snapshot comes next tick
        let measured = isX(r.type) ? deadlineValue(r, at) : valueOf(r.type, at);
        if (isDuel(r.type)) {
          const atB = r.versus_id
            ? (db.prepare("SELECT * FROM snapshots WHERE target_id = ? AND ts >= ? ORDER BY ts LIMIT 1").get(r.versus_id, r.deadline_ts) as any)
            : null;
          if (!atB) continue; // both sides must be measured after the deadline
          measured = at.views - atB.views;
        }
        db.prepare("UPDATE markets SET status='auditing', measured=? WHERE id=?").run(measured, r.id);
        logEvent(r.id, "measured", { value: measured, ts: at.ts, hash: at.hash });
      } else if (r.status === "auditing" && t >= r.audit_end_ts) {
        const last = lastSnapshot(r.target_id);
        if (!last || last.ts < r.audit_end_ts) continue;
        if (r.versus_id && (lastSnapshot(r.versus_id)?.ts ?? 0) < r.audit_end_ts) continue;
        const d = decide(r);
        if (d.reason === "integrity" && hasElectorate(r)) {
          // flagged at the finish line without a vote yet: traders decide first
          openVote(getMarket(r.id)!, recomputeIntegrity(r));
          continue;
        }
        // flagged and nobody traded: the organic-counts rule applies directly (NO)
        db.prepare("UPDATE markets SET status='proposed', proposed_outcome=?, outcome_reason=? WHERE id=?").run(d.outcome, d.reason, r.id);
        logEvent(r.id, "proposed", d);
      } else if ((r.status === "proposed" || r.status === "disputed") && t >= r.dispute_end_ts) {
        await finalize(r);
      } else if (r.status === "voiding" && t >= r.close_ts) {
        const done = await executeRefund(r);
        if (done) {
          await settleBond(getMarket(r.id)!, "slash");
          settleMission(getMarket(r.id)!);
          log(`market #${r.id} cancelled by community vote, resolved ${done.side.toUpperCase()} + refunds`);
        }
      }
    } catch (e) {
      log(`advance #${r.id} failed: ${(e as Error).message}`);
      db.prepare("UPDATE markets SET last_error=? WHERE id=?").run((e as Error).message.slice(0, 300), r.id);
    }
  }
}

/** Review disputes against a fresh recomputation, then resolve on-chain. */
async function finalize(r: MarketRow) {
  let outcome = r.proposed_outcome!;
  let reason = r.outcome_reason!;
  const open = db.prepare("SELECT * FROM disputes WHERE market_id = ? AND status = 'open'").all(r.id) as any[];
  if (open.length) {
    const fresh = decide(r);
    const upheld = fresh.outcome !== outcome || fresh.reason !== reason;
    for (const d of open) {
      let settle: string | null = null;
      if (upheld) {
        try {
          settle = await chain.payout(d.wallet, RULES.disputeBond + RULES.disputeReward);
        } catch (e) {
          log(`dispute payout failed: ${(e as Error).message}`);
        }
      }
      db.prepare("UPDATE disputes SET status=?, settle_tx=? WHERE id=?").run(upheld ? "upheld" : "rejected", settle, d.id);
      logEvent(r.id, upheld ? "dispute_upheld" : "dispute_rejected", { dispute: d.id, tx: settle });
    }
    if (upheld) {
      outcome = fresh.outcome;
      reason = fresh.reason;
    }
  }
  const sig = r.pda ? await chain.resolveMarket(r.pda, outcome) : null;
  db.prepare("UPDATE markets SET status='resolved', outcome=?, outcome_reason=?, resolve_tx=?, price=? WHERE id=?").run(
    outcome,
    reason,
    sig,
    outcome === "yes" ? 1 : 0,
    r.id,
  );
  db.prepare("INSERT INTO price_history (market_id, ts, price) VALUES (?, ?, ?)").run(r.id, now(), outcome === "yes" ? 1 : 0);
  logEvent(r.id, "resolved", { outcome, reason, tx: sig });
  log(`market #${r.id} resolved ${outcome.toUpperCase()} (${reason})`);
  await settleBond(getMarket(r.id)!, reason === "integrity" ? "slash" : "refund");
  settleMission(getMarket(r.id)!);
}

async function settleBond(r: MarketRow, action: "refund" | "slash") {
  if (!r.proposer || !r.bond_tx || r.bond_status !== "held") return;
  if (action === "slash") {
    db.prepare("UPDATE markets SET bond_status='slashed' WHERE id=?").run(r.id);
    logEvent(r.id, "bond_slashed", { amount: (r as MarketRow & { bond_amount?: number | null }).bond_amount ?? RULES.creatorBond });
    return;
  }
  try {
    // refund exactly what this lister posted (the bond size may have changed since)
    const amount = (r as MarketRow & { bond_amount?: number | null }).bond_amount ?? RULES.creatorBond;
    const sig = await chain.payout(r.proposer, amount);
    db.prepare("UPDATE markets SET bond_status='refunded', bond_settle_tx=? WHERE id=?").run(sig, r.id);
    logEvent(r.id, "bond_refunded", { amount, tx: sig });
  } catch (e) {
    log(`bond refund #${r.id} failed (retry next tick): ${(e as Error).message}`);
  }
}

async function retryBondRefunds() {
  const rows = db
    .prepare("SELECT * FROM markets WHERE bond_status='held' AND (status='rejected' OR (status='resolved' AND outcome_reason != 'integrity'))")
    .all() as unknown as MarketRow[];
  for (const r of rows) await settleBond(r, "refund");
}

// ---------------------------------------------------------------- prices + anchoring

let lastPriceSample = 0;
async function samplePrices() {
  if (Date.now() - lastPriceSample < 60_000) return;
  lastPriceSample = Date.now();
  const rows = db
    .prepare("SELECT id, pda FROM markets WHERE pda IS NOT NULL AND status IN ('live','closed','auditing','proposed','disputed')")
    .all() as { id: number; pda: string }[];
  if (!rows.length) return;
  const accounts = await chain.fetchMarkets(rows.map((r) => r.pda));
  rows.forEach((r, i) => {
    const m = accounts[i];
    if (m) recordPrice(r.id, chain.priceOf(m));
  });
}

let lastAnchorTs = 0;
async function maybeAnchor() {
  const t = now();
  if (!lastAnchorTs) lastAnchorTs = (db.prepare("SELECT MAX(ts) t FROM anchors").get() as { t: number | null }).t ?? 0;
  if (t - lastAnchorTs < RULES.anchorEverySecs) return;
  const heads = db
    .prepare("SELECT target_id, hash FROM snapshots WHERE id IN (SELECT MAX(id) FROM snapshots GROUP BY target_id) ORDER BY target_id")
    .all() as { target_id: string; hash: string }[];
  if (!heads.length) return;
  const head = crypto.createHash("sha256").update(heads.map((h) => `${h.target_id}:${h.hash}`).join("\n")).digest("hex");
  lastAnchorTs = t;
  let sig: string | null = null;
  try {
    sig = await chain.anchorMemo(`hypeline:v1:${head}:${heads.length}`);
  } catch (e) {
    log(`anchor failed: ${(e as Error).message}`);
  }
  db.prepare("INSERT INTO anchors (ts, head, targets, tx) VALUES (?, ?, ?, ?)").run(t, head, heads.length, sig);
  log(`anchored ${heads.length} snapshot chains → ${sig ?? "(off-chain only)"}`);
}

// ---------------------------------------------------------------- loop

let running = false;
export async function tick() {
  if (running) return;
  running = true;
  const step = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      log(`${name} failed: ${(e as Error).message}`);
    }
  };
  try {
    await step("create", createPending);
    await step("snapshots", takeSnapshots);
    await step("votes", async () => closeDueVotes());
    await step("advance", advance);
    await step("prices", samplePrices);
    await step("bonds", retryBondRefunds);
    await step("anchor", maybeAnchor);
    await step("onchain", () => flushRecords());
  } finally {
    running = false;
  }
}

/** Startup: record past platform refreshes, then clear votes they opened by mistake. */
function reviewVotes() {
  const found = backfillPlatformRefreshes();
  if (found) log(`integrity: ${found} platform-wide counter refresh(es) in the last 3 days`);
  for (const r of db.prepare("SELECT * FROM markets WHERE status = 'voting'").all() as unknown as MarketRow[]) {
    const report = recomputeIntegrity(r);
    if (dismissFalseAlarm(r as never, report)) log(`market #${r.id}: vote dismissed (score ${report.score}, platform refresh)`);
  }
  // refunds that a mis-scored flag forced through with no ballots at all, and not executed yet
  for (const id of restoreFalseRefunds(recomputeIntegrity)) log(`market #${id}: restored to trading (no ballots, re-scored clean)`);
}

export function startKeeper() {
  reviewVotes();
  const terms = backfillTerms();
  if (terms) log(`on-chain trail: queued terms for ${terms} existing markets`);
  const booked = backfillFees();
  if (booked) log(`fee ledger: booked ${booked} earlier trades`);
  // missions for markets resolved before the rewards program existed
  for (const r of db.prepare("SELECT * FROM markets WHERE status = 'resolved'").all() as unknown as MarketRow[]) settleMission(r);
  if (!env.keeperEnabled) return log("disabled (KEEPER=off)");
  log(`started; authority ${chain.keeperAddress}; tick ${env.tickMs} ms`);
  void tick();
  setInterval(() => void tick(), env.tickMs);
}

export { seriesFor };
