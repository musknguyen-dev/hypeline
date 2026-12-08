/**
 * Oracle feed: every market anyone has listed, the moment it is submitted,
 * with its on-chain footprint (bond payment, pm-AMM market account, creation
 * tx, memo records) and what the oracle is measuring (source, snapshots, hash
 * chain head, integrity score). Public and read-only.
 */
import { isX } from "@hypeline/shared";
import * as chain from "./chain";
import { db, now } from "./db";
import { toDTO, type MarketRow } from "./markets";

export type OracleStage = "submitted" | "onchain" | "trading" | "measuring" | "settled" | "rejected";

const stageOf = (r: MarketRow): OracleStage => {
  if (r.status === "rejected") return "rejected";
  if (r.status === "resolved" || r.status === "voided") return "settled";
  if (!r.pda) return "submitted";
  if (r.status === "live") return "trading";
  return "measuring"; // closed / proposed / voting / disputed: trading is over, the oracle is deciding
};

const platformOf = (r: MarketRow) => (r.target_id.startsWith("demo_") ? "simulation" : isX(r.type) ? "x" : "youtube");

export interface OracleQuery {
  stage?: string;
  platform?: string;
  q?: string;
  /** a single market (the page highlights a listing that was just submitted) */
  id?: number;
  offset: number;
  limit: number;
}

export function oracleFeed(o: OracleQuery) {
  const rows = db.prepare("SELECT * FROM markets ORDER BY created_ts DESC, id DESC").all() as unknown as MarketRow[];
  // one pass over the snapshot table: count, last reading and chain head per target
  const snaps = new Map<string, { n: number; lastTs: number; head: string }>();
  for (const s of db
    .prepare("SELECT target_id, COUNT(*) n, MAX(ts) lastTs, (SELECT hash FROM snapshots s2 WHERE s2.target_id = s.target_id ORDER BY ts DESC LIMIT 1) head FROM snapshots s GROUP BY target_id")
    .all() as { target_id: string; n: number; lastTs: number; head: string }[])
    snaps.set(s.target_id, { n: s.n, lastTs: s.lastTs, head: s.head });
  const records = new Map<number, { kind: string; tx: string | null; hash: string; ts: number }[]>();
  for (const r of db.prepare("SELECT market_id, kind, tx, hash, ts FROM onchain_records WHERE market_id IS NOT NULL ORDER BY ts").all() as {
    market_id: number;
    kind: string;
    tx: string | null;
    hash: string;
    ts: number;
  }[]) {
    const list = records.get(r.market_id) ?? [];
    list.push({ kind: r.kind, tx: r.tx, hash: r.hash, ts: r.ts });
    records.set(r.market_id, list);
  }

  const counts: Record<OracleStage | "all", number> = { all: 0, submitted: 0, onchain: 0, trading: 0, measuring: 0, settled: 0, rejected: 0 };
  const platforms: Record<string, number> = { youtube: 0, x: 0, simulation: 0 };
  const needle = (o.q ?? "").trim().toLowerCase();
  const items = [];
  for (const r of rows) {
    const stage = stageOf(r);
    const platform = platformOf(r);
    counts.all++;
    counts[stage]++;
    if (r.pda) counts.onchain++;
    platforms[platform]++;
    if (o.id && r.id !== o.id) continue;
    if (o.stage && o.stage !== "all" && (o.stage === "onchain" ? !r.pda : stage !== o.stage)) continue;
    if (o.platform && o.platform !== "all" && platform !== o.platform) continue;
    if (needle && ![r.title, r.channel_title, r.target_id, r.proposer ?? "", r.pda ?? "", String(r.id)].some((s) => s.toLowerCase().includes(needle))) continue;
    items.push({ r, stage, platform });
  }

  const page = items.slice(o.offset, o.offset + o.limit).map(({ r, stage, platform }) => ({
    ...toDTO(r),
    stage,
    platform,
    lastError: r.last_error,
    createAttempts: r.create_attempts,
    creationFee: (r as MarketRow & { creation_fee?: number }).creation_fee ?? 0,
    bondAmount: (r as MarketRow & { bond_amount?: number }).bond_amount ?? 0,
    seedUsdc: r.seed_usdc,
    oracle: snaps.get(r.target_id) ?? { n: 0, lastTs: 0, head: "" },
    records: records.get(r.id) ?? [],
  }));

  const totals = db.prepare("SELECT COUNT(*) n, COUNT(DISTINCT target_id) targets FROM snapshots").get() as { n: number; targets: number };
  const anchor = db.prepare("SELECT ts, head, targets, tx FROM anchors ORDER BY id DESC LIMIT 1").get() as
    | { ts: number; head: string; targets: number; tx: string | null }
    | undefined;
  const recordTotals = db.prepare("SELECT COUNT(*) n, SUM(CASE WHEN tx IS NOT NULL THEN 1 ELSE 0 END) confirmed FROM onchain_records").get() as {
    n: number;
    confirmed: number | null;
  };

  // newest oracle events across all markets: listings, memo records and anchors
  const titleOf = new Map(rows.map((r) => [r.id, r.title || r.channel_title]));
  const events = [
    ...rows.slice(0, 30).map((r) => ({ ts: r.created_ts, kind: "listed", marketId: r.id, title: titleOf.get(r.id) ?? "", who: r.proposer, tx: r.bond_tx })),
    ...(
      db.prepare("SELECT market_id, kind, tx, ts FROM onchain_records ORDER BY id DESC LIMIT 30").all() as {
        market_id: number | null;
        kind: string;
        tx: string | null;
        ts: number;
      }[]
    ).map((e) => ({ ts: e.ts, kind: e.kind, marketId: e.market_id, title: e.market_id ? (titleOf.get(e.market_id) ?? "") : "", who: null, tx: e.tx })),
    ...(db.prepare("SELECT ts, targets, tx FROM anchors ORDER BY id DESC LIMIT 10").all() as { ts: number; targets: number; tx: string | null }[]).map((a) => ({
      ts: a.ts,
      kind: "anchor",
      marketId: null,
      title: String(a.targets),
      who: null,
      tx: a.tx,
    })),
  ]
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 40);

  return {
    now: now(),
    keeper: chain.keeperAddress,
    programId: chain.PROGRAM_ID.toBase58(),
    counts,
    platforms,
    snapshots: totals,
    records: { total: recordTotals.n, confirmed: recordTotals.confirmed ?? 0 },
    anchor: anchor ?? null,
    events,
    items: page,
    total: items.length,
    nextOffset: o.offset + page.length < items.length ? o.offset + page.length : null,
  };
}
