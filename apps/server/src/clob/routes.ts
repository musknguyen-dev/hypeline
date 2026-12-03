/**
 * Order-book API (mounted at /api/clob).
 *
 * Placing an order: the wallet signs the order message (packages/shared
 * orders.ts); we verify the signature, the cancel-all nonce and the user's
 * allowance, ask the Rust engine to match it (book + AMM ladder), then settle
 * every fill on-chain atomically (settle.ts). Matches for one market are
 * processed one at a time so the book and the chain never disagree.
 */
import { createRequire } from "node:module";
import { Hono } from "hono";
import { z } from "zod";
import { BOOK_TAKER_FEE_BPS, notional, orderHash, orderMessageBytes, validateOrder, type Order } from "@hypeline/shared";
import { client, keeper, USDC_MINT } from "../chain";
import { db, logEvent, now } from "../db";
import { getMarket, invalidateMarketList, recordPrice, type MarketRow } from "../markets";
import { requireAuth, sessionWallet } from "../auth";
import { ammDepth, invalidateAccount, ladder, marketAccount, marketState } from "./amm";
import { engine, EngineError, startEngine, type EngineFill, type MatchResult } from "./engine";
import { bookClobFee, recordTrade, settle } from "./settle";
import { settleViaContract } from "./settle-contract";
import { authorityPda, contractReady, EXCHANGE_ID, initExchange, onchainNonce, setMarketPaused } from "./exchange";
import { getOrder, insertOrder, lastTradePrice, openOrders, recentFills, recordFill, setOrderState, type OrderRow } from "./store";

const require = createRequire(import.meta.url);
const nacl = require("tweetnacl") as typeof import("tweetnacl");
const bs58 = require("bs58") as { default?: { decode(s: string): Uint8Array }; decode?(s: string): Uint8Array };
const b58decode = (s: string) => (bs58.default ?? (bs58 as { decode(s: string): Uint8Array })).decode(s);
const web3 = require("@solana/web3.js") as typeof import("@solana/web3.js");
const spl = require("@solana/spl-token") as typeof import("@solana/spl-token");

type Env = { Variables: { wallet: string } };
export const clob = new Hono<Env>();

let ready = false;
/** Settlement mode: the on-chain exchange program once deployed, else keeper delegate. */
let contract = false;
const delegate = () => (contract ? authorityPda() : keeper.publicKey).toBase58();
const currentNonce = async (w: string) => (contract ? onchainNonce(w) : nonceOf(w));

async function enableContract() {
  try {
    contract = (await contractReady()) || (process.env.EXCHANGE_INIT === "1" && (await initExchange()));
  } catch (e) {
    console.warn("[clob] exchange program unavailable", (e as Error).message);
    contract = false;
  }
  if (!contract) return;
  // orders signed before the switch were approved to the keeper: retire them once
  const migrated = db.prepare("SELECT value FROM kv WHERE key = 'clob_contract_since'").get() as { value: string } | undefined;
  if (!migrated) {
    for (const o of openOrders()) {
      await engine.cancel(o.hash, o.maker).catch(() => {});
      setOrderState(o.hash, { status: "cancelled", reason: "upgraded_to_contract" });
    }
    db.prepare("INSERT OR REPLACE INTO kv (key, value) VALUES ('clob_contract_since', ?)").run(String(now()));
  }
  console.log(`[clob] settling through the exchange program; users approve ${authorityPda().toBase58()}`);
}

export async function startClob() {
  await enableContract();
  ready = await startEngine().catch((e) => {
    console.warn("[clob] engine failed to start", (e as Error).message);
    return false;
  });
  setInterval(() => void syncHalts(), 10_000).unref();
  void syncHalts();
}

db.exec("CREATE TABLE IF NOT EXISTS clob_nonces (wallet TEXT PRIMARY KEY, nonce INTEGER NOT NULL)");
const nonceOf = (w: string) => (db.prepare("SELECT nonce FROM clob_nonces WHERE wallet = ?").get(w) as { nonce: number } | undefined)?.nonce ?? 0;

// ---------------------------------------------------------------- per-market queue

const queues = new Map<number, Promise<unknown>>();
function serial<T>(marketId: number, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(marketId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  queues.set(
    marketId,
    next.catch(() => {}),
  );
  return next;
}

// ---------------------------------------------------------------- helpers

const tradable = (m: MarketRow) => m.status === "live" && !!m.pda && now() < m.close_ts;

/** What an open order still needs from the wallet: USDC for buys (book or AMM), tokens for sells. */
function need(o: { side: string; outcome: string; price: number; remaining: bigint }) {
  if (o.side === "SELL") return { mint: o.outcome as "YES" | "NO", amount: o.remaining };
  // worst case: everything fills at the limit and pays the higher (AMM) fee
  const usdc = notional(o.remaining, o.price, true);
  return { mint: "USDC" as const, amount: usdc + (usdc * 210n) / 10_000n };
}

async function walletState(wallet: string, m: MarketRow) {
  const owner = new web3.PublicKey(wallet);
  const market = new web3.PublicKey(m.pda!);
  const mintOf = { USDC: USDC_MINT, YES: client.yesMint(market), NO: client.noMint(market) } as const;
  const keys = (["USDC", "YES", "NO"] as const).map((k) => spl.getAssociatedTokenAddressSync(mintOf[k], owner, true));
  const accts = await client.connection.getMultipleParsedAccounts(keys, { commitment: "confirmed" });
  const state = {} as Record<"USDC" | "YES" | "NO", { mint: string; account: string; balance: string; delegated: string; approved: boolean }>;
  const activeDelegate = delegate();
  (["USDC", "YES", "NO"] as const).forEach((k, i) => {
    const info = (accts.value[i]?.data as { parsed?: { info?: Record<string, unknown> } } | undefined)?.parsed?.info;
    const delegate = (info?.delegate as string | undefined) ?? null;
    state[k] = {
      mint: mintOf[k].toBase58(),
      account: keys[i].toBase58(),
      balance: (info?.tokenAmount as { amount: string } | undefined)?.amount ?? "0",
      delegated: delegate === activeDelegate ? ((info?.delegatedAmount as { amount: string } | undefined)?.amount ?? "0") : "0",
      approved: delegate === activeDelegate,
    };
  });
  // allowance already committed to this wallet's other open orders on the same accounts
  const committed = { USDC: 0n, YES: 0n, NO: 0n };
  for (const o of openOrders({ maker: wallet })) {
    const n = need({ side: o.side, outcome: o.outcome, price: o.price, remaining: BigInt(o.remaining) });
    if (n.mint === "USDC" || o.market_id === m.id) committed[n.mint] += n.amount;
  }
  return { state, committed };
}

// ---------------------------------------------------------------- read

clob.get("/config", (c) =>
  c.json({ ready, mode: contract ? "contract" : "keeper", program: contract ? EXCHANGE_ID.toBase58() : null, delegate: delegate(), takerFeeBps: BOOK_TAKER_FEE_BPS, ammFeeBps: 200, tickCents: 1 }),
);

clob.get("/markets/:id/book", async (c) => {
  const m = getMarket(Number(c.req.param("id")));
  if (!m) return c.json({ error: "Market not found" }, 404);
  const [book, acct] = await Promise.all([
    ready ? engine.book(m.id, 25).catch(() => null) : null,
    m.pda ? marketAccount(m.pda).catch(() => null) : null,
  ]);
  const amm = acct && !marketState(acct).expired && !marketState(acct).resolved ? ammDepth(acct) : null;
  c.header("Cache-Control", "no-store");
  return c.json({
    marketId: m.id,
    tradable: tradable(m) && !book?.halted,
    book: book ?? { yes: { bids: [], asks: [] }, no: { bids: [], asks: [] } },
    amm,
    last: lastTradePrice(m.id) ?? null,
    trades: recentFills(m.id, 30),
  });
});

clob.get("/nonce", async (c) => {
  const w = sessionWallet(c) ?? c.req.query("wallet");
  return c.json({ nonce: w ? await currentNonce(w) : 0 });
});

clob.get("/me/orders", requireAuth, (c) => {
  const marketId = c.req.query("marketId") ? Number(c.req.query("marketId")) : undefined;
  return c.json(openOrders({ maker: c.get("wallet"), marketId }));
});

clob.get("/me/allowance", requireAuth, async (c) => {
  const m = getMarket(Number(c.req.query("marketId")));
  if (!m?.pda) return c.json({ error: "Market not found" }, 404);
  const { state, committed } = await walletState(c.get("wallet"), m);
  return c.json({ delegate: delegate(), accounts: state, committed: Object.fromEntries(Object.entries(committed).map(([k, v]) => [k, v.toString()])) });
});

// ---------------------------------------------------------------- place

const orderBody = z.object({
  side: z.enum(["BUY", "SELL"]),
  outcome: z.enum(["YES", "NO"]),
  size: z.string().regex(/^\d{1,20}$/),
  price: z.number().int(),
  marketId: z.number().int(),
  expiry: z.number().int(),
  nonce: z.number().int(),
  salt: z.number().int(),
  signature: z.string().min(40).max(120),
  tif: z.enum(["GTC", "IOC", "FOK"]).default("GTC"),
  postOnly: z.boolean().default(false),
});

clob.post("/orders", requireAuth, async (c) => {
  if (!ready) return c.json({ error: "Order book is starting, try again in a moment" }, 503);
  const wallet = c.get("wallet");
  const b = orderBody.parse(await c.req.json());
  const order: Order = { side: b.side, outcome: b.outcome, size: BigInt(b.size), price: b.price, marketId: b.marketId, expiry: b.expiry, nonce: b.nonce, salt: b.salt };
  const bad = validateOrder(order);
  if (bad) return c.json({ error: bad }, 400);
  const m = getMarket(order.marketId);
  if (!m) return c.json({ error: "Market not found" }, 404);
  if (!tradable(m)) return c.json({ error: "market_not_tradable" }, 409);
  if (order.expiry <= now()) return c.json({ error: "expired" }, 400);
  if (order.nonce !== (await currentNonce(wallet))) return c.json({ error: "stale_nonce" }, 409);

  // the wallet must have signed exactly this order
  let sigOk = false;
  try {
    sigOk = nacl.sign.detached.verify(orderMessageBytes(order), b58decode(b.signature), new web3.PublicKey(wallet).toBytes());
  } catch {
    sigOk = false;
  }
  if (!sigOk) return c.json({ error: "bad_signature" }, 401);
  const hash = orderHash(order);
  if (getOrder(hash)) return c.json({ error: "duplicate" }, 409);

  // allowance + balance must cover this order on top of the wallet's other open orders
  const n = need({ side: order.side, outcome: order.outcome, price: order.price, remaining: order.size });
  const { state, committed } = await walletState(wallet, m);
  const acc = state[n.mint];
  const required = committed[n.mint] + n.amount;
  if (BigInt(acc.balance) < n.amount) return c.json({ error: "insufficient_balance", mint: n.mint, required: n.amount.toString(), balance: acc.balance }, 409);
  if (BigInt(acc.delegated) < required)
    return c.json({ error: "approval_needed", mint: n.mint, mintAddress: acc.mint, account: acc.account, delegate: delegate(), required: required.toString(), delegated: acc.delegated }, 409);

  return serial(m.id, async () => {
    const acct = await marketAccount(m.pda!, 0);
    if (!acct) return c.json({ error: "market_unavailable" }, 503);
    const amm = b.postOnly ? [] : ladder(acct, order.outcome, order.side);
    let res: MatchResult;
    try {
      res = await engine.place({
        side: order.side, outcome: order.outcome, size: b.size, price: order.price, marketId: order.marketId, expiry: order.expiry,
        nonce: order.nonce, salt: order.salt, hash, maker: wallet, tif: b.tif, postOnly: b.postOnly, amm,
      });
    } catch (e) {
      return c.json({ error: e instanceof EngineError ? e.code : "engine_unavailable" }, e instanceof EngineError ? 400 : 503);
    }
    for (const h of res.expired) setOrderState(h, { status: "expired" });

    insertOrder({
      hash, maker: wallet, market_id: m.id, outcome: order.outcome, side: order.side, price: order.price, size: b.size,
      remaining: res.rested, expiry: order.expiry, nonce: order.nonce, salt: order.salt, signature: b.signature, tif: b.tif,
      post_only: b.postOnly ? 1 : 0, status: BigInt(res.rested) > 0n ? "open" : res.status === "cancelled" ? "cancelled" : "filled",
    });
    if (res.seq !== null) setOrderState(hash, { seq: res.seq });

    const ammSize = res.amm.reduce((a, x) => a + BigInt(x.size), 0n);
    let results: Awaited<ReturnType<typeof settle>> = [];
    if (res.fills.length || ammSize > 0n) {
      try {
        results = contract
          ? await settleViaContract({ market: m, acct, taker: { wallet, hash, signature: b.signature, order }, fills: res.fills, ammSize })
          : await settle({ market: m, acct, taker: { wallet, hash, side: order.side, outcome: order.outcome, price: order.price }, fills: res.fills, ammSize });
      } catch (e) {
        // never leave the engine believing in fills that were not settled: fail them all (makers are restored below)
        const error = `settlement_error: ${(e as Error).message.slice(0, 160)}`;
        console.error("[clob] settlement error", e);
        results = [
          ...res.fills.map((f) => ({ fill: f, ok: false, error, usdc: 0n, fee: 0n })),
          ...(ammSize > 0n ? [{ fill: { kind: "amm" as const, size: ammSize.toString(), price: order.price }, ok: false, error, usdc: 0n, fee: 0n }] : []),
        ];
      }
    }

    let filled = 0n;
    let failedTaker = 0n;
    let usdcTotal = 0n;
    let feeTotal = 0n;
    for (const r of results) {
      const size = BigInt(r.fill.size);
      if (r.fill.kind === "amm") {
        if (r.ok && r.tx) {
          filled += size;
          usdcTotal += r.usdc;
          recordFill({ marketId: m.id, takerHash: hash, makerHash: null, kind: "amm", taker: wallet, maker: null, outcome: order.outcome, takerSide: order.side, price: r.fill.price, size, usdc: r.usdc, fee: 0n, tx: r.tx, status: "settled" });
          recordTrade(`${r.tx}:amm`, m, wallet, order.outcome, order.side, size, r.usdc, r.fill.price);
        } else {
          failedTaker += size;
          recordFill({ marketId: m.id, takerHash: hash, makerHash: null, kind: "amm", taker: wallet, maker: null, outcome: order.outcome, takerSide: order.side, price: r.fill.price, size, usdc: 0n, fee: 0n, tx: null, status: "failed", error: r.error });
        }
        continue;
      }
      const f = r.fill as EngineFill;
      const maker = getOrder(f.makerHash);
      if (r.ok && r.tx) {
        filled += size;
        usdcTotal += r.usdc;
        feeTotal += r.fee;
        recordFill({ marketId: m.id, takerHash: hash, makerHash: f.makerHash, kind: f.kind, taker: wallet, maker: f.maker, outcome: order.outcome, takerSide: order.side, price: f.takerPrice, size, usdc: r.usdc, fee: r.fee, tx: r.tx, status: "settled" });
        if (maker) {
          const left = BigInt(maker.remaining) - size;
          setOrderState(maker.hash, { remaining: left > 0n ? left : 0n, status: left > 0n ? "open" : "filled" });
        }
        const sig = `${r.tx}:${f.makerHash.slice(0, 16)}`;
        recordTrade(`${sig}:t`, m, wallet, order.outcome, order.side, size, r.usdc, f.takerPrice);
        recordTrade(`${sig}:m`, m, f.maker, f.makerOutcome, f.makerSide, size, f.kind === "merge" ? notional(size, f.makerPrice, false) : r.usdc, f.makerPrice);
        bookClobFee(sig, m, Number(r.usdc) / 1e6, Number(r.fee) / 1e6);
      } else {
        failedTaker += size;
        recordFill({ marketId: m.id, takerHash: hash, makerHash: f.makerHash, kind: f.kind, taker: wallet, maker: f.maker, outcome: order.outcome, takerSide: order.side, price: f.takerPrice, size, usdc: 0n, fee: 0n, tx: null, status: "failed", error: r.error });
        // a maker that can no longer pay is cancelled; otherwise it goes back on the book untouched
        if (maker && r.error?.startsWith("maker_")) {
          setOrderState(maker.hash, { status: "cancelled", reason: r.error });
          await engine.cancel(maker.hash, maker.maker).catch(() => {});
        } else if (maker) {
          await engine.restore([{ ...maker, remaining: BigInt(maker.remaining).toString() }]).catch(() => {});
        }
      }
    }

    // a taker GTC order keeps its unfilled part (including failed settlements) on the book
    const restAgain = b.tif === "GTC" ? BigInt(res.rested) + failedTaker : BigInt(res.rested);
    if (b.tif === "GTC" && failedTaker > 0n) {
      const row = getOrder(hash)!;
      await engine.restore([{ ...row, remaining: failedTaker.toString(), seq: row.seq ?? Number.MAX_SAFE_INTEGER }]).catch(() => {});
    }
    setOrderState(hash, {
      remaining: restAgain,
      status: restAgain > 0n ? "open" : filled > 0n ? "filled" : "cancelled",
      reason: failedTaker > 0n ? results.find((r) => !r.ok)?.error ?? null : null,
    });

    if (filled > 0n) {
      invalidateAccount(m.pda!);
      const after = await marketAccount(m.pda!, 0).catch(() => null);
      if (after) recordPrice(m.id, marketState(after).price);
      invalidateMarketList();
      logEvent(m.id, "clob_fill", { taker: wallet, filled: filled.toString(), side: order.side, outcome: order.outcome });
    }

    return c.json({
      hash,
      status: restAgain > 0n ? (filled > 0n ? "partial" : "resting") : filled > 0n ? "filled" : "cancelled",
      filled: filled.toString(),
      rested: restAgain.toString(),
      usdc: usdcTotal.toString(),
      fee: feeTotal.toString(),
      fills: results.map((r) => ({ kind: r.fill.kind, size: r.fill.size, price: "takerPrice" in r.fill ? r.fill.takerPrice : r.fill.price, ok: r.ok, tx: r.tx ?? null, error: r.error ?? null })),
    });
  });
});

// ---------------------------------------------------------------- cancel

clob.delete("/orders/:hash", requireAuth, async (c) => {
  const o = getOrder(c.req.param("hash"));
  if (!o || o.maker !== c.get("wallet")) return c.json({ error: "not_found" }, 404);
  if (o.status !== "open") return c.json({ ok: true, status: o.status });
  await serial(o.market_id, async () => {
    await engine.cancel(o.hash, o.maker).catch(() => {});
    setOrderState(o.hash, { status: "cancelled", reason: "user" });
  });
  return c.json({ ok: true, status: "cancelled" });
});

/** Cancel everything (optionally one market) and bump the nonce: older signed orders become invalid. */
clob.post("/orders/cancel-all", requireAuth, async (c) => {
  const wallet = c.get("wallet");
  const body = (await c.req.json().catch(() => ({}))) as { marketId?: number };
  const rows = openOrders({ maker: wallet, marketId: body.marketId });
  const markets = [...new Set(rows.map((r) => r.market_id))];
  for (const id of markets)
    await serial(id, async () => {
      await engine.cancelAll(wallet, id).catch(() => {});
      for (const r of rows.filter((x) => x.market_id === id)) setOrderState(r.hash, { status: "cancelled", reason: "user_all" });
    });
  if (!body.marketId) db.prepare("INSERT INTO clob_nonces (wallet, nonce) VALUES (?, 1) ON CONFLICT(wallet) DO UPDATE SET nonce = nonce + 1").run(wallet);
  return c.json({ ok: true, cancelled: rows.length, nonce: await currentNonce(wallet) });
});

// ---------------------------------------------------------------- halts

const halted = new Set<number>();
const registered = (id: number) => !!db.prepare("SELECT 1 FROM exchange_markets WHERE market_id = ?").get(id);
/** Stop the book when a market leaves `live` (vote, refund, close, resolution) and cancel its orders. */
async function syncHalts() {
  if (!ready) return;
  const rows = db.prepare("SELECT * FROM markets WHERE status != 'rejected'").all() as unknown as MarketRow[];
  for (const m of rows) {
    const stop = !tradable(m);
    if (stop && !halted.has(m.id)) {
      const open = openOrders({ marketId: m.id });
      if (open.length || m.status === "live") {
        await serial(m.id, async () => {
          await engine.halt(m.id, true).catch(() => {});
          if (contract && registered(m.id)) await setMarketPaused(m.id, true).catch((e) => console.warn("[clob] on-chain pause failed", m.id, (e as Error).message));
          const reason = m.status === "live" ? "market_closed" : `market_${m.status}`; // live but past trading close
          for (const o of open) setOrderState(o.hash, { status: "cancelled", reason });
        });
      }
      halted.add(m.id);
    } else if (!stop && halted.has(m.id)) {
      await engine.halt(m.id, false).catch(() => {});
      if (contract && registered(m.id)) await setMarketPaused(m.id, false).catch(() => {});
      halted.delete(m.id);
    }
  }
}

export type { OrderRow };
