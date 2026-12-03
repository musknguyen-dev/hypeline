/**
 * Order-book records. Node is the system of record for orders and fills; the
 * Rust engine holds the live book in memory and is rebuilt from here on start.
 */
import { db, now } from "../db";

db.exec(`
CREATE TABLE IF NOT EXISTS clob_orders (
  hash TEXT PRIMARY KEY,
  maker TEXT NOT NULL,
  market_id INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  side TEXT NOT NULL,
  price INTEGER NOT NULL,
  size TEXT NOT NULL,
  remaining TEXT NOT NULL,
  expiry INTEGER NOT NULL,
  nonce INTEGER NOT NULL,
  salt INTEGER NOT NULL,
  signature TEXT NOT NULL,
  tif TEXT NOT NULL,
  post_only INTEGER NOT NULL DEFAULT 0,
  seq INTEGER,
  status TEXT NOT NULL,           -- open | filled | cancelled | expired | rejected
  reason TEXT,
  created_ts INTEGER NOT NULL,
  updated_ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS clob_orders_maker ON clob_orders(maker, status);
CREATE INDEX IF NOT EXISTS clob_orders_market ON clob_orders(market_id, status);

CREATE TABLE IF NOT EXISTS clob_fills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  market_id INTEGER NOT NULL,
  taker_hash TEXT NOT NULL,
  maker_hash TEXT,                -- null for the AMM leg
  kind TEXT NOT NULL,             -- normal | merge | amm
  taker TEXT NOT NULL,
  maker TEXT,
  outcome TEXT NOT NULL,          -- taker's outcome
  taker_side TEXT NOT NULL,
  price INTEGER NOT NULL,         -- cents, taker's terms
  size TEXT NOT NULL,             -- shares raw
  usdc TEXT NOT NULL,             -- raw USDC exchanged by the taker (before fee)
  fee TEXT NOT NULL,
  tx TEXT,
  status TEXT NOT NULL,           -- settled | failed
  error TEXT,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS clob_fills_market ON clob_fills(market_id, ts);
CREATE INDEX IF NOT EXISTS clob_fills_taker ON clob_fills(taker, ts);

CREATE TABLE IF NOT EXISTS clob_refunds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fill_tx TEXT NOT NULL,
  wallet TEXT NOT NULL,
  mint TEXT NOT NULL,
  amount TEXT NOT NULL,
  tx TEXT,
  ts INTEGER NOT NULL
);
`);

export interface OrderRow {
  hash: string;
  maker: string;
  market_id: number;
  outcome: "YES" | "NO";
  side: "BUY" | "SELL";
  price: number;
  size: string;
  remaining: string;
  expiry: number;
  nonce: number;
  salt: number;
  signature: string;
  tif: "GTC" | "IOC" | "FOK";
  post_only: number;
  seq: number | null;
  status: "open" | "filled" | "cancelled" | "expired" | "rejected";
  reason: string | null;
  created_ts: number;
  updated_ts: number;
}

export function insertOrder(o: Omit<OrderRow, "created_ts" | "updated_ts" | "seq" | "reason" | "remaining"> & { remaining?: string }) {
  const t = now();
  db.prepare(
    `INSERT INTO clob_orders (hash, maker, market_id, outcome, side, price, size, remaining, expiry, nonce, salt, signature, tif, post_only, status, created_ts, updated_ts)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(o.hash, o.maker, o.market_id, o.outcome, o.side, o.price, o.size, o.remaining ?? o.size, o.expiry, o.nonce, o.salt, o.signature, o.tif, o.post_only, o.status, t, t);
}

export const getOrder = (hash: string) => db.prepare("SELECT * FROM clob_orders WHERE hash = ?").get(hash) as OrderRow | undefined;

export function setOrderState(hash: string, patch: { remaining?: bigint; status?: OrderRow["status"]; seq?: number | null; reason?: string | null }) {
  const cur = getOrder(hash);
  if (!cur) return;
  db.prepare("UPDATE clob_orders SET remaining = ?, status = ?, seq = ?, reason = ?, updated_ts = ? WHERE hash = ?").run(
    (patch.remaining ?? BigInt(cur.remaining)).toString(),
    patch.status ?? cur.status,
    patch.seq === undefined ? cur.seq : patch.seq,
    patch.reason === undefined ? cur.reason : patch.reason,
    now(),
    hash,
  );
}

export const openOrders = (filter: { maker?: string; marketId?: number } = {}) =>
  db
    .prepare(
      `SELECT * FROM clob_orders WHERE status = 'open' ${filter.maker ? "AND maker = ?" : ""} ${filter.marketId ? "AND market_id = ?" : ""} ORDER BY created_ts DESC`,
    )
    .all(...([filter.maker, filter.marketId].filter((x) => x !== undefined) as (string | number)[])) as unknown as OrderRow[];

export function recordFill(f: {
  marketId: number;
  takerHash: string;
  makerHash: string | null;
  kind: "normal" | "merge" | "amm";
  taker: string;
  maker: string | null;
  outcome: string;
  takerSide: string;
  price: number;
  size: bigint;
  usdc: bigint;
  fee: bigint;
  tx: string | null;
  status: "settled" | "failed";
  error?: string;
}) {
  db.prepare(
    `INSERT INTO clob_fills (market_id, taker_hash, maker_hash, kind, taker, maker, outcome, taker_side, price, size, usdc, fee, tx, status, error, ts)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    f.marketId, f.takerHash, f.makerHash, f.kind, f.taker, f.maker, f.outcome, f.takerSide, f.price,
    f.size.toString(), f.usdc.toString(), f.fee.toString(), f.tx, f.status, f.error ?? null, now(),
  );
}

export const recentFills = (marketId: number, limit = 50) =>
  db
    .prepare("SELECT kind, outcome, taker_side side, price, size, tx, ts FROM clob_fills WHERE market_id = ? AND status = 'settled' ORDER BY id DESC LIMIT ?")
    .all(marketId, limit) as { kind: string; outcome: string; side: string; price: number; size: string; tx: string; ts: number }[];

export const lastTradePrice = (marketId: number) =>
  db.prepare("SELECT outcome, price FROM clob_fills WHERE market_id = ? AND status = 'settled' AND kind != 'amm' ORDER BY id DESC LIMIT 1").get(marketId) as
    | { outcome: string; price: number }
    | undefined;
