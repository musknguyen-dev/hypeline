import { DatabaseSync } from "node:sqlite";
import { env } from "./env";

export const db = new DatabaseSync(env.dbPath);
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  wallet TEXT PRIMARY KEY,
  name TEXT,
  created_ts INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  wallet TEXT NOT NULL,
  expires_ts INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS nonces (
  nonce TEXT PRIMARY KEY,
  wallet TEXT NOT NULL,
  message TEXT NOT NULL,
  expires_ts INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS markets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pda TEXT,
  chain_market_id INTEGER,
  type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  title TEXT NOT NULL,
  channel_title TEXT NOT NULL,
  channel_avatar TEXT,
  thumbnail TEXT NOT NULL,
  threshold INTEGER NOT NULL,
  start_value INTEGER NOT NULL,
  current INTEGER NOT NULL,
  measured INTEGER,
  created_ts INTEGER NOT NULL,
  close_ts INTEGER NOT NULL,
  deadline_ts INTEGER NOT NULL,
  audit_end_ts INTEGER NOT NULL,
  dispute_end_ts INTEGER NOT NULL,
  status TEXT NOT NULL,
  outcome TEXT,
  proposed_outcome TEXT,
  outcome_reason TEXT,
  proposer TEXT,
  model_p REAL NOT NULL,
  price REAL NOT NULL,
  integrity_json TEXT NOT NULL DEFAULT '{"score":0,"level":"clean","signals":[]}',
  create_tx TEXT,
  resolve_tx TEXT,
  bond_tx TEXT,
  bond_status TEXT,
  bond_settle_tx TEXT,
  seed_usdc REAL NOT NULL,
  create_attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  featured INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS markets_status ON markets(status);
CREATE INDEX IF NOT EXISTS markets_target ON markets(target_id);

CREATE TABLE IF NOT EXISTS snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  views INTEGER NOT NULL,
  likes INTEGER NOT NULL,
  comments INTEGER NOT NULL,
  subs INTEGER NOT NULL,
  available INTEGER NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS snapshots_target_ts ON snapshots(target_id, ts);

CREATE TABLE IF NOT EXISTS anchors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  head TEXT NOT NULL,
  targets INTEGER NOT NULL,
  tx TEXT
);

CREATE TABLE IF NOT EXISTS price_history (
  market_id INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  price REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS price_history_market ON price_history(market_id, ts);

CREATE TABLE IF NOT EXISTS trades (
  sig TEXT PRIMARY KEY,
  market_id INTEGER NOT NULL,
  wallet TEXT NOT NULL,
  direction TEXT NOT NULL,
  usdc REAL NOT NULL,
  yes_delta REAL NOT NULL,
  no_delta REAL NOT NULL,
  price REAL NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS trades_market ON trades(market_id, ts);
CREATE INDEX IF NOT EXISTS trades_wallet ON trades(wallet, ts);

CREATE TABLE IF NOT EXISTS disputes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  market_id INTEGER NOT NULL,
  wallet TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL,
  bond_tx TEXT NOT NULL UNIQUE,
  settle_tx TEXT,
  ts INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  market_id INTEGER NOT NULL,
  wallet TEXT NOT NULL,
  body TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS comments_market ON comments(market_id, ts);

CREATE TABLE IF NOT EXISTS used_signatures (
  sig TEXT PRIMARY KEY,
  purpose TEXT NOT NULL,
  ts INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  market_id INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  kind TEXT NOT NULL,
  data TEXT
);
CREATE INDEX IF NOT EXISTS events_market ON events(market_id, ts);
`);

export const now = () => Math.floor(Date.now() / 1000);

/** Listeners notified for every logged event (e.g. the on-chain audit trail). */
export const eventHooks: ((marketId: number, kind: string, data: unknown) => void)[] = [];

export function logEvent(marketId: number, kind: string, data?: unknown) {
  for (const h of eventHooks) {
    try {
      h(marketId, kind, data);
    } catch (e) {
      console.warn("[events] hook failed", (e as Error).message);
    }
  }
  db.prepare("INSERT INTO events (market_id, ts, kind, data) VALUES (?, ?, ?, ?)").run(
    marketId,
    now(),
    kind,
    data === undefined ? null : JSON.stringify(data),
  );
}

export function tx<T>(fn: () => T): T {
  db.exec("BEGIN");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
