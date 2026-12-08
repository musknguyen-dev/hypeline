import crypto from "node:crypto";
import {
  analyzeIntegrity,
  type CommentDTO,
  type DisputeDTO,
  type IntegrityReport,
  type MarketDetailDTO,
  type MarketDTO,
  type MarketType,
  type DataSource,
  type Snapshot,
  type TargetStats,
  type TradeDTO,
  type VersusDTO,
  type XMeta,
  isDuel,
  isX,
  reachedTarget,
  isXTargetId,
  metricOf,
} from "@hypeline/shared";
import { db, eventHooks, now } from "./db";
import { env } from "./env";

export interface MarketRow {
  id: number;
  pda: string | null;
  chain_market_id: number | null;
  type: MarketType;
  target_id: string;
  channel_id: string;
  title: string;
  channel_title: string;
  channel_avatar: string | null;
  thumbnail: string;
  threshold: number;
  start_value: number;
  current: number;
  measured: number | null;
  created_ts: number;
  close_ts: number;
  deadline_ts: number;
  audit_end_ts: number;
  dispute_end_ts: number;
  status: MarketDTO["status"];
  outcome: "yes" | "no" | null;
  proposed_outcome: "yes" | "no" | null;
  outcome_reason: string | null;
  proposer: string | null;
  model_p: number;
  price: number;
  integrity_json: string;
  create_tx: string | null;
  resolve_tx: string | null;
  bond_tx: string | null;
  bond_status: MarketDTO["bondStatus"];
  bond_settle_tx: string | null;
  seed_usdc: number;
  create_attempts: number;
  last_error: string | null;
  featured: number;
  /** head-to-head: video B */
  versus_id: string | null;
  versus_title: string | null;
  versus_channel_id: string | null;
  versus_channel_title: string | null;
  versus_channel_avatar: string | null;
  versus_thumbnail: string | null;
  /** X markets: how the post / account is drawn (XMeta JSON) */
  x_json: string | null;
}

for (const col of ["versus_id", "versus_title", "versus_channel_id", "versus_channel_title", "versus_channel_avatar", "versus_thumbnail", "x_json"]) {
  try {
    db.exec(`ALTER TABLE markets ADD COLUMN ${col} TEXT`);
  } catch {
    /* column exists */
  }
}
db.exec("CREATE INDEX IF NOT EXISTS markets_channel ON markets(channel_id)");
db.exec("CREATE INDEX IF NOT EXISTS markets_versus ON markets(versus_id)");

export const getMarket = (id: number) => db.prepare("SELECT * FROM markets WHERE id = ?").get(id) as MarketRow | undefined;

const statsStmt = () =>
  db.prepare(
    "SELECT market_id, COALESCE(SUM(ABS(usdc)),0) vol, COUNT(DISTINCT wallet) traders FROM trades GROUP BY market_id",
  );

/** Latest counts + change vs. the snapshot closest to 24 h earlier. */
const SNAP_COLS = "ts, views, likes, comments, subs, reposts, quotes, bookmarks, alt_likes";
/** Row → Snapshot; X-only counters are present only on X targets. */
function toSnapshot(r: any): Snapshot {
  const s: Snapshot = { ts: r.ts, views: r.views, likes: r.likes, comments: r.comments, subs: r.subs };
  if (r.reposts != null) {
    s.reposts = r.reposts;
    s.quotes = r.quotes ?? 0;
    s.bookmarks = r.bookmarks ?? 0;
    s.altLikes = r.alt_likes ?? null;
  }
  return s;
}

export function statsFor(targetId: string): TargetStats | null {
  const lastRow = db.prepare(`SELECT ${SNAP_COLS} FROM snapshots WHERE target_id = ? ORDER BY ts DESC LIMIT 1`).get(targetId);
  if (!lastRow) return null;
  const last = toSnapshot(lastRow);
  const prev = toSnapshot(
    db.prepare(`SELECT ${SNAP_COLS} FROM snapshots WHERE target_id = ? AND ts <= ? ORDER BY ts DESC LIMIT 1`).get(targetId, last.ts - 86_400) ??
      db.prepare(`SELECT ${SNAP_COLS} FROM snapshots WHERE target_id = ? ORDER BY ts LIMIT 1`).get(targetId),
  );
  const { altLikes: _alt, ...counts } = last;
  return {
    ...counts,
    d24: {
      views: last.views - prev.views,
      likes: last.likes - prev.likes,
      comments: last.comments - prev.comments,
      subs: last.subs - prev.subs,
      ...(last.reposts != null ? { reposts: last.reposts - (prev.reposts ?? 0) } : {}),
      hours: Math.round(((last.ts - prev.ts) / 3600) * 10) / 10,
    },
  };
}

/** Data source of a target: the official API when a key is set, else the public RSS feed. */
export function sourceOf(targetId: string): DataSource {
  if (targetId.startsWith("demo_")) return "simulation";
  if (isXTargetId(targetId)) return "x_fxtwitter";
  return env.youtubeKey ? "youtube_api" : "youtube_rss";
}

function versusOf(r: MarketRow): VersusDTO | null {
  if (!r.versus_id) return null;
  return {
    targetId: r.versus_id,
    title: r.versus_title ?? "",
    channelId: r.versus_channel_id ?? "",
    channelTitle: r.versus_channel_title ?? "",
    channelAvatar: r.versus_channel_avatar,
    thumbnail: r.versus_thumbnail ?? "",
    stats: statsFor(r.versus_id),
  };
}

export function toDTO(r: MarketRow, stats?: { vol: number; traders: number }): MarketDTO {
  return {
    source: sourceOf(r.target_id),
    stats: statsFor(r.target_id),
    versus: versusOf(r),
    x: r.x_json ? (JSON.parse(r.x_json) as XMeta) : null,
    id: r.id,
    pda: r.pda,
    chainMarketId: r.chain_market_id,
    type: r.type,
    targetId: r.target_id,
    channelId: r.channel_id,
    title: r.title,
    channelTitle: r.channel_title,
    channelAvatar: r.channel_avatar,
    thumbnail: r.thumbnail,
    threshold: r.threshold,
    current: r.current,
    startValue: r.start_value,
    timeline: {
      createdTs: r.created_ts,
      closeTs: r.close_ts,
      deadlineTs: r.deadline_ts,
      auditEndTs: r.audit_end_ts,
      disputeEndTs: r.dispute_end_ts,
    },
    status: r.status,
    outcome: r.outcome,
    proposedOutcome: r.proposed_outcome,
    outcomeReason: r.outcome_reason,
    proposer: r.proposer,
    proposerName: r.proposer
      ? ((db.prepare("SELECT name FROM users WHERE wallet = ?").get(r.proposer) as { name: string | null } | undefined)?.name ?? null)
      : null,
    modelProbability: r.model_p,
    price: r.price,
    volume: Math.round((stats?.vol ?? 0) * 100) / 100,
    traders: stats?.traders ?? 0,
    integrity: JSON.parse(r.integrity_json) as IntegrityReport,
    createTx: r.create_tx,
    resolveTx: r.resolve_tx,
    bondTx: r.bond_tx,
    bondStatus: r.bond_status,
  };
}

/** Live tally of a market's open integrity vote, for cards (the market page has the full view). */
export interface VoteSummary {
  endsTs: number;
  triggerScore: number;
  continueWeight: number;
  refundWeight: number;
  voters: number;
}
export type ListItem = MarketDTO & { spark: number[]; vote?: VoteSummary };
/** A home-grid card: one market, or a question with several options (milestones / deadlines). */
export type GroupedItem = ListItem & { options?: ListItem[]; optionIndex?: number };

/**
 * The market list is read on every page view but only changes when a trade,
 * a keeper tick or a lifecycle event lands, so it is built once and reused:
 * cached for a few seconds and dropped immediately on any market event.
 */
const LIST_TTL_MS = 5_000;
const listCache = new Map<boolean, { at: number; items: ListItem[]; version: string }>();
export function invalidateMarketList() {
  listCache.clear();
}
eventHooks.push(() => invalidateMarketList());

function buildList(includeSim: boolean): ListItem[] {
  const rows = db
    .prepare(`SELECT * FROM markets WHERE status != 'rejected' ${includeSim ? "" : "AND substr(target_id, 1, 5) != 'demo_'"} ORDER BY id DESC`)
    .all() as unknown as MarketRow[];
  const stats = new Map(
    (statsStmt().all() as { market_id: number; vol: number; traders: number }[]).map((s) => [s.market_id, s]),
  );
  // last 24 prices of every market in ONE query (was one query per market)
  const sparks = new Map<number, number[]>();
  for (const p of db
    .prepare(
      `SELECT market_id, price FROM (
         SELECT market_id, price, ts, ROW_NUMBER() OVER (PARTITION BY market_id ORDER BY ts DESC) rn FROM price_history
       ) WHERE rn <= 24 ORDER BY market_id, ts`,
    )
    .all() as { market_id: number; price: number }[]) {
    const a = sparks.get(p.market_id);
    if (a) a.push(p.price);
    else sparks.set(p.market_id, [p.price]);
  }
  // open integrity votes, tallied by ballot weight, in ONE query
  const votes = new Map<number, VoteSummary>();
  try {
    for (const v of db
      .prepare(
        `SELECT v.market_id, v.ends_ts, v.trigger_score,
                COALESCE(SUM(CASE WHEN b.choice = 'continue' THEN b.weight END), 0) cw,
                COALESCE(SUM(CASE WHEN b.choice = 'refund' THEN b.weight END), 0) rw,
                COUNT(b.wallet) voters
           FROM integrity_votes v LEFT JOIN integrity_ballots b ON b.vote_id = v.id
          WHERE v.status = 'open' GROUP BY v.id`,
      )
      .all() as { market_id: number; ends_ts: number; trigger_score: number; cw: number; rw: number; voters: number }[])
      votes.set(v.market_id, { endsTs: v.ends_ts, triggerScore: v.trigger_score, continueWeight: v.cw, refundWeight: v.rw, voters: v.voters });
  } catch {
    /* votes table not created yet */
  }
  return rows.map((r) => {
    const vote = r.status === "voting" ? votes.get(r.id) : undefined;
    return { ...toDTO(r, stats.get(r.id)), spark: sparks.get(r.id) ?? [], ...(vote ? { vote } : {}) };
  });
}

function cachedList(includeSim: boolean) {
  const c = listCache.get(includeSim);
  if (c && Date.now() - c.at < LIST_TTL_MS) return c;
  const items = buildList(includeSim);
  const fresh = { at: Date.now(), items, version: `${items.length}-${Date.now().toString(36)}` };
  listCache.set(includeSim, fresh);
  return fresh;
}

export function listMarkets(includeSim = false): ListItem[] {
  return cachedList(includeSim).items;
}
/** Changes whenever the cached list is rebuilt: used as an ETag. */
export const listVersion = (includeSim = false) => cachedList(includeSim).version;

// ---------------------------------------------------------------- paging (home grid)

export const MARKET_FILTERS = ["all", "trending", "new", "ending", "views", "subs", "channel_views", "duel", "x", "resolved"] as const;
export const MARKET_SORTS = ["upcoming", "volume", "newest", "ending", "chance"] as const;
export type MarketFilter = (typeof MARKET_FILTERS)[number];
export type MarketSort = (typeof MARKET_SORTS)[number];

const isActive = (m: ListItem) => m.status !== "resolved" && m.status !== "voided";

/** Filter + sort on the server so the client only ever downloads one page. */
export function pageMarkets(opts: { filter: MarketFilter; sort: MarketSort; offset: number; limit: number; sim?: boolean }) {
  const all = listMarkets(!!opts.sim);
  const nowS = now();
  let xs: ListItem[];
  switch (opts.filter) {
    case "trending":
      xs = all.filter(isActive);
      break;
    case "new":
      xs = all.filter((m) => isActive(m) && nowS - m.timeline.createdTs < 3 * 86_400);
      break;
    case "ending":
      xs = all.filter((m) => m.status === "live");
      break;
    case "views":
      xs = all.filter((m) => m.type === "video_views" && isActive(m));
      break;
    case "subs":
      xs = all.filter((m) => m.type === "channel_subs" && isActive(m));
      break;
    case "channel_views":
      xs = all.filter((m) => m.type === "channel_views" && isActive(m));
      break;
    case "duel":
      xs = all.filter((m) => m.type === "video_duel" && isActive(m));
      break;
    case "x":
      xs = all.filter((m) => isX(m.type) && isActive(m));
      break;
    case "resolved":
      xs = all.filter((m) => m.status === "resolved" || m.status === "voided");
      break;
    default:
      xs = all;
  }
  const s: MarketSort = opts.filter === "ending" ? "ending" : opts.filter === "new" ? "newest" : opts.sort;
  // default order: markets still racing to their target, the soonest to close first;
  // then markets that already hit it, then anything not tradable, resolved last
  const tier = (m: ListItem) => (m.status === "live" ? (reachedTarget(m) ? 1 : 0) : isActive(m) ? 2 : 3);
  const key: Record<MarketSort, (m: ListItem) => number> = {
    upcoming: (m) => tier(m) * 1e12 + (m.status === "resolved" || m.status === "voided" ? -m.timeline.closeTs : m.timeline.closeTs),
    volume: (m) => -(m.volume * 10 + m.traders + (m.status === "live" ? 1 : 0)),
    newest: (m) => -m.timeline.createdTs,
    ending: (m) => m.timeline.closeTs,
    chance: (m) => -m.price,
  };
  // stable tie-break on id so pages never overlap or skip
  const sorted = [...xs].sort((a, b) => key[s](a) - key[s](b) || b.id - a.id);
  // one card per question: markets on the same target + type (or the same head-to-head pair)
  // at other milestones / deadlines become the card's options. The card ranks where its
  // best option ranks; options are listed in their natural order (target, then deadline).
  const groups = new Map<string, ListItem[]>();
  for (const m of sorted) {
    const k = groupKey(m);
    const g = groups.get(k);
    if (g) g.push(m);
    else groups.set(k, [m]);
  }
  const cards: GroupedItem[] = [...groups.values()].map(([lead, ...rest]) => {
    if (!rest.length) return lead;
    const options = [lead, ...rest].sort((a, b) => a.threshold - b.threshold || a.timeline.deadlineTs - b.timeline.deadlineTs || a.id - b.id);
    return { ...lead, options, optionIndex: options.indexOf(lead) };
  });
  const items = cards.slice(opts.offset, opts.offset + opts.limit);
  const next = opts.offset + items.length;
  return { items, total: cards.length, nextOffset: next < cards.length ? next : null };
}

/** Hero carousel: the most attractive live markets. */
export function featuredMarkets(n = 5) {
  const growth = (m: ListItem) => {
    if (!m.stats) return 0;
    const k = metricOf(m.type);
    return ((m.stats.d24 as Record<string, number | undefined>)[k] ?? 0) / Math.max((m.stats as unknown as Record<string, number>)[k] ?? 0, 1);
  };
  return listMarkets(false)
    .filter((m) => m.status === "live" && !reachedTarget(m))
    .sort((a, b) => b.volume - a.volume || b.traders - a.traders || growth(b) - growth(a) || b.current - a.current)
    .slice(0, n);
}

// X posts carry three more counters, and a like count read from a second source.
for (const col of ["reposts INTEGER", "quotes INTEGER", "bookmarks INTEGER", "alt_likes INTEGER"]) {
  try {
    db.exec(`ALTER TABLE snapshots ADD COLUMN ${col}`);
  } catch {
    /* column exists */
  }
}

// Which data source produced each snapshot. RSS and the Data API measure
// differently (RSS views lag, its "likes" are star ratings, no comments), so
// integrity is only ever scored on a series from a single source.
try {
  db.exec("ALTER TABLE snapshots ADD COLUMN source TEXT");
  db.exec("UPDATE snapshots SET source = CASE WHEN substr(target_id, 1, 5) = 'demo_' THEN 'simulation' ELSE 'youtube_rss' END WHERE source IS NULL");
} catch {
  /* column exists */
}

/** First snapshot taken by the target's current data source. */
export function sourceStart(targetId: string): number {
  const r = db.prepare("SELECT MIN(ts) ts FROM snapshots WHERE target_id = ? AND source = ?").get(targetId, sourceOf(targetId)) as { ts: number | null };
  return r.ts ?? Number.MAX_SAFE_INTEGER;
}

export function seriesFor(targetId: string, from = 0): Snapshot[] {
  return db.prepare(`SELECT ${SNAP_COLS} FROM snapshots WHERE target_id = ? AND ts >= ? ORDER BY ts`).all(targetId, from).map(toSnapshot);
}

export function marketDetail(id: number): MarketDetailDTO | null {
  const r = getMarket(id);
  if (!r) return null;
  const stats = db
    .prepare("SELECT COALESCE(SUM(ABS(usdc)),0) vol, COUNT(DISTINCT wallet) traders FROM trades WHERE market_id = ?")
    .get(id) as { vol: number; traders: number };
  const history = db
    .prepare("SELECT ts, price FROM price_history WHERE market_id = ? ORDER BY ts")
    .all(id) as { ts: number; price: number }[];
  const series = seriesFor(r.target_id, r.created_ts - 3 * 86_400);
  const anchors = db
    .prepare(
      `SELECT a.ts, a.head, a.tx FROM anchors a WHERE a.ts >= ? ORDER BY a.ts DESC LIMIT 20`,
    )
    .all(r.created_ts) as { ts: number; head: string; tx: string | null }[];
  return {
    ...toDTO(r, stats),
    history,
    series,
    versusSeries: r.versus_id ? seriesFor(r.versus_id, r.created_ts - 3 * 86_400) : [],
    anchors,
    disputes: disputesFor(id),
    proposedOutcome: r.proposed_outcome,
  };
}

export function disputesFor(marketId: number): DisputeDTO[] {
  return (db.prepare("SELECT * FROM disputes WHERE market_id = ? ORDER BY ts DESC").all(marketId) as any[]).map((d) => ({
    id: d.id,
    marketId: d.market_id,
    wallet: d.wallet,
    reason: d.reason,
    status: d.status,
    bondTx: d.bond_tx,
    ts: d.ts,
  }));
}

export function tradesFor(where: "market_id" | "wallet", value: string | number, limit = 100): TradeDTO[] {
  return (
    db.prepare(`SELECT * FROM trades WHERE ${where} = ? ORDER BY ts DESC LIMIT ?`).all(value, limit) as any[]
  ).map(rowToTrade);
}

export function rowToTrade(t: any): TradeDTO {
  const tokens = Math.abs(t.yes_delta) > Math.abs(t.no_delta) ? t.yes_delta : t.no_delta;
  return {
    sig: t.sig,
    marketId: t.market_id,
    wallet: t.wallet,
    direction: t.direction,
    usdc: t.usdc,
    tokens: Math.abs(tokens),
    price: t.price,
    ts: t.ts,
  };
}

export function commentsFor(marketId: number): CommentDTO[] {
  return (
    db
      .prepare(
        "SELECT c.*, u.name FROM comments c LEFT JOIN users u ON u.wallet = c.wallet WHERE market_id = ? ORDER BY ts DESC LIMIT 200",
      )
      .all(marketId) as any[]
  ).map((c) => ({ id: c.id, marketId: c.market_id, wallet: c.wallet, name: c.name, body: c.body, ts: c.ts }));
}

// ---------------------------------------------------------------- snapshots (hash chain)

const GENESIS = "0".repeat(64);

export function canonicalSnapshot(targetId: string, s: Snapshot & { available: boolean }) {
  const base = `${targetId}|${s.ts}|${s.views}|${s.likes}|${s.comments}|${s.subs}|${s.available ? 1 : 0}`;
  // X posts: the extra counters and the cross-check are hashed too
  return s.reposts != null ? `${base}|${s.reposts}|${s.quotes ?? 0}|${s.bookmarks ?? 0}|${s.altLikes ?? ""}` : base;
}

export function lastSnapshot(targetId: string) {
  const r = db.prepare("SELECT * FROM snapshots WHERE target_id = ? ORDER BY ts DESC LIMIT 1").get(targetId) as any;
  return r ? ({ ...r, ...toSnapshot(r) } as Snapshot & { hash: string; available: number }) : undefined;
}

/** Append a snapshot, hash-chained to the previous one for this target. */
export function insertSnapshot(targetId: string, s: Snapshot & { available: boolean }) {
  const prev = lastSnapshot(targetId);
  if (prev && prev.ts >= s.ts) return prev.hash;
  const prevHash = prev?.hash ?? GENESIS;
  const hash = crypto.createHash("sha256").update(prevHash + "|" + canonicalSnapshot(targetId, s)).digest("hex");
  db.prepare(
    "INSERT INTO snapshots (target_id, ts, views, likes, comments, subs, available, prev_hash, hash, source, reposts, quotes, bookmarks, alt_likes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  ).run(
    targetId, s.ts, s.views, s.likes, s.comments, s.subs, s.available ? 1 : 0, prevHash, hash, sourceOf(targetId),
    s.reposts ?? null, s.reposts != null ? (s.quotes ?? 0) : null, s.reposts != null ? (s.bookmarks ?? 0) : null, s.altLikes ?? null,
  );
  return hash;
}

/** Verify the whole chain of a target (used by the public /verify endpoint). */
export function verifyChain(targetId: string) {
  const rows = db.prepare("SELECT * FROM snapshots WHERE target_id = ? ORDER BY ts").all(targetId) as any[];
  let prev = GENESIS;
  for (const r of rows) {
    const expect = crypto
      .createHash("sha256")
      .update(prev + "|" + canonicalSnapshot(targetId, { ...toSnapshot(r), available: !!r.available }))
      .digest("hex");
    if (r.prev_hash !== prev || r.hash !== expect) return { ok: false, at: r.ts, count: rows.length };
    prev = r.hash;
  }
  return { ok: true, head: prev, count: rows.length };
}

export function valueOf(type: MarketType, s: Snapshot) {
  const m = metricOf(type);
  return m === "views" ? s.views : m === "subs" ? s.subs : m === "likes" ? s.likes : (s.reposts ?? 0);
}

/**
 * The number a market is settled on, from the latest snapshots: the counter
 * itself, or for a head-to-head the margin views(A) − views(B). Null while a
 * side has no snapshot yet.
 */
export function marketValue(r: Pick<MarketRow, "type" | "target_id" | "versus_id">, at?: { a: Snapshot; b?: Snapshot | null }): number | null {
  const a = at?.a ?? lastSnapshot(r.target_id);
  if (!a) return null;
  if (!isDuel(r.type)) return valueOf(r.type, a);
  const b = at?.b ?? (r.versus_id ? lastSnapshot(r.versus_id) : undefined);
  return b ? a.views - b.views : null;
}

/** Recompute integrity over the market's own lifetime (plus a 2-day baseline). */
function integrityOf(targetId: string, type: MarketType, from: number): IntegrityReport {
  const series = seriesFor(targetId, Math.max(from, sourceStart(targetId)));
  // RSS star ratings refresh on their own schedule and feeds update in batches:
  // score RSS markets on hourly buckets and without like/comment ratios.
  const rss = sourceOf(targetId) === "youtube_rss";
  // simulation targets keep every spike: their bought views are injected on purpose
  // YouTube's batch counter refreshes say nothing about X.
  const ignoreTs = targetId.startsWith("demo_") || isXTargetId(targetId) ? undefined : refreshTimes(from);
  const report = analyzeIntegrity(series, type, rss ? { engagement: false, resampleSecs: 3600, ignoreTs } : { ignoreTs });
  const last = lastSnapshot(targetId);
  if (last && !last.available) report.signals.push({ key: "unavailable", severity: 1, value: 0, baseline: 1, ts: last.ts });
  return report;
}

// ---------------------------------------------------------------- platform-wide counter refreshes

db.exec("CREATE TABLE IF NOT EXISTS platform_refreshes (ts INTEGER PRIMARY KEY, targets INTEGER NOT NULL, spiking INTEGER NOT NULL)");

/** A round counts as a platform refresh when at least this many unrelated real targets spike together… */
const REFRESH_MIN_TARGETS = 3;
/** …and they are at least this share of the real targets measured in that round. */
const REFRESH_MIN_SHARE = 0.3;

/**
 * YouTube's public view counter lags and then catches up in a batch. When that
 * happens many unrelated videos "spike" in the same snapshot round, which a
 * per-video detector would read as bought views. Look at one keeper round
 * (all snapshots taken at `ts`) and record it when the spike is platform-wide.
 */
export function detectPlatformRefresh(ts: number): boolean {
  const ids = (
    db.prepare("SELECT target_id FROM snapshots WHERE ts = ? AND substr(target_id, 1, 5) != 'demo_' AND source = 'youtube_api'").all(ts) as { target_id: string }[]
  ).map((r) => r.target_id);
  if (ids.length < REFRESH_MIN_TARGETS) return false;
  let measured = 0;
  let spiking = 0;
  for (const id of ids) {
    const s = db.prepare("SELECT ts, views FROM snapshots WHERE target_id = ? AND ts <= ? ORDER BY ts DESC LIMIT 10").all(id, ts) as { ts: number; views: number }[];
    if (s.length < 5) continue;
    measured++;
    const [cur, prev, ...older] = s;
    const v = (a: { ts: number; views: number }, b: { ts: number; views: number }) => Math.max(a.views - b.views, 0) / Math.max(a.ts - b.ts, 1);
    const base = [prev, ...older].slice(0, -1).map((x, i) => v(x, [prev, ...older][i + 1])).sort((a, b) => a - b);
    const med = base[Math.floor(base.length / 2)] ?? 0;
    const now_ = v(cur, prev);
    if (med > 0 && now_ / med >= 3 && cur.views - prev.views >= cur.views * 0.002) spiking++;
  }
  const hit = spiking >= REFRESH_MIN_TARGETS && spiking >= measured * REFRESH_MIN_SHARE;
  if (hit) db.prepare("INSERT OR REPLACE INTO platform_refreshes (ts, targets, spiking) VALUES (?, ?, ?)").run(ts, measured, spiking);
  return hit;
}

/** Re-scan recent rounds (startup): catches refreshes recorded before this check existed. */
export function backfillPlatformRefreshes(days = 3) {
  const rounds = db
    .prepare(
      "SELECT ts FROM snapshots WHERE ts > ? AND substr(target_id, 1, 5) != 'demo_' AND source = 'youtube_api' GROUP BY ts HAVING COUNT(*) >= ? ORDER BY ts",
    )
    .all(now() - days * 86_400, REFRESH_MIN_TARGETS) as { ts: number }[];
  return rounds.filter((r) => detectPlatformRefresh(r.ts)).length;
}

const refreshTimes = (from: number) =>
  new Set((db.prepare("SELECT ts FROM platform_refreshes WHERE ts >= ?").all(from) as { ts: number }[]).map((r) => r.ts));

/** Recompute integrity over the market's own lifetime (plus a 2-day baseline). A head-to-head is as clean as its dirtier side. */
export function recomputeIntegrity(r: MarketRow): IntegrityReport {
  const from = r.created_ts - 2 * 86_400;
  let report = integrityOf(r.target_id, r.type, from);
  if (r.versus_id) {
    const b = integrityOf(r.versus_id, r.type, from);
    if (b.score > report.score) report = b;
  }
  db.prepare("UPDATE markets SET integrity_json = ? WHERE id = ?").run(JSON.stringify(report), r.id);
  return report;
}

export function recordPrice(marketId: number, price: number) {
  const last = db
    .prepare("SELECT ts, price FROM price_history WHERE market_id = ? ORDER BY ts DESC LIMIT 1")
    .get(marketId) as { ts: number; price: number } | undefined;
  const t = now();
  if (last && Math.abs(last.price - price) < 0.002 && t - last.ts < 30 * 60) return;
  db.prepare("INSERT INTO price_history (market_id, ts, price) VALUES (?, ?, ?)").run(marketId, t, price);
  db.prepare("UPDATE markets SET price = ? WHERE id = ?").run(price, marketId);
  invalidateMarketList();
}

// ---------------------------------------------------------------- outcomes + related

const activeFirst = (m: ListItem) => (m.status === "live" ? 0 : isActive(m) ? 1 : 2);
/** "Best" first: tradable now, then most traded, then most traders. */
const byBest = (a: ListItem, b: ListItem) => activeFirst(a) - activeFirst(b) || b.volume - a.volume || b.traders - a.traders || b.id - a.id;

function groupKey(m: Pick<MarketDTO, "type" | "targetId" | "versus">) {
  // a head-to-head is the same question whichever video is "A"
  if (m.versus) return `${m.type}:${[m.targetId, m.versus.targetId].sort().join("|")}`;
  return `${m.type}:${m.targetId}`;
}

/**
 * Every market asking the same question about the same target, at other
 * milestones or deadlines (the market's "outcomes", like a multi-choice
 * market). Includes the market itself, flagged with `current`.
 */
export function outcomesFor(id: number) {
  const r = getMarket(id);
  if (!r) return null;
  const all = listMarkets(r.target_id.startsWith("demo_"));
  const self = all.find((m) => m.id === id) ?? { ...toDTO(r), spark: [] };
  const key = groupKey(self);
  const items = all
    .filter((m) => m.status !== "rejected" && groupKey(m) === key)
    .sort((a, b) => activeFirst(a) - activeFirst(b) || b.volume - a.volume || b.traders - a.traders || a.threshold - b.threshold || a.timeline.deadlineTs - b.timeline.deadlineTs);
  return { key, items, total: items.length };
}

/** Other markets on the same creator(s): any market whose channel (or video B's channel) matches. */
export function relatedFor(id: number) {
  const r = getMarket(id);
  if (!r) return null;
  const all = listMarkets(r.target_id.startsWith("demo_"));
  const self = all.find((m) => m.id === id) ?? { ...toDTO(r), spark: [] };
  const key = groupKey(self);
  const channels = new Set([r.channel_id, r.versus_channel_id].filter(Boolean) as string[]);
  const items = all
    .filter((m) => m.status !== "rejected" && groupKey(m) !== key && (channels.has(m.channelId) || (!!m.versus && channels.has(m.versus.channelId))))
    .sort(byBest);
  return { channels: [...channels], items, total: items.length };
}
