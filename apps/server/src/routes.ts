import { Hono } from "hono";
import { oracleFeed } from "./oracle";
import { z } from "zod";
import { createRequire } from "node:module";
import {
  DUEL_THRESHOLD,
  duelProbability,
  estimatePerDay,
  isDuel,
  isX,
  isXPost,
  MARKET_TYPES,
  metricOf,
  minThresholdFor,
  normalizeThreshold,
  targetKindOf,
  RULES,
  suggestThresholds,
  type AnyTarget,
  type MarketType,
} from "@hypeline/shared";
import * as chain from "./chain";
import { db, logEvent, now } from "./db";
import { env, mockMode } from "./env";
import { isWallet, issueNonce, logout, requireAuth, sessionWallet, verifyAndLogin } from "./auth";
import { clob } from "./clob/routes";
import { deposit } from "./deposit";
import { createListing, startValue } from "./keeper";
import { castBallot, voteView } from "./votes";
import { recentRecords, recordStats, recordsFor } from "./onchain";
import { bookFee, checkVerification, claimRewards, creatorProfile, marketFees, ownedChannels, poolBalance, startVerification } from "./creators";
import {
  commentsFor,
  getMarket,
  featuredMarkets,
  listMarkets,
  MARKET_FILTERS,
  MARKET_SORTS,
  type MarketFilter,
  type MarketSort,
  pageMarkets,
  marketDetail,
  outcomesFor,
  relatedFor,
  recordPrice,
  rowToTrade,
  seriesFor,
  tradesFor,
  verifyChain,
} from "./markets";
import {
  isSim,
  resolveTarget,
  SIM_PROFILES,
  simAvatarSvg,
  simInject,
  simProfile,
  simPurge,
  simThumbSvg,
  YtError,
} from "./youtube";
import { resolveX } from "./x";

const require = createRequire(import.meta.url);
const { PublicKey } = require("@solana/web3.js") as typeof import("@solana/web3.js");

type Env = { Variables: { wallet: string } };
export const api = new Hono<Env>();
api.route("/clob", clob);
api.route("/deposit", deposit);

const bad = (msg: string, status: 400 | 401 | 403 | 404 | 409 | 422 = 400) => ({ msg, status });

api.onError((err, c) => {
  if (err instanceof YtError) return c.json({ error: err.message, code: err.code }, err.code === "not_found" ? 404 : 400);
  if (err instanceof z.ZodError) return c.json({ error: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") }, 400);
  console.error("[api]", err);
  return c.json({ error: "Internal error" }, 500);
});

// ---------------------------------------------------------------- config

api.get("/config", async (c) =>
  c.json({
    keeper: chain.keeperAddress,
    treasury: chain.keeperAddress,
    rules: RULES,
    simulation: mockMode,
    createEnabled: env.createEnabled,
    simTargets: SIM_PROFILES.map((p) => ({ id: p.id, kind: p.kind, title: p.title, channel: p.channel })),
    rpc: env.rpcUrl,
  }),
);

api.get("/health", async (c) => {
  const b = await chain.balances().catch(() => null);
  const counts = db.prepare("SELECT status, COUNT(*) n FROM markets GROUP BY status").all();
  return c.json({ ok: true, keeper: chain.keeperAddress, balances: b, markets: counts, ts: now() });
});

// ---------------------------------------------------------------- auth

api.get("/auth/nonce", (c) => {
  const wallet = c.req.query("wallet") ?? "";
  if (!isWallet(wallet)) return c.json({ error: "invalid wallet" }, 400);
  const origin = c.req.header("origin") ?? env.webOrigin;
  return c.json(issueNonce(wallet, origin));
});

api.post("/auth/verify", async (c) => {
  const body = z
    .object({ wallet: z.string(), message: z.string().max(1000), signature: z.string().max(200) })
    .parse(await c.req.json());
  const err = verifyAndLogin(c, body.wallet, body.message, body.signature);
  if (err) return c.json({ error: err }, 401);
  return c.json(userOf(body.wallet));
});

api.post("/auth/logout", (c) => {
  logout(c);
  return c.json({ ok: true });
});

function userOf(wallet: string) {
  const u = db.prepare("SELECT * FROM users WHERE wallet = ?").get(wallet) as { wallet: string; name: string | null; created_ts: number };
  return { wallet: u.wallet, name: u.name, createdTs: u.created_ts };
}

api.get("/me", (c) => {
  const wallet = sessionWallet(c);
  return c.json(wallet ? userOf(wallet) : null);
});

api.patch("/me", requireAuth, async (c) => {
  const { name } = z
    .object({ name: z.string().trim().min(2).max(24).regex(/^[\p{L}\p{N}_. -]+$/u) })
    .parse(await c.req.json());
  db.prepare("UPDATE users SET name = ? WHERE wallet = ?").run(name, c.get("wallet"));
  return c.json(userOf(c.get("wallet")));
});

// ---------------------------------------------------------------- gas sponsorship

db.exec("CREATE TABLE IF NOT EXISTS gas_drips (wallet TEXT NOT NULL, ts INTEGER NOT NULL, sol REAL NOT NULL, tx TEXT NOT NULL)");
const GAS = { amount: 0.015, minBalance: 0.005, perWalletEverySecs: 6 * 3600, perHour: 40, keeperReserve: 0.25 };

api.post("/gas", requireAuth, async (c) => {
  const wallet = c.get("wallet");
  const sol = (await chain.balances(new PublicKey(wallet))).sol;
  if (sol >= GAS.minBalance) return c.json({ ok: true, skipped: "enough SOL", sol });
  const recent = db.prepare("SELECT 1 FROM gas_drips WHERE wallet = ? AND ts > ?").get(wallet, now() - GAS.perWalletEverySecs);
  if (recent) return c.json({ error: "Gas already sponsored recently for this wallet" }, 429);
  const hour = db.prepare("SELECT COUNT(*) n FROM gas_drips WHERE ts > ?").get(now() - 3600) as { n: number };
  if (hour.n >= GAS.perHour) return c.json({ error: "Gas sponsorship is busy, try again later" }, 429);
  const k = await chain.balances();
  if (k.sol < GAS.keeperReserve) return c.json({ error: "Gas sponsorship is temporarily unavailable" }, 503);
  const tx = await chain.sendSol(wallet, GAS.amount);
  db.prepare("INSERT INTO gas_drips (wallet, ts, sol, tx) VALUES (?, ?, ?, ?)").run(wallet, now(), GAS.amount, tx);
  return c.json({ ok: true, tx, sol: GAS.amount });
});

// ---------------------------------------------------------------- markets

api.get("/markets", (c) => {
  c.header("Cache-Control", "public, max-age=5, stale-while-revalidate=20");
  return c.json(listMarkets(c.req.query("sim") === "1"));
});

/** One page of the home grid, filtered and sorted on the server. */
api.get("/markets/page", (c) => {
  const q = c.req.query();
  const filter = (MARKET_FILTERS as readonly string[]).includes(q.filter ?? "") ? (q.filter as MarketFilter) : "all";
  const sort = (MARKET_SORTS as readonly string[]).includes(q.sort ?? "") ? (q.sort as MarketSort) : "upcoming";
  const offset = Math.max(0, Math.floor(Number(q.offset) || 0));
  const limit = Math.min(48, Math.max(1, Math.floor(Number(q.limit) || 12)));
  c.header("Cache-Control", "public, max-age=5, stale-while-revalidate=20");
  return c.json(pageMarkets({ filter, sort, offset, limit, sim: q.sim === "1" }));
});

// ---------------------------------------------------------------- client crash reports

db.exec(`CREATE TABLE IF NOT EXISTS client_errors (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, ip TEXT, where_ TEXT, message TEXT, stack TEXT, component TEXT, url TEXT, ua TEXT
)`);
const errorHits = new Map<string, { n: number; at: number }>();
/** Browser crash reports (from the error boundaries); rate-limited, capped, last 500 kept. */
api.post("/client-error", async (c) => {
  const ip = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? c.req.header("x-real-ip") ?? "local";
  const h = errorHits.get(ip);
  const t = now();
  if (h && t - h.at < 60 && h.n >= 10) return c.body(null, 204);
  errorHits.set(ip, h && t - h.at < 60 ? { n: h.n + 1, at: h.at } : { n: 1, at: t });
  const raw = (await c.req.text().catch(() => "")).slice(0, 8000);
  let b: Record<string, unknown> = {};
  try {
    b = JSON.parse(raw);
  } catch {
    return c.body(null, 204);
  }
  const s = (k: string, max: number) => String(b[k] ?? "").slice(0, max);
  db.prepare("INSERT INTO client_errors (ts, ip, where_, message, stack, component, url, ua) VALUES (?,?,?,?,?,?,?,?)").run(
    t, ip, s("where", 20), s("message", 500), s("stack", 2000), s("component", 1000), s("url", 200), s("ua", 200),
  );
  db.prepare("DELETE FROM client_errors WHERE id <= (SELECT MAX(id) - 500 FROM client_errors)").run();
  console.warn(`[client-error] ${s("where", 20)} ${s("url", 200)} :: ${s("message", 200)}`);
  return c.body(null, 204);
});

/** A specific set of markets (e.g. the ones a wallet holds), from the cached list. */
api.get("/markets/by-ids", (c) => {
  const ids = new Set(
    (c.req.query("ids") ?? "")
      .split(",")
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, 200),
  );
  return c.json(listMarkets(true).filter((m) => ids.has(m.id)));
});

/** Hero carousel slides. */
api.get("/markets/featured", (c) => {
  c.header("Cache-Control", "public, max-age=10, stale-while-revalidate=30");
  return c.json(featuredMarkets(Math.min(10, Math.max(1, Number(c.req.query("n")) || 5))));
});

api.get("/markets/:id/outcomes", (c) => {
  const r = outcomesFor(Number(c.req.param("id")));
  return r ? c.json(r) : c.json({ error: "Not found" }, 404);
});

api.get("/markets/:id/related", (c) => {
  const r = relatedFor(Number(c.req.param("id")));
  return r ? c.json(r) : c.json({ error: "Not found" }, 404);
});

api.get("/markets/:id", (c) => {
  const d = marketDetail(Number(c.req.param("id")));
  if (!d) return c.json({ error: "Market not found" }, 404);
  const events = db.prepare("SELECT ts, kind, data FROM events WHERE market_id = ? ORDER BY ts").all(d.id);
  const fees = marketFees(d.id);
  const vote = voteView(d.id, sessionWallet(c));
  const creator = creatorProfile(d.channelId);
  return c.json({
    ...d,
    events,
    mints: mintsOf(d.pda),
    fees,
    vote,
    creator: { tier: creator.tier, owner: creator.owner, earnings: creator.earnings, totals: creator.totals, suspendedUntil: creator.suspendedUntil },
  });
});

function mintsOf(pda: string | null) {
  if (!pda) return null;
  const m = new PublicKey(pda);
  return { yes: chain.client.yesMint(m).toBase58(), no: chain.client.noMint(m).toBase58() };
}

/** YES/NO mints of every on-chain market: lets the portfolio map token balances. */
api.get("/mints", (c) => {
  const rows = db.prepare("SELECT id, pda FROM markets WHERE pda IS NOT NULL").all() as { id: number; pda: string }[];
  return c.json(rows.map((r) => ({ marketId: r.id, pda: r.pda, ...mintsOf(r.pda)! })));
});

api.get("/markets/:id/trades", (c) => c.json(tradesFor("market_id", Number(c.req.param("id")))));

api.get("/markets/:id/comments", (c) => c.json(commentsFor(Number(c.req.param("id")))));

api.post("/markets/:id/comments", requireAuth, async (c) => {
  const id = Number(c.req.param("id"));
  if (!getMarket(id)) return c.json({ error: "Market not found" }, 404);
  const { body } = z.object({ body: z.string().trim().min(1).max(500) }).parse(await c.req.json());
  const recent = db
    .prepare("SELECT COUNT(*) n FROM comments WHERE wallet = ? AND ts > ?")
    .get(c.get("wallet"), now() - 60) as { n: number };
  if (recent.n >= 5) return c.json({ error: "Slow down: max 5 comments per minute" }, 429);
  db.prepare("INSERT INTO comments (market_id, wallet, body, ts) VALUES (?, ?, ?, ?)").run(id, c.get("wallet"), body, now());
  return c.json(commentsFor(id));
});

/** Public, recomputable evidence: the snapshot chain of a market's target. */
api.get("/markets/:id/verify", (c) => {
  const r = getMarket(Number(c.req.param("id")));
  if (!r) return c.json({ error: "Market not found" }, 404);
  return c.json({ target: r.target_id, ...verifyChain(r.target_id) });
});

api.get("/markets/:id/snapshots.csv", (c) => {
  const r = getMarket(Number(c.req.param("id")));
  if (!r) return c.json({ error: "Market not found" }, 404);
  const rows = db.prepare("SELECT ts, views, likes, comments, subs, available, prev_hash, hash FROM snapshots WHERE target_id = ? ORDER BY ts").all(r.target_id) as any[];
  const csv = ["ts,views,likes,comments,subs,available,prev_hash,hash", ...rows.map((x) => Object.values(x).join(","))].join("\n");
  c.header("content-type", "text/csv");
  c.header("content-disposition", `attachment; filename="hypeline-${r.id}-${r.target_id}.csv"`);
  return c.body(csv);
});

// ---------------------------------------------------------------- transparency

/** Everything the treasury and the oracle did, in one place. */
api.get("/transparency", async (c) => {
  const one = <T,>(sql: string, ...a: unknown[]) => db.prepare(sql).get(...(a as never[])) as T;
  const balances = await chain.balances().catch(() => null);
  const fees = one<Record<string, number>>(
    "SELECT COUNT(*) trades, COALESCE(SUM(volume),0) volume, COALESCE(SUM(fee),0) fee, COALESCE(SUM(protocol),0) protocol, COALESCE(SUM(creator),0) creator, COALESCE(SUM(lister),0) lister, COALESCE(SUM(treasury),0) treasury FROM fee_ledger",
  );
  const listing = one<Record<string, number>>(
    "SELECT COALESCE(SUM(creation_fee),0) creationFees, COALESCE(SUM(CASE WHEN bond_status='held' THEN bond_amount END),0) bondsHeld, COALESCE(SUM(CASE WHEN bond_status='refunded' THEN bond_amount END),0) bondsRefunded, COALESCE(SUM(CASE WHEN bond_status='slashed' THEN bond_amount END),0) bondsSlashed FROM markets",
  );
  const refunds = one<Record<string, number>>("SELECT COUNT(*) n, COALESCE(SUM(amount),0) amount FROM market_refunds");
  const payouts = one<Record<string, number>>("SELECT COUNT(*) n, COALESCE(SUM(amount),0) amount FROM creator_payouts");
  const votes = one<Record<string, number>>(
    "SELECT SUM(CASE WHEN status!='cancelled' THEN 1 ELSE 0 END) total, SUM(CASE WHEN status='cancelled' THEN 1 ELSE 0 END) cancelled, SUM(CASE WHEN result='continue' THEN 1 ELSE 0 END) continued, SUM(CASE WHEN result='refund' THEN 1 ELSE 0 END) refunded, SUM(CASE WHEN status='open' THEN 1 ELSE 0 END) open FROM integrity_votes",
  );
  const statuses = db.prepare("SELECT status, COUNT(*) n FROM markets GROUP BY status").all();
  const anchors = db.prepare("SELECT ts, head, targets, tx FROM anchors ORDER BY id DESC LIMIT 10").all();
  return c.json({
    keeper: chain.keeperAddress,
    programId: chain.PROGRAM_ID.toBase58(),
    usdcMint: chain.USDC_MINT.toBase58(),
    balances,
    fees,
    listing,
    refunds,
    payouts,
    votes,
    pool: poolBalance(),
    statuses,
    records: { ...recordStats(), recent: recentRecords(30) },
    anchors,
  });
});

/** Oracle feed: every listing as soon as it is submitted, with its on-chain footprint. */
api.get("/oracle", (c) => {
  const q = c.req.query();
  c.header("Cache-Control", "no-store");
  return c.json(
    oracleFeed({
      stage: q.stage,
      platform: q.platform,
      q: q.q?.slice(0, 80),
      id: Number(q.id) || undefined,
      offset: Math.max(0, Math.floor(Number(q.offset) || 0)),
      limit: Math.min(50, Math.max(1, Math.floor(Number(q.limit) || 20))),
    }),
  );
});

/** Creator leaderboard: channels by missions hit and rewards earned. */
api.get("/creators", (c) => {
  const ids = db
    .prepare("SELECT DISTINCT channel_id FROM markets WHERE status != 'rejected' AND substr(channel_id, 1, 5) != 'demo_'")
    .all() as { channel_id: string }[];
  const list = ids
    .map((r) => creatorProfile(r.channel_id))
    .map((p) => ({ channel: p.channel, tier: p.tier, totals: p.totals, earnings: p.earnings, owner: p.owner ? { wallet: p.owner.wallet } : null, markets: p.marketIds.length }))
    .sort((a, b) => b.earnings.earned - a.earnings.earned || b.totals.hits - a.totals.hits || b.markets - a.markets);
  return c.json({ pool: poolBalance(), creators: list });
});

// ---------------------------------------------------------------- on-chain audit trail

api.get("/markets/:id/onchain", (c) => c.json(recordsFor(Number(c.req.param("id")))));

// ---------------------------------------------------------------- community integrity vote

api.get("/markets/:id/vote", (c) => c.json(voteView(Number(c.req.param("id")), sessionWallet(c))));

api.post("/markets/:id/vote", requireAuth, async (c) => {
  const { choice } = z.object({ choice: z.enum(["continue", "refund"]) }).parse(await c.req.json());
  const id = Number(c.req.param("id"));
  const r = castBallot(id, c.get("wallet"), choice);
  if (!r.ok) return c.json({ error: r.reason }, r.reason === "not_eligible" ? 403 : 409);
  logEvent(id, "vote_cast", { wallet: c.get("wallet"), choice });
  return c.json(voteView(id, c.get("wallet")));
});

// ---------------------------------------------------------------- creator rewards

api.get("/creators/:channelId", (c) => {
  const id = c.req.param("channelId");
  if (!/^[\w-]{3,64}$/.test(id)) return c.json({ error: "invalid channel" }, 400);
  const p = creatorProfile(id);
  if (!p.marketIds.length && !p.owner) return c.json({ error: "No markets for this channel yet" }, 404);
  return c.json({ ...p, ownerName: p.owner ? ((db.prepare("SELECT name FROM users WHERE wallet = ?").get(p.owner.wallet) as { name: string | null } | undefined)?.name ?? null) : null });
});

api.post("/creators/:channelId/verify", requireAuth, (c) => {
  const id = c.req.param("channelId");
  if (!creatorProfile(id).marketIds.length) return c.json({ error: "No markets for this channel yet" }, 404);
  const v = startVerification(id, c.get("wallet"));
  return c.json({ code: v.code, expiresTs: v.expires_ts });
});

api.post("/creators/:channelId/verify/check", requireAuth, async (c) => {
  const r = await checkVerification(c.req.param("channelId"), c.get("wallet"));
  if (!r.ok) return c.json({ error: r.reason }, 422);
  return c.json(r);
});

api.post("/creators/:channelId/claim", requireAuth, async (c) => {
  const r = await claimRewards(c.req.param("channelId"), c.get("wallet"));
  if (!r.ok) return c.json({ error: r.reason }, r.reason === "not_owner" ? 403 : 422);
  return c.json(r);
});

api.get("/me/channels", requireAuth, (c) => c.json(ownedChannels(c.get("wallet")).map((x) => creatorProfile(x.channel_id))));

// ---------------------------------------------------------------- search

/** Markets (by video title / channel), YouTube creators and Hypeline users. */
api.get("/search", (c) => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 80);
  if (q.length < 1) return c.json({ q, markets: [], creators: [], users: [] });
  const like = `%${q.replace(/[%_!]/g, (m) => "!" + m)}%`;
  const ids = (
    db
      .prepare(
        `SELECT id FROM markets WHERE status != 'rejected' AND substr(target_id, 1, 5) != 'demo_'
           AND (title LIKE ? ESCAPE '!' OR channel_title LIKE ? ESCAPE '!' OR versus_title LIKE ? ESCAPE '!' OR versus_channel_title LIKE ? ESCAPE '!'
                OR target_id = ? OR channel_id = ? OR versus_id = ? OR versus_channel_id = ?)
         ORDER BY CASE WHEN status = 'live' THEN 0 ELSE 1 END, id DESC LIMIT 200`,
      )
      .all(like, like, like, like, q, q, q, q) as { id: number }[]
  ).map((r) => r.id);
  const all = listMarkets(false);
  const markets = ids.map((id) => all.find((m) => m.id === id)).filter(Boolean);
  const creators = db
    .prepare(
      `SELECT channel_id id, channel_title title, MAX(channel_avatar) avatar, COUNT(*) markets,
              SUM(CASE WHEN status = 'live' THEN 1 ELSE 0 END) live
         FROM markets WHERE status != 'rejected' AND substr(target_id, 1, 5) != 'demo_' AND channel_title LIKE ? ESCAPE '!'
        GROUP BY channel_id ORDER BY markets DESC LIMIT 20`,
    )
    .all(like);
  const users = db
    .prepare(
      `SELECT u.wallet, u.name, (SELECT COUNT(*) FROM trades t WHERE t.wallet = u.wallet) trades,
              (SELECT COUNT(*) FROM markets m WHERE m.proposer = u.wallet) created
         FROM users u WHERE u.name LIKE ? ESCAPE '!' OR u.wallet LIKE ? LIMIT 20`,
    )
    .all(like, `${q}%`);
  return c.json({ q, markets, creators, users });
});

// ---------------------------------------------------------------- create flow

/** Any target for a market type: a YouTube video / channel or an X post / account. */
async function resolveFor(input: string, type: MarketType): Promise<AnyTarget> {
  const kind = targetKindOf(type);
  if (kind === "x_post" || kind === "x_account") return resolveX(input, kind);
  return resolveTarget(input, kind);
}

/** Growth of one target for a market type: current value, views/subs per day, age. */
async function growthOf(input: string, type: MarketType) {
  const target = await resolveFor(input, type);
  if (targetKindOf(type) === "video" && target.kind !== "video") throw new YtError("bad_url", "This market needs a video link");
  if (type === "x_post_views" && target.kind === "x_post" && target.views === null)
    throw new YtError("bad_url", "X does not show a view count for this post. Pick likes or reposts instead");
  const current = startValue(type, target);
  // X posts move in hours: keep the age fine-grained
  const ageDays = Math.max((now() - target.publishedAt) / 86_400, isXPost(type) ? 0.01 : 0.1);
  const metric = metricOf(type);
  const series = seriesFor(target.id, now() - 3 * 86_400).map((s) => ({
    ts: s.ts,
    value: metric === "views" ? s.views : metric === "subs" ? s.subs : metric === "likes" ? s.likes : (s.reposts ?? 0),
  }));
  let perDay = estimatePerDay(series, current, ageDays, type);
  const sim = simProfile(target.id);
  if (sim && series.length < 2) perDay = metric === "views" ? (type === "channel_views" ? sim.perDay * 3 : sim.perDay) : sim.subsPerDay;
  return { target, current, perDay, ageDays };
}

async function previewFor(input: string, type: MarketType, deadlineTs: number, versusInput?: string) {
  const horizonDays = Math.max((deadlineTs - now()) / 86_400, 0.01);
  if (isDuel(type)) {
    if (!versusInput) throw new YtError("bad_url", "Add the second video (B)");
    const [a, b] = await Promise.all([growthOf(input, type), growthOf(versusInput, type)]);
    if (a.target.id === b.target.id) throw new YtError("bad_url", "Pick two different videos");
    const probability = duelProbability(a, b, horizonDays);
    const existing = db
      .prepare(
        "SELECT id, threshold, deadline_ts, status FROM markets WHERE type = 'video_duel' AND ((target_id = ? AND versus_id = ?) OR (target_id = ? AND versus_id = ?)) AND status NOT IN ('rejected','resolved','voided')",
      )
      .all(a.target.id, b.target.id, b.target.id, a.target.id);
    return {
      target: a.target,
      current: a.current - b.current,
      perDay: a.perDay,
      ageDays: a.ageDays,
      versus: { target: b.target, current: b.current, perDay: b.perDay, ageDays: b.ageDays, aCurrent: a.current },
      probability,
      minThreshold: DUEL_THRESHOLD,
      suggestions: [{ threshold: DUEL_THRESHOLD, probability }],
      existing,
    };
  }
  const g = await growthOf(input, type);
  const suggestions = suggestThresholds({ type, current: g.current, perDay: g.perDay, ageDays: g.ageDays }, horizonDays);
  const existing = db
    .prepare("SELECT id, threshold, deadline_ts, status FROM markets WHERE target_id = ? AND type = ? AND status NOT IN ('rejected','resolved','voided')")
    .all(g.target.id, type);
  return {
    ...g,
    versus: null,
    minThreshold: minThresholdFor(type, g.current),
    suggestions,
    existing,
  };
}

api.get("/preview", async (c) => {
  const q = z
    .object({
      input: z.string().min(2).max(300),
      versus: z.string().min(2).max(300).optional(),
      type: z.enum(MARKET_TYPES),
      deadline: z.coerce.number().int(),
    })
    .parse(c.req.query());
  return c.json(await previewFor(q.input, q.type, q.deadline, q.versus));
});

const CreateBody = z.object({
  input: z.string().min(2).max(300),
  versusInput: z.string().min(2).max(300).optional(),
  type: z.enum(MARKET_TYPES),
  threshold: z.number().int().positive(),
  deadlineTs: z.number().int(),
  bondTx: z.string().min(60).max(100),
});

/** Validate everything that doesn't need the bond: the UI calls this before asking for it. */
api.post("/markets/validate", requireAuth, async (c) => {
  if (!env.createEnabled) return c.json({ error: "Market creation is not open yet" }, 403);
  const b = CreateBody.omit({ bondTx: true }).parse(await c.req.json());
  const err = await validateListing(b);
  if (err) return c.json({ error: err.msg }, err.status);
  return c.json({ ok: true });
});

async function validateListing(b: { input: string; versusInput?: string; type: MarketType; threshold: number; deadlineTs: number }) {
  const duration = b.deadlineTs - now();
  if (duration < RULES.minDurationSecs) return bad("Deadline must be at least 15 minutes away", 422);
  if (duration > RULES.maxDurationSecs) return bad("Deadline must be within 180 days", 422);
  const p = await previewFor(b.input, b.type, b.deadlineTs, b.versusInput);
  if (!p.target.available) return bad(isX(b.type) ? "This post or account is not public" : "This video or channel is not public", 422);
  // a post's engagement is mostly settled within days: only fresh posts make a fair market
  if (isXPost(b.type) && now() - p.target.publishedAt > 7 * 86_400) return bad("Pick a post from the last 7 days: older posts barely move", 422);
  if (isDuel(b.type)) {
    if (!p.versus?.target.available) return bad("Video B is not public", 422);
    if (b.threshold !== DUEL_THRESHOLD) return bad("A head-to-head has no target number", 422);
    // the same pair may run again with another deadline, but not twice on the same day
    const clash = (p.existing as { id: number; deadline_ts: number }[]).find((e) => Math.abs(e.deadline_ts - b.deadlineTs) < 86_400);
    if (clash) return bad(`This head-to-head already exists (#${clash.id})`, 409);
    return null;
  }
  if (b.threshold !== normalizeThreshold(b.type, b.threshold))
    return bad("Subscriber targets must be a 3-significant-figure number (YouTube rounds sub counts)", 422);
  if (b.threshold < p.minThreshold) return bad(`Target must be at least ${p.minThreshold.toLocaleString("en")}`, 422);
  if (b.threshold > p.current * 1000) return bad("Target is unrealistically high", 422);
  const dup = (p.existing as { id: number; threshold: number; deadline_ts: number }[]).find(
    (e) => e.threshold === b.threshold && Math.abs(e.deadline_ts - b.deadlineTs) < 86_400,
  );
  if (dup) return bad(`This market already exists (#${dup.id})`, 409);
  return null;
}

api.post("/markets", requireAuth, async (c) => {
  if (!env.createEnabled) return c.json({ error: "Market creation is not open yet" }, 403);
  const b = CreateBody.parse(await c.req.json());
  const wallet = c.get("wallet");
  const err = await validateListing(b);
  if (err) return c.json({ error: err.msg }, err.status);
  if (db.prepare("SELECT 1 FROM used_signatures WHERE sig = ?").get(b.bondTx)) return c.json({ error: "Bond transaction already used" }, 409);
  const bondErr = await chain.verifyBond(b.bondTx, wallet, RULES.creatorBond + RULES.creationFee);
  if (bondErr) return c.json({ error: `Bond: ${bondErr}` }, 422);
  db.prepare("INSERT INTO used_signatures (sig, purpose, ts) VALUES (?, 'creator_bond', ?)").run(b.bondTx, now());
  const p = await previewFor(b.input, b.type, b.deadlineTs, b.versusInput);
  const id = createListing({
    target: p.target,
    type: b.type,
    threshold: b.threshold,
    deadlineTs: b.deadlineTs,
    proposer: wallet,
    bondTx: b.bondTx,
    perDay: p.perDay,
    ageDays: p.ageDays,
    versus: p.versus && p.versus.target.kind === "video" ? { target: p.versus.target, perDay: p.versus.perDay, ageDays: p.versus.ageDays } : null,
  });
  db.prepare("UPDATE markets SET creation_fee = ?, bond_amount = ? WHERE id = ?").run(RULES.creationFee, RULES.creatorBond, id);
  logEvent(id, "creation_fee", { amount: RULES.creationFee, bond: RULES.creatorBond, tx: b.bondTx });
  return c.json({ id });
});

// ---------------------------------------------------------------- disputes

api.post("/markets/:id/disputes", requireAuth, async (c) => {
  const id = Number(c.req.param("id"));
  const r = getMarket(id);
  if (!r) return c.json({ error: "Market not found" }, 404);
  if (r.status !== "proposed" && r.status !== "disputed") return c.json({ error: "Disputes open only after an outcome is proposed" }, 409);
  if (now() >= r.dispute_end_ts) return c.json({ error: "The dispute window has closed" }, 409);
  const { reason, bondTx } = z
    .object({ reason: z.string().trim().min(10).max(500), bondTx: z.string().min(60).max(100) })
    .parse(await c.req.json());
  if (db.prepare("SELECT 1 FROM used_signatures WHERE sig = ?").get(bondTx)) return c.json({ error: "Bond transaction already used" }, 409);
  const bondErr = await chain.verifyBond(bondTx, c.get("wallet"), RULES.disputeBond);
  if (bondErr) return c.json({ error: `Bond: ${bondErr}` }, 422);
  db.prepare("INSERT INTO used_signatures (sig, purpose, ts) VALUES (?, 'dispute_bond', ?)").run(bondTx, now());
  db.prepare("INSERT INTO disputes (market_id, wallet, reason, status, bond_tx, ts) VALUES (?, ?, ?, 'open', ?, ?)").run(
    id,
    c.get("wallet"),
    reason,
    bondTx,
    now(),
  );
  db.prepare("UPDATE markets SET status = 'disputed' WHERE id = ?").run(id);
  logEvent(id, "disputed", { wallet: c.get("wallet") });
  return c.json(marketDetail(id));
});

// ---------------------------------------------------------------- trades

api.post("/trades", async (c) => {
  const { sig, marketId } = z.object({ sig: z.string().min(60).max(100), marketId: z.number().int() }).parse(await c.req.json());
  const r = getMarket(marketId);
  if (!r?.pda) return c.json({ error: "Market not found" }, 404);
  const existing = db.prepare("SELECT * FROM trades WHERE sig = ?").get(sig);
  if (existing) return c.json(rowToTrade(existing));
  const v = await chain.verifyTrade(sig, r.pda);
  if (typeof v === "string") return c.json({ error: v }, 422);
  // after resolution USDC can only come back through claimWinnings (no fee)
  const dir =
    r.status === "resolved" && v.usdc < 0
      ? "claim"
      : v.usdc > 0
        ? v.yes > 0
          ? "buy_yes"
          : "buy_no"
        : v.usdc < 0
          ? v.yes < 0
            ? "sell_yes"
            : v.no < 0
              ? "sell_no"
              : "claim"
          : "swap";
  const tokens = Math.abs(v.yes) > Math.abs(v.no) ? Math.abs(v.yes) : Math.abs(v.no);
  const price = tokens > 0 ? Math.abs(v.usdc) / tokens : 0;
  db.prepare("INSERT OR IGNORE INTO trades (sig, market_id, wallet, direction, usdc, yes_delta, no_delta, price, ts) VALUES (?,?,?,?,?,?,?,?,?)").run(
    sig,
    marketId,
    v.wallet,
    dir,
    v.usdc,
    v.yes,
    v.no,
    price,
    v.ts,
  );
  db.prepare("INSERT OR IGNORE INTO users (wallet, name, created_ts) VALUES (?, NULL, ?)").run(v.wallet, now());
  bookFee(sig, r, dir, v.usdc, v.ts);
  const [m] = await chain.fetchMarkets([r.pda]);
  if (m) recordPrice(marketId, chain.priceOf(m));
  return c.json(rowToTrade(db.prepare("SELECT * FROM trades WHERE sig = ?").get(sig)));
});

api.get("/activity", (c) =>
  c.json(
    (
      db
        .prepare(
          "SELECT t.*, m.title, m.thumbnail, m.type, m.threshold, u.name FROM trades t JOIN markets m ON m.id = t.market_id LEFT JOIN users u ON u.wallet = t.wallet ORDER BY t.ts DESC LIMIT 40",
        )
        .all() as any[]
    ).map((t) => ({ ...rowToTrade(t), title: t.title, thumbnail: t.thumbnail, type: t.type, threshold: t.threshold, name: t.name })),
  ),
);

// ---------------------------------------------------------------- portfolio + leaderboard

api.get("/users/:wallet", (c) => {
  const wallet = c.req.param("wallet");
  if (!isWallet(wallet)) return c.json({ error: "invalid wallet" }, 400);
  const u = db.prepare("SELECT * FROM users WHERE wallet = ?").get(wallet) as any;
  const created = db
    .prepare(
      "SELECT id, title, type, threshold, status, outcome, bond_status, bond_tx, bond_settle_tx, created_ts FROM markets WHERE (proposer = ? OR (? AND proposer IS NULL)) AND status != 'rejected' ORDER BY id DESC",
    )
    .all(wallet, wallet === chain.keeperAddress ? 1 : 0);
  const agg = db
    .prepare("SELECT COUNT(*) trades, COALESCE(SUM(ABS(usdc)),0) volume, COUNT(DISTINCT market_id) markets FROM trades WHERE wallet = ?")
    .get(wallet) as { trades: number; volume: number; markets: number };
  const disputes = db
    .prepare("SELECT d.*, m.title FROM disputes d JOIN markets m ON m.id = d.market_id WHERE d.wallet = ? ORDER BY d.ts DESC")
    .all(wallet);
  return c.json({
    wallet,
    isHouse: wallet === chain.keeperAddress,
    stats: agg,
    name: u?.name ?? (wallet === chain.keeperAddress ? "Hypeline" : null),
    createdTs: u?.created_ts ?? null,
    trades: tradesFor("wallet", wallet, 200),
    created,
    disputes,
  });
});

const LB_PERIODS = { week: 7, month: 30, year: 365, all: 0 } as const;
type LbPeriod = keyof typeof LB_PERIODS;

/**
 * Leaderboard over a rolling window.
 *  - Volume: trades placed inside the window.
 *  - Profit: realized P&L of markets that settled inside the window (a market's
 *    profit is booked when it resolves, the moment it becomes final).
 */
api.get("/leaderboard", (c) => {
  const q = c.req.query("period") as LbPeriod | undefined;
  const period: LbPeriod = q && q in LB_PERIODS ? q : "all";
  const days = LB_PERIODS[period];
  const since = days ? now() - days * 86_400 : 0;
  const rows = db
    .prepare(
      `SELECT t.wallet, u.name, m.id market_id, m.outcome, m.status,
              COALESCE((SELECT MAX(e.ts) FROM events e WHERE e.market_id = m.id AND e.kind = 'resolved'), m.dispute_end_ts) settled_ts,
              SUM(t.usdc) spent, SUM(t.yes_delta) yes, SUM(t.no_delta) no,
              SUM(CASE WHEN t.ts >= ? AND t.direction != 'claim' THEN ABS(t.usdc) ELSE 0 END) volume,
              SUM(CASE WHEN t.ts >= ? THEN 1 ELSE 0 END) recent
         FROM trades t JOIN markets m ON m.id = t.market_id LEFT JOIN users u ON u.wallet = t.wallet
        GROUP BY t.wallet, m.id`,
    )
    .all(since, since) as any[];
  type Row = { wallet: string; name: string | null; pnl: number; volume: number; markets: number; wins: number; settled: number; best: number };
  const by = new Map<string, Row>();
  for (const r of rows) {
    const settledIn = r.status === "resolved" && r.settled_ts >= since;
    if (!r.recent && !settledIn) continue;
    const e = by.get(r.wallet) ?? { wallet: r.wallet, name: r.name, pnl: 0, volume: 0, markets: 0, wins: 0, settled: 0, best: 0 };
    e.volume += r.volume;
    if (r.recent) e.markets += 1;
    if (settledIn) {
      const payout = r.outcome === "yes" ? Math.max(r.yes, 0) : Math.max(r.no, 0);
      const pnl = payout - r.spent;
      e.pnl += pnl;
      e.settled += 1;
      if (pnl > 0) e.wins += 1;
      e.best = Math.max(e.best, pnl);
    }
    by.set(r.wallet, e);
  }
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const list = [...by.values()].map((e) => ({ ...e, pnl: r2(e.pnl), volume: r2(e.volume), best: r2(e.best) }));
  const rank = (arr: typeof list) => arr.slice(0, 100).map((e, i) => ({ ...e, rank: i + 1 }));
  return c.json({
    period,
    since,
    traders: list.length,
    totalVolume: r2(list.reduce((a, e) => a + e.volume, 0)),
    pnl: rank(list.filter((e) => e.settled > 0).sort((a, b) => b.pnl - a.pnl || b.volume - a.volume)),
    volume: rank(list.filter((e) => e.volume > 0).sort((a, b) => b.volume - a.volume || b.pnl - a.pnl)),
  });
});

// ---------------------------------------------------------------- simulation lab

api.get("/sim/thumb/:file", (c) => {
  const svg = simThumbSvg(c.req.param("file").replace(/\.svg$/, ""));
  if (!svg) return c.notFound();
  c.header("content-type", "image/svg+xml");
  c.header("cache-control", "public, max-age=86400");
  return c.body(svg);
});

api.get("/sim/avatar/:file", (c) => {
  const svg = simAvatarSvg(c.req.param("file").replace(/\.svg$/, ""));
  if (!svg) return c.notFound();
  c.header("content-type", "image/svg+xml");
  c.header("cache-control", "public, max-age=86400");
  return c.body(svg);
});

/**
 * "Try to cheat" button on simulation markets: inject bought views (or subs)
 * into the simulator. Only simulation targets can be touched.
 */
api.post("/sim/:id/inject", requireAuth, async (c) => {
  const id = c.req.param("id");
  if (!isSim(id)) return c.json({ error: "Only simulation targets" }, 403);
  const { views, subs } = z
    .object({ views: z.number().int().min(0).max(5_000_000), subs: z.number().int().min(0).max(500_000) })
    .parse(await c.req.json());
  simInject(id, views, subs);
  for (const m of db.prepare("SELECT id FROM markets WHERE target_id = ? AND status NOT IN ('resolved','rejected')").all(id) as { id: number }[])
    logEvent(m.id, "sim_injected", { views, subs, by: c.get("wallet") });
  return c.json({ ok: true });
});

api.post("/sim/:id/purge", requireAuth, async (c) => {
  const id = c.req.param("id");
  if (!isSim(id)) return c.json({ error: "Only simulation targets" }, 403);
  simPurge(id);
  for (const m of db.prepare("SELECT id FROM markets WHERE target_id = ? AND status NOT IN ('resolved','rejected')").all(id) as { id: number }[])
    logEvent(m.id, "sim_purged", { by: c.get("wallet") });
  return c.json({ ok: true });
});
