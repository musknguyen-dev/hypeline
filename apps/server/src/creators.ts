/**
 * Fee ledger + Creator Rewards.
 *
 * Every verified trade books its 2% AMM fee:
 *   50% protocol (pm-AMM DAO, on-chain) · 50% Hypeline as market authority (on-chain),
 *   and Hypeline's half is re-allocated: 40% creator escrow · 10% lister · 50% treasury.
 *
 * Each market is a "mission" for its YouTube channel. At resolution:
 *   hit (YES, clean)  → creator earns escrow × tier multiplier (bonus paid from the streak pool)
 *   miss (NO)         → escrow: 50% to the streak pool, 50% to treasury; streak resets
 *   flagged (integrity)→ escrow forfeited to treasury, +1 strike (2 strikes / 90 d → 30 d suspension)
 * Rewards can only be claimed by the wallet that proved ownership of the channel.
 */
import crypto from "node:crypto";
import { CREATOR, creatorTier, FEES, feeOfTrade } from "@hypeline/shared";
import * as chain from "./chain";
import { db, logEvent, now } from "./db";
import type { MarketRow } from "./markets";
import { findOwnershipCode, isSim } from "./youtube";
import { findXOwnershipCode } from "./x";

db.exec(`
CREATE TABLE IF NOT EXISTS fee_ledger (
  sig TEXT PRIMARY KEY,
  market_id INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  volume REAL NOT NULL,
  fee REAL NOT NULL,
  protocol REAL NOT NULL,
  authority REAL NOT NULL,
  creator REAL NOT NULL,
  lister REAL NOT NULL,
  treasury REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS fee_ledger_market ON fee_ledger(market_id);
CREATE TABLE IF NOT EXISTS creator_missions (
  market_id INTEGER PRIMARY KEY,
  channel_id TEXT NOT NULL,
  result TEXT NOT NULL,
  escrow REAL NOT NULL,
  tier TEXT NOT NULL,
  multiplier REAL NOT NULL,
  base REAL NOT NULL,
  bonus REAL NOT NULL,
  earned REAL NOT NULL,
  to_pool REAL NOT NULL,
  to_treasury REAL NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS creator_missions_channel ON creator_missions(channel_id, ts);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value REAL NOT NULL);
CREATE TABLE IF NOT EXISTS channel_owners (
  channel_id TEXT PRIMARY KEY,
  wallet TEXT NOT NULL,
  verified_ts INTEGER NOT NULL,
  method TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS channel_verifications (
  channel_id TEXT NOT NULL,
  wallet TEXT NOT NULL,
  code TEXT NOT NULL,
  created_ts INTEGER NOT NULL,
  expires_ts INTEGER NOT NULL,
  PRIMARY KEY (channel_id, wallet)
);
CREATE TABLE IF NOT EXISTS creator_payouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id TEXT NOT NULL,
  wallet TEXT NOT NULL,
  amount REAL NOT NULL,
  tx TEXT NOT NULL,
  ts INTEGER NOT NULL
);
`);

const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

// ---------------------------------------------------------------- pool

export function poolBalance(): number {
  return (db.prepare("SELECT value FROM kv WHERE key = 'streak_pool'").get() as { value: number } | undefined)?.value ?? 0;
}
function addPool(delta: number) {
  db.prepare("INSERT INTO kv (key, value) VALUES ('streak_pool', ?) ON CONFLICT(key) DO UPDATE SET value = value + excluded.value").run(delta);
}

// ---------------------------------------------------------------- fees

/** Book the AMM fee of a verified trade (idempotent per signature). */
export function bookFee(sig: string, m: MarketRow, direction: string, usdc: number, ts: number) {
  const fee = feeOfTrade(direction, usdc);
  if (fee <= 0) return;
  const authority = fee * FEES.authorityShare;
  const lister = m.proposer ? authority * FEES.split.lister : 0;
  const creator = authority * FEES.split.creator;
  db.prepare(
    "INSERT OR IGNORE INTO fee_ledger (sig, market_id, ts, volume, fee, protocol, authority, creator, lister, treasury) VALUES (?,?,?,?,?,?,?,?,?,?)",
  ).run(sig, m.id, ts, Math.abs(usdc), r6(fee), r6(fee * FEES.protocolShare), r6(authority), r6(creator), r6(lister), r6(authority - creator - lister));
}

export function marketFees(marketId: number) {
  const f = db
    .prepare(
      `SELECT COUNT(*) trades, COALESCE(SUM(volume),0) volume, COALESCE(SUM(fee),0) fee, COALESCE(SUM(protocol),0) protocol,
              COALESCE(SUM(authority),0) authority, COALESCE(SUM(creator),0) creator, COALESCE(SUM(lister),0) lister, COALESCE(SUM(treasury),0) treasury
         FROM fee_ledger WHERE market_id = ?`,
    )
    .get(marketId) as Record<string, number>;
  const mission = db.prepare("SELECT * FROM creator_missions WHERE market_id = ?").get(marketId) as MissionRow | undefined;
  return { ...f, mission: mission ?? null };
}

/** Book fees for trades recorded before the ledger existed. */
export function backfillFees() {
  const rows = db
    .prepare("SELECT t.sig, t.market_id, t.direction, t.usdc, t.ts FROM trades t LEFT JOIN fee_ledger f ON f.sig = t.sig WHERE f.sig IS NULL")
    .all() as { sig: string; market_id: number; direction: string; usdc: number; ts: number }[];
  for (const t of rows) {
    const m = db.prepare("SELECT * FROM markets WHERE id = ?").get(t.market_id) as unknown as MarketRow | undefined;
    if (m) bookFee(t.sig, m, t.direction, t.usdc, t.ts);
  }
  return rows.length;
}

// ---------------------------------------------------------------- missions

interface MissionRow {
  market_id: number;
  channel_id: string;
  result: "hit" | "miss" | "flagged";
  escrow: number;
  tier: string;
  multiplier: number;
  base: number;
  bonus: number;
  earned: number;
  to_pool: number;
  to_treasury: number;
  ts: number;
}

function history(channelId: string): MissionRow[] {
  return db.prepare("SELECT * FROM creator_missions WHERE channel_id = ? ORDER BY ts DESC, market_id DESC").all(channelId) as unknown as MissionRow[];
}

function streakOf(h: MissionRow[]) {
  let s = 0;
  for (const m of h) {
    if (m.result !== "hit") break;
    s++;
  }
  return s;
}

export function suspension(channelId: string, at = now()) {
  const flagged = history(channelId).filter((m) => m.result === "flagged" && at - m.ts < CREATOR.strikeWindowDays * 86_400);
  if (flagged.length < CREATOR.strikesToSuspend) return { strikes: flagged.length, suspendedUntil: null as number | null };
  const until = flagged[0].ts + CREATOR.suspendDays * 86_400;
  return { strikes: flagged.length, suspendedUntil: until > at ? until : null };
}

/** Called by the keeper once a market is resolved on-chain. Idempotent. */
export function settleMission(m: MarketRow) {
  if (db.prepare("SELECT 1 FROM creator_missions WHERE market_id = ?").get(m.id)) return;
  const escrow = r6((db.prepare("SELECT COALESCE(SUM(creator),0) c FROM fee_ledger WHERE market_id = ?").get(m.id) as { c: number }).c);
  const result: MissionRow["result"] =
    m.outcome_reason === "integrity" || m.outcome_reason === "community_refund" ? "flagged" : m.outcome === "yes" ? "hit" : "miss";
  const prior = history(m.channel_id);
  const susp = suspension(m.channel_id);
  const recent = [result, ...prior.map((p) => p.result)];
  const streak = result === "hit" ? streakOf(prior) + 1 : 0;
  const tier = creatorTier(recent, streak);
  let base = 0;
  let bonus = 0;
  let toPool = 0;
  let toTreasury = 0;
  if (result === "hit" && !susp.suspendedUntil) {
    base = escrow;
    bonus = Math.min(escrow * (tier.multiplier - 1), poolBalance());
    addPool(-bonus);
  } else if (result === "miss" || (result === "hit" && susp.suspendedUntil)) {
    toPool = escrow * CREATOR.missToPool;
    toTreasury = escrow - toPool;
    addPool(toPool);
  } else {
    toTreasury = escrow; // flagged: forfeited to the insurance treasury
  }
  db.prepare(
    `INSERT INTO creator_missions (market_id, channel_id, result, escrow, tier, multiplier, base, bonus, earned, to_pool, to_treasury, ts)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(m.id, m.channel_id, result, escrow, tier.key, tier.multiplier, r6(base), r6(bonus), r6(base + bonus), r6(toPool), r6(toTreasury), now());
  logEvent(m.id, "creator_mission", { result, escrow, tier: tier.key, earned: r6(base + bonus) });
}

// ---------------------------------------------------------------- creator profile

export function creatorProfile(channelId: string) {
  const h = history(channelId);
  const streak = streakOf(h);
  const tier = creatorTier(h.map((x) => x.result), streak);
  const next = CREATOR.tiers[CREATOR.tiers.findIndex((t) => t.key === tier.key) + 1] ?? null;
  const earned = h.reduce((a, x) => a + x.earned, 0);
  const claimed = (db.prepare("SELECT COALESCE(SUM(amount),0) s FROM creator_payouts WHERE channel_id = ?").get(channelId) as { s: number }).s;
  const pending = (
    db
      .prepare(
        "SELECT COALESCE(SUM(f.creator),0) s FROM fee_ledger f JOIN markets m ON m.id = f.market_id WHERE m.channel_id = ? AND f.market_id NOT IN (SELECT market_id FROM creator_missions)",
      )
      .get(channelId) as { s: number }
  ).s;
  const owner = db.prepare("SELECT wallet, verified_ts, method FROM channel_owners WHERE channel_id = ?").get(channelId) as
    | { wallet: string; verified_ts: number; method: string }
    | undefined;
  const info = db
    .prepare("SELECT channel_title title, MAX(channel_avatar) avatar FROM markets WHERE channel_id = ? GROUP BY channel_id")
    .get(channelId) as { title: string; avatar: string | null } | undefined;
  const markets = db
    .prepare("SELECT id FROM markets WHERE channel_id = ? AND status != 'rejected' ORDER BY id DESC")
    .all(channelId) as { id: number }[];
  return {
    channel: { id: channelId, title: info?.title ?? channelId, avatar: info?.avatar ?? null, simulation: isSim(channelId) },
    owner: owner ? { wallet: owner.wallet, verifiedTs: owner.verified_ts, method: owner.method } : null,
    tier: { key: tier.key, multiplier: tier.multiplier, hits: tier.hits, rate: tier.rate, window: tier.window, streak, next },
    ...suspension(channelId),
    totals: {
      missions: h.length,
      hits: h.filter((x) => x.result === "hit").length,
      misses: h.filter((x) => x.result === "miss").length,
      flagged: h.filter((x) => x.result === "flagged").length,
    },
    earnings: { earned: r6(earned), claimed: r6(claimed), claimable: r6(Math.max(0, earned - claimed)), pending: r6(pending) },
    pool: r6(poolBalance()),
    missions: h.slice(0, 50).map((x) => ({
      marketId: x.market_id,
      result: x.result,
      escrow: x.escrow,
      tier: x.tier,
      multiplier: x.multiplier,
      earned: x.earned,
      bonus: x.bonus,
      ts: x.ts,
    })),
    marketIds: markets.map((x) => x.id),
  };
}

// ---------------------------------------------------------------- ownership

export function startVerification(channelId: string, wallet: string) {
  const existing = db
    .prepare("SELECT code, expires_ts FROM channel_verifications WHERE channel_id = ? AND wallet = ?")
    .get(channelId, wallet) as { code: string; expires_ts: number } | undefined;
  if (existing && existing.expires_ts > now()) return existing;
  const code = `hypeline-verify-${crypto.randomBytes(4).toString("hex")}`;
  const expires = now() + CREATOR.verifyCodeTtlDays * 86_400;
  db.prepare(
    "INSERT INTO channel_verifications (channel_id, wallet, code, created_ts, expires_ts) VALUES (?,?,?,?,?) ON CONFLICT(channel_id, wallet) DO UPDATE SET code = excluded.code, created_ts = excluded.created_ts, expires_ts = excluded.expires_ts",
  ).run(channelId, wallet, code, now(), expires);
  return { code, expires_ts: expires };
}

/** Look for the wallet's code on the channel; on success the wallet becomes the owner. */
export async function checkVerification(channelId: string, wallet: string): Promise<{ ok: boolean; reason?: string; method?: string }> {
  const v = db.prepare("SELECT code, expires_ts FROM channel_verifications WHERE channel_id = ? AND wallet = ?").get(channelId, wallet) as
    | { code: string; expires_ts: number }
    | undefined;
  if (!v) return { ok: false, reason: "start" };
  if (v.expires_ts < now()) return { ok: false, reason: "expired" };
  let method: string | null;
  if (isSim(channelId)) method = "simulation";
  else if (channelId.startsWith("xu_")) method = await findXOwnershipCode(channelId, v.code);
  else method = await findOwnershipCode(channelId, v.code);
  if (!method) return { ok: false, reason: "not_found" };
  db.prepare(
    "INSERT INTO channel_owners (channel_id, wallet, verified_ts, method) VALUES (?,?,?,?) ON CONFLICT(channel_id) DO UPDATE SET wallet = excluded.wallet, verified_ts = excluded.verified_ts, method = excluded.method",
  ).run(channelId, wallet, now(), method);
  db.prepare("DELETE FROM channel_verifications WHERE channel_id = ?").run(channelId);
  logEvent(0, "channel_verified", { channel: channelId, wallet, method });
  return { ok: true, method };
}

export async function claimRewards(channelId: string, wallet: string): Promise<{ ok: true; amount: number; tx: string } | { ok: false; reason: string }> {
  const owner = db.prepare("SELECT wallet FROM channel_owners WHERE channel_id = ?").get(channelId) as { wallet: string } | undefined;
  if (!owner || owner.wallet !== wallet) return { ok: false, reason: "not_owner" };
  const p = creatorProfile(channelId);
  const amount = Math.floor(p.earnings.claimable * 1e6) / 1e6;
  if (amount < CREATOR.minClaim) return { ok: false, reason: "too_small" };
  const tx = await chain.payout(wallet, amount);
  db.prepare("INSERT INTO creator_payouts (channel_id, wallet, amount, tx, ts) VALUES (?,?,?,?,?)").run(channelId, wallet, amount, tx, now());
  return { ok: true, amount, tx };
}

export function ownedChannels(wallet: string) {
  return db.prepare("SELECT channel_id FROM channel_owners WHERE wallet = ?").all(wallet) as { channel_id: string }[];
}
