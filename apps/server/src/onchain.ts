/**
 * On-chain audit trail. Every decision the oracle makes is committed to Solana
 * with the SPL Memo program:
 *
 *   memo = "hypeline:v1:<kind>:m<marketId>:<sha256(payload)>"
 *
 * The full payload (market terms, measured value + snapshot hash, vote tally,
 * outcome…) is served by the API; anyone can recompute the SHA-256 of the
 * canonical JSON and compare it with the memo on Solscan, so the record cannot
 * be edited after the fact.
 */
import crypto from "node:crypto";
import * as chain from "./chain";
import { db, eventHooks, now } from "./db";

db.exec(`
CREATE TABLE IF NOT EXISTS onchain_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  market_id INTEGER,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  hash TEXT NOT NULL,
  memo TEXT NOT NULL,
  tx TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS onchain_records_market ON onchain_records(market_id, ts);
`);

/** Event kinds that are committed on-chain. */
export const ONCHAIN_KINDS = new Set([
  "terms", // market terms at listing (with rules version)
  "measured",
  "proposed",
  "vote_opened",
  "vote_closed",
  "resolved",
  "refunded",
  "bond_slashed",
  "creator_mission",
  "channel_verified",
  "vote_cancelled", // a vote voided because the data that triggered it was wrong
]);

/** Deterministic JSON: object keys sorted, so the hash is reproducible. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v ?? null);
}

export function queueRecord(marketId: number | null, kind: string, data: unknown) {
  const payload = { v: 1, kind, market: marketId, ts: now(), data };
  const json = canonical(payload);
  const hash = crypto.createHash("sha256").update(json).digest("hex");
  const memo = `hypeline:v1:${kind}:m${marketId ?? 0}:${hash}`;
  db.prepare("INSERT INTO onchain_records (market_id, kind, payload, hash, memo, ts) VALUES (?,?,?,?,?,?)").run(marketId, kind, json, hash, memo, payload.ts);
}

/** Send pending memos (called by the keeper; retries a few times). */
export async function flushRecords(limit = 8) {
  const rows = db
    .prepare("SELECT id, memo FROM onchain_records WHERE tx IS NULL AND attempts < 5 ORDER BY id LIMIT ?")
    .all(limit) as { id: number; memo: string }[];
  for (const r of rows) {
    try {
      const tx = await chain.anchorMemo(r.memo);
      db.prepare("UPDATE onchain_records SET tx = ? WHERE id = ?").run(tx, r.id);
    } catch (e) {
      db.prepare("UPDATE onchain_records SET attempts = attempts + 1 WHERE id = ?").run(r.id);
      console.warn("[onchain] memo failed", (e as Error).message.slice(0, 120));
    }
  }
}

// commit the oracle's decisions as they are logged
eventHooks.push((marketId, kind, data) => {
  if (kind === "created") {
    // the full terms of the market, frozen at listing
    const m = db.prepare("SELECT * FROM markets WHERE id = ?").get(marketId) as Record<string, unknown> | undefined;
    if (!m) return;
    queueRecord(marketId, "terms", {
      pda: (data as { pda?: string })?.pda ?? m.pda,
      type: m.type,
      target: m.target_id,
      channel: m.channel_id,
      threshold: m.threshold,
      startValue: m.start_value,
      createdTs: m.created_ts,
      closeTs: m.close_ts,
      deadlineTs: m.deadline_ts,
      auditEndTs: m.audit_end_ts,
      disputeEndTs: m.dispute_end_ts,
      proposer: m.proposer,
      creationFee: m.creation_fee ?? 0,
      bond: m.bond_amount ?? null,
      rules: "hypeline-rules-v1",
    });
    return;
  }
  if (ONCHAIN_KINDS.has(kind)) queueRecord(marketId || null, kind, data ?? null);
});

export function recordsFor(marketId: number) {
  return (db.prepare("SELECT kind, payload, hash, memo, tx, ts FROM onchain_records WHERE market_id = ? ORDER BY id").all(marketId) as {
    kind: string;
    payload: string;
    hash: string;
    memo: string;
    tx: string | null;
    ts: number;
  }[]).map((r) => ({ ...r, payload: JSON.parse(r.payload) }));
}

export function recentRecords(limit = 50) {
  return (db.prepare("SELECT market_id, kind, hash, tx, ts FROM onchain_records ORDER BY id DESC LIMIT ?").all(limit) as unknown[]) as {
    market_id: number | null;
    kind: string;
    hash: string;
    tx: string | null;
    ts: number;
  }[];
}

export function recordStats() {
  return db.prepare("SELECT COUNT(*) total, SUM(CASE WHEN tx IS NOT NULL THEN 1 ELSE 0 END) confirmed FROM onchain_records").get() as {
    total: number;
    confirmed: number;
  };
}

/** Commit the terms of markets listed before the audit trail existed. */
export function backfillTerms() {
  const rows = db
    .prepare(
      "SELECT id, pda FROM markets WHERE pda IS NOT NULL AND status != 'rejected' AND id NOT IN (SELECT market_id FROM onchain_records WHERE kind = 'terms' AND market_id IS NOT NULL)",
    )
    .all() as { id: number; pda: string }[];
  for (const r of rows) for (const h of eventHooks) h(r.id, "created", { pda: r.pda });
  return rows.length;
}
