/**
 * Client for the Rust matching engine (engine/). In local dev Node starts the
 * release binary itself; in production ENGINE_URL points at the engine service.
 * On start (and whenever the engine restarts) the open orders are replayed from
 * SQLite so the in-memory book is never lost.
 */
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { SERVER_ROOT } from "../env";
import { now } from "../db";
import { openOrders, setOrderState, type OrderRow } from "./store";

const KEY = process.env.ENGINE_KEY || crypto.randomBytes(24).toString("hex");
const PORT = Number(process.env.ENGINE_PORT ?? 8796);
const BASE = process.env.ENGINE_URL ?? `http://127.0.0.1:${PORT}`;
const BIN = path.resolve(SERVER_ROOT, "../../engine/target/release", process.platform === "win32" ? "hypeline-engine.exe" : "hypeline-engine");

export class EngineError extends Error {
  constructor(public code: string, public status: number) {
    super(code);
  }
}

async function call<T>(method: "GET" | "POST", p: string, body?: unknown): Promise<T> {
  const res = await fetch(BASE + p, {
    method,
    headers: { "content-type": "application/json", "x-engine-key": KEY },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  const j = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new EngineError(j.error ?? `engine_${res.status}`, res.status);
  return j;
}

export type Outcome = "YES" | "NO";
export type Side = "BUY" | "SELL";
export interface AmmLevel {
  price: number;
  effBps: number;
  size: string;
}
export interface EngineFill {
  kind: "normal" | "merge";
  makerHash: string;
  maker: string;
  makerOutcome: Outcome;
  makerSide: Side;
  makerPrice: number;
  takerPrice: number;
  size: string;
}
export interface MatchResult {
  hash: string;
  status: "filled" | "partial" | "resting" | "cancelled";
  fills: EngineFill[];
  amm: { price: number; effBps: number; size: string }[];
  filled: string;
  rested: string;
  seq: number | null;
  expired: string[];
}
export interface BookLevel {
  price: number;
  size: string;
  orders: number;
}
export interface BookSnapshot {
  marketId: number;
  halted: boolean;
  yes: { bids: BookLevel[]; asks: BookLevel[] };
  no: { bids: BookLevel[]; asks: BookLevel[] };
}

const toResting = (o: OrderRow) => ({
  hash: o.hash,
  maker: o.maker,
  marketId: o.market_id,
  outcome: o.outcome,
  side: o.side,
  price: o.price,
  size: o.size,
  remaining: o.remaining,
  expiry: o.expiry,
  seq: o.seq ?? 0,
});

export const engine = {
  place: (order: Record<string, unknown>) => call<MatchResult>("POST", "/orders", order),
  cancel: (hash: string, maker: string) => call("POST", "/orders/cancel", { hash, maker }),
  cancelAll: (maker: string, marketId?: number) => call<{ cancelled: string[] }>("POST", "/orders/cancel-all", { maker, marketId }),
  halt: (marketId: number, halted: boolean) => call<{ cancelled: string[] }>("POST", `/markets/${marketId}/halt`, { halted }),
  book: (marketId: number, depth = 30) => call<BookSnapshot>("GET", `/markets/${marketId}/book?depth=${depth}`),
  restore: (orders: OrderRow[]) => call<{ failed: { hash: string; error: string }[] }>("POST", "/orders/restore", orders.map(toResting)),
  health: () => call<{ ok: boolean; orders: number; uptimeSecs: number }>("GET", "/health"),
};

let child: ChildProcess | null = null;
let lastUptime = Infinity;

/** Replay open, unexpired orders into the engine. */
async function rebuild() {
  const t = now();
  const open = openOrders().filter((o) => {
    if (o.expiry > t) return true;
    setOrderState(o.hash, { status: "expired" });
    return false;
  });
  if (!open.length) return;
  const r = await engine.restore(open);
  for (const f of r.failed) setOrderState(f.hash, { status: "cancelled", reason: `restore_${f.error}` });
  console.log(`[clob] restored ${open.length - r.failed.length} open orders into the engine`);
}

export async function startEngine() {
  if (!process.env.ENGINE_URL) {
    if (!fs.existsSync(BIN)) {
      console.warn(`[clob] engine binary missing (${BIN}); run: cargo build --release in engine/`);
      return false;
    }
    child = spawn(BIN, [], {
      env: { ...process.env, ENGINE_PORT: String(PORT), ENGINE_KEY: KEY, ENGINE_HOST: "127.0.0.1" },
      stdio: ["ignore", "inherit", "inherit"],
    });
    child.on("exit", (code) => {
      console.warn(`[clob] engine exited (${code}); restarting in 2s`);
      child = null;
      setTimeout(() => void startEngine(), 2000);
    });
    for (let i = 0; i < 50; i++) {
      try {
        await engine.health();
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  }
  await rebuild();
  // an engine restart (uptime went backwards) means an empty book: replay again
  setInterval(async () => {
    try {
      const h = await engine.health();
      if (h.uptimeSecs < lastUptime && lastUptime !== Infinity) await rebuild();
      lastUptime = h.uptimeSecs;
    } catch {
      /* engine down: the exit handler restarts it */
    }
  }, 10_000).unref();
  return true;
}

process.on("exit", () => child?.kill());
