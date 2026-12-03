/**
 * Deposits: how a wallet gets mUSDC (the trading currency) onto Hypeline.
 *
 *  - Free test funds: a small daily mUSDC drip from the treasury (the public
 *    pm-AMM faucet is tried first by the browser; this is the fallback).
 *  - Deposit SOL: the user signs a plain SystemProgram transfer of devnet SOL
 *    to the treasury; the server reads that transaction on-chain, checks the
 *    signer, recipient and amount, and pays mUSDC at a fixed rate. Each
 *    signature is credited at most once (primary key), and a deposit the
 *    treasury cannot cover is refunded in SOL.
 *  - Transfer: any wallet can send mUSDC to the user's address directly.
 */
import { Hono } from "hono";
import { z } from "zod";
import { DEVNET } from "@hypeline/shared";
import * as chain from "./chain";
import { db, now } from "./db";
import { requireAuth, sessionWallet } from "./auth";

const num = (v: string | undefined, d: number) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : d);
export const DEPOSIT = {
  usdcPerSol: num(process.env.DEPOSIT_USDC_PER_SOL, 100),
  minSol: num(process.env.DEPOSIT_MIN_SOL, 0.01),
  maxSol: num(process.env.DEPOSIT_MAX_SOL, 2),
  /** mUSDC the treasury always keeps for itself (market seeds, bond refunds, rewards). */
  reserve: num(process.env.DEPOSIT_RESERVE_USDC, 50),
  freeAmount: num(process.env.DEPOSIT_FREE_USDC, 25),
  freeEverySecs: num(process.env.DEPOSIT_FREE_EVERY_SECS, 24 * 3600),
  freePerHour: num(process.env.DEPOSIT_FREE_PER_HOUR, 60),
};

db.exec(`CREATE TABLE IF NOT EXISTS deposits (
  sig TEXT PRIMARY KEY,
  wallet TEXT NOT NULL,
  kind TEXT NOT NULL,           -- 'sol' | 'free'
  sol REAL NOT NULL DEFAULT 0,
  usdc REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL,         -- 'pending' | 'paid' | 'refunded' | 'failed'
  payout_tx TEXT,
  error TEXT,
  ts INTEGER NOT NULL
)`);
db.exec("CREATE INDEX IF NOT EXISTS deposits_wallet ON deposits (wallet, kind, ts)");

/** One payout at a time, so two deposits can never both spend the same treasury balance. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

const round2 = (n: number) => Math.floor(n * 100 + 1e-9) / 100;

async function available() {
  const b = await chain.balances();
  return { usdc: Math.max(0, round2(b.usdc - DEPOSIT.reserve)), sol: b.sol };
}

function nextFreeAt(wallet: string) {
  const r = db.prepare("SELECT MAX(ts) t FROM deposits WHERE wallet = ? AND kind = 'free' AND status = 'paid'").get(wallet) as { t: number | null };
  return r.t ? r.t + DEPOSIT.freeEverySecs : 0;
}

/** SOL that `sig` moved from `wallet` (the fee payer / signer) to the treasury, read from the confirmed transaction. */
async function solSent(sig: string, wallet: string): Promise<number | string> {
  let t = null;
  for (let i = 0; i < 8 && !t; i++) {
    t = await chain.connection.getParsedTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    if (!t) await new Promise((r) => setTimeout(r, 1500));
  }
  if (!t) return "transaction not found";
  if (t.meta?.err) return "transaction failed";
  const keys = t.transaction.message.accountKeys;
  if (keys[0]?.pubkey.toBase58() !== wallet || !keys[0].signer) return "the deposit must be signed by your wallet";
  if ((t.blockTime ?? 0) < now() - 3600) return "transaction too old";
  const treasury = chain.keeper.publicKey.toBase58();
  // only explicit system transfers wallet → treasury count (not fees or rent)
  let lamports = 0;
  for (const ix of t.transaction.message.instructions) {
    if (!("parsed" in ix) || ix.program !== "system") continue;
    const p = ix.parsed as { type?: string; info?: { source?: string; destination?: string; lamports?: number } };
    if (p.type === "transfer" && p.info?.source === wallet && p.info.destination === treasury) lamports += p.info.lamports ?? 0;
  }
  if (!lamports) return "no SOL transfer to the treasury in this transaction";
  return lamports / 1e9;
}

export const deposit = new Hono<{ Variables: { wallet: string } }>();

deposit.get("/config", async (c) => {
  const wallet = sessionWallet(c);
  const a = await available().catch(() => ({ usdc: 0, sol: 0 }));
  return c.json({
    treasury: chain.keeper.publicKey.toBase58(),
    mint: DEVNET.usdcMint,
    usdcPerSol: DEPOSIT.usdcPerSol,
    minSol: DEPOSIT.minSol,
    // never quote more SOL than the treasury can pay out in mUSDC
    maxSol: Math.max(0, Math.min(DEPOSIT.maxSol, Math.floor((a.usdc / DEPOSIT.usdcPerSol) * 1000) / 1000)),
    available: a.usdc,
    freeAmount: DEPOSIT.freeAmount,
    freeAt: wallet ? nextFreeAt(wallet) : 0,
  });
});

deposit.get("/history", requireAuth, (c) => {
  const rows = db.prepare("SELECT sig, kind, sol, usdc, status, payout_tx, ts FROM deposits WHERE wallet = ? ORDER BY ts DESC LIMIT 20").all(c.get("wallet"));
  return c.json(rows);
});

/** Free daily test mUSDC. */
deposit.post("/free", requireAuth, async (c) => {
  const wallet = c.get("wallet");
  const at = nextFreeAt(wallet);
  if (at > now()) return c.json({ error: "already_claimed", retryAt: at }, 429);
  const hour = db.prepare("SELECT COUNT(*) n FROM deposits WHERE kind = 'free' AND ts > ?").get(now() - 3600) as { n: number };
  if (hour.n >= DEPOSIT.freePerHour) return c.json({ error: "busy" }, 429);
  return serial(async () => {
    if (nextFreeAt(wallet) > now()) return c.json({ error: "already_claimed", retryAt: nextFreeAt(wallet) }, 429);
    const a = await available();
    if (a.usdc < DEPOSIT.freeAmount) return c.json({ error: "treasury_empty" }, 503);
    const tx = await chain.payout(wallet, DEPOSIT.freeAmount);
    db.prepare("INSERT INTO deposits (sig, wallet, kind, usdc, status, payout_tx, ts) VALUES (?, ?, 'free', ?, 'paid', ?, ?)").run(`free:${tx}`, wallet, DEPOSIT.freeAmount, tx, now());
    console.log("[deposit.free]", JSON.stringify({ wallet, usdc: DEPOSIT.freeAmount, tx }));
    return c.json({ ok: true, usdc: DEPOSIT.freeAmount, tx, nextAt: now() + DEPOSIT.freeEverySecs });
  });
});

/** Credit a SOL → mUSDC deposit the user already sent to the treasury. */
deposit.post("/sol", requireAuth, async (c) => {
  const wallet = c.get("wallet");
  const body = z.object({ signature: z.string().min(60).max(100) }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "bad_request" }, 400);
  const sig = body.data.signature;

  // claim the signature first: a replay or a concurrent retry finds the row and stops here
  const prev = db.prepare("SELECT wallet, status, usdc, sol, payout_tx FROM deposits WHERE sig = ?").get(sig) as
    | { wallet: string; status: string; usdc: number; sol: number; payout_tx: string | null }
    | undefined;
  if (prev) {
    if (prev.wallet !== wallet) return c.json({ error: "not_yours" }, 403);
    if (prev.status === "paid" || prev.status === "refunded") return c.json({ ok: true, status: prev.status, usdc: prev.usdc, sol: prev.sol, tx: prev.payout_tx });
    if (prev.status === "pending") return c.json({ error: "in_progress" }, 409);
    // 'failed' (verification or payout error): allow a retry below
    db.prepare("DELETE FROM deposits WHERE sig = ? AND status = 'failed'").run(sig);
  }
  try {
    db.prepare("INSERT INTO deposits (sig, wallet, kind, status, ts) VALUES (?, ?, 'sol', 'pending', ?)").run(sig, wallet, now());
  } catch {
    return c.json({ error: "in_progress" }, 409);
  }
  const fail = (error: string, status = 400) => {
    db.prepare("UPDATE deposits SET status = 'failed', error = ? WHERE sig = ?").run(error, sig);
    return c.json({ error }, status as 400);
  };

  let sol: number | string;
  try {
    sol = await solSent(sig, wallet);
  } catch (e) {
    return fail((e as Error).message, 502);
  }
  if (typeof sol === "string") return fail(sol);
  const usdc = round2(Math.min(sol, DEPOSIT.maxSol) * DEPOSIT.usdcPerSol);
  db.prepare("UPDATE deposits SET sol = ?, usdc = ? WHERE sig = ?").run(sol, usdc, sig);

  return serial(async () => {
    const a = await available().catch(() => ({ usdc: 0, sol: 0 }));
    // too small, too large or the treasury cannot cover it: send the SOL back (minus nothing; the keeper pays the fee)
    if (sol < DEPOSIT.minSol || sol > DEPOSIT.maxSol + 1e-9 || usdc <= 0 || a.usdc < usdc) {
      const reason = sol < DEPOSIT.minSol ? "below_min" : sol > DEPOSIT.maxSol + 1e-9 ? "above_max" : "treasury_empty";
      try {
        const tx = await chain.sendSol(wallet, sol);
        db.prepare("UPDATE deposits SET status = 'refunded', usdc = 0, payout_tx = ?, error = ? WHERE sig = ?").run(tx, reason, sig);
        console.log("[deposit.refund]", JSON.stringify({ wallet, sol, reason, tx }));
        return c.json({ ok: true, status: "refunded", reason, sol, tx });
      } catch (e) {
        return fail(`refund failed: ${(e as Error).message}`, 502);
      }
    }
    try {
      const tx = await chain.payout(wallet, usdc);
      db.prepare("UPDATE deposits SET status = 'paid', payout_tx = ? WHERE sig = ?").run(tx, sig);
      console.log("[deposit.sol]", JSON.stringify({ wallet, sol, usdc, tx }));
      return c.json({ ok: true, status: "paid", sol, usdc, tx });
    } catch (e) {
      return fail(`payout failed: ${(e as Error).message}`, 502);
    }
  });
});
