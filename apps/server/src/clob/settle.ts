/**
 * On-chain settlement of order-book matches by the keeper.
 *
 * Users approve the keeper as an SPL *delegate* on their token accounts (capped
 * allowance). Each match settles in ONE atomic transaction, so it either
 * happens exactly at the signed prices or not at all:
 *
 * - normal  BUY taker  vs SELL maker: USDC taker→maker, outcome maker→taker, fee taker→treasury
 * - normal  SELL taker vs BUY maker:  outcome taker→maker, USDC maker→taker (minus fee) + fee→treasury
 * - merge   SELL taker vs SELL maker of the other outcome: both tokens → keeper,
 *           keeper redeem_pair (1 USDC per pair, no fee), keeper pays both sellers
 * - amm     the rest of a taker order: input → keeper, keeper swaps on pm-AMM
 *           with a min-output bound, pays the bound to the taker; any surplus
 *           above the bound is refunded right after confirmation
 *
 * Every transaction carries a memo with the order hashes for auditing.
 */
import { createRequire } from "node:module";
import type { MarketAccount } from "@pm-amm/sdk";
import type { PublicKey as PublicKeyT, TransactionInstruction as TxIx } from "@solana/web3.js";
import { BOOK_TAKER_FEE_BPS, DEVNET, FEES, notional } from "@hypeline/shared";
import { client, connection, keeper, keeperUsdcAta, USDC_MINT } from "../chain";
import { db, now } from "../db";
import type { MarketRow } from "../markets";
import { recordFill } from "./store";
import { quote, usdcForShares } from "./amm";
import type { EngineFill } from "./engine";

const require = createRequire(import.meta.url);
const web3 = require("@solana/web3.js") as typeof import("@solana/web3.js");
const spl = require("@solana/spl-token") as typeof import("@solana/spl-token");
const { PublicKey, Transaction, TransactionInstruction, ComputeBudgetProgram } = web3;
const MEMO = new PublicKey(DEVNET.memoProgramId);

/** Fills per transaction (1232-byte limit; the AMM leg needs room for the swap accounts). */
export const FILLS_PER_TX = 4;
/** Extra AMM output headroom: the user gets exactly what was quoted, surplus is refunded. */
const AMM_TOLERANCE = 0.006;
const AMM_FEE = 0.02;

export type Outcome = "YES" | "NO";
export interface Party {
  wallet: string;
  hash: string;
}
export interface TakerInfo extends Party {
  side: "BUY" | "SELL";
  outcome: Outcome;
  price: number; // limit, cents
}
export interface FillOutcome {
  fill: EngineFill | { kind: "amm"; size: string; price: number };
  ok: boolean;
  tx?: string;
  error?: string;
  /** USDC the taker paid (buy) or received (sell), raw, before fee. */
  usdc: bigint;
  fee: bigint;
}

const ata = (mint: PublicKeyT, owner: PublicKeyT) => spl.getAssociatedTokenAddressSync(mint, owner, true);
const pk = (s: string) => new PublicKey(s);
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const feeOf = (usdc: bigint) => ceilDiv(usdc * BigInt(BOOK_TAKER_FEE_BPS), 10_000n);

class Builder {
  ixs: TxIx[] = [];
  private atas = new Set<string>();
  /** delegated amounts each user account must cover, for the pre-flight check */
  needs = new Map<string, { account: PublicKeyT; owner: string; amount: bigint }>();

  ensureAta(owner: PublicKeyT, mint: PublicKeyT) {
    const a = ata(mint, owner);
    const k = a.toBase58();
    if (!this.atas.has(k)) {
      this.atas.add(k);
      this.ixs.push(spl.createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, a, owner, mint));
    }
    return a;
  }
  /** Move `amount` from a user's account with the keeper's delegate authority. */
  pull(owner: string, mint: PublicKeyT, to: PublicKeyT, amount: bigint) {
    if (amount <= 0n) return;
    const from = ata(mint, pk(owner));
    const k = from.toBase58();
    const n = this.needs.get(k);
    this.needs.set(k, { account: from, owner, amount: (n?.amount ?? 0n) + amount });
    this.ixs.push(spl.createTransferCheckedInstruction(from, mint, to, keeper.publicKey, amount, 6));
  }
  /** Move `amount` out of the keeper's own account. */
  pay(mint: PublicKeyT, to: PublicKeyT, amount: bigint) {
    if (amount <= 0n) return;
    this.ixs.push(spl.createTransferCheckedInstruction(ata(mint, keeper.publicKey), mint, to, keeper.publicKey, amount, 6));
  }
  memo(text: string) {
    this.ixs.push(new TransactionInstruction({ programId: MEMO, keys: [], data: Buffer.from(text, "utf8") }));
  }
}

interface ParsedTokenAccount {
  amount: bigint;
  delegate: string | null;
  delegated: bigint;
}
async function readAccounts(keys: PublicKeyT[]) {
  const res = await connection.getMultipleParsedAccounts(keys, { commitment: "confirmed" });
  return res.value.map((a): ParsedTokenAccount | null => {
    const info = (a?.data as { parsed?: { info?: Record<string, unknown> } } | undefined)?.parsed?.info;
    if (!info) return null;
    const ta = info.tokenAmount as { amount: string };
    const da = info.delegatedAmount as { amount: string } | undefined;
    return { amount: BigInt(ta.amount), delegate: (info.delegate as string) ?? null, delegated: BigInt(da?.amount ?? "0") };
  });
}

/** Which owners cannot cover what this transaction pulls from them (missing allowance or balance). */
async function shortfalls(b: Builder) {
  const needs = [...b.needs.values()];
  if (!needs.length) return new Map<string, string>();
  const accts = await readAccounts(needs.map((n) => n.account));
  const bad = new Map<string, string>();
  needs.forEach((n, i) => {
    const a = accts[i];
    if (!a) bad.set(n.owner, "no_token_account");
    else if (a.amount < n.amount) bad.set(n.owner, "insufficient_balance");
    else if (a.delegate !== keeper.publicKey.toBase58()) bad.set(n.owner, "not_approved");
    else if (a.delegated < n.amount) bad.set(n.owner, "allowance_too_low");
  });
  return bad;
}

async function send(b: Builder) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 900_000 }), ...b.ixs);
  tx.feePayer = keeper.publicKey;
  return web3.sendAndConfirmTransaction(connection, tx, [keeper], { commitment: "confirmed", skipPreflight: false });
}

function mints(pda: string) {
  const m = pk(pda);
  return { market: m, YES: client.yesMint(m), NO: client.noMint(m) };
}

/**
 * Settle one taker's book fills (chunked) plus its AMM leg.
 * Returns per-fill results; the caller restores makers of failed fills in the engine.
 */
export async function settle(opts: {
  market: MarketRow;
  acct: MarketAccount;
  taker: TakerInfo;
  fills: EngineFill[];
  ammSize: bigint;
}): Promise<FillOutcome[]> {
  const { market, acct, taker } = opts;
  const mm = mints(market.pda!);
  const out: FillOutcome[] = [];
  const takerPk = pk(taker.wallet);
  const O = mm[taker.outcome];
  const other = mm[taker.outcome === "YES" ? "NO" : "YES"];

  const chunks: EngineFill[][] = [];
  for (let i = 0; i < opts.fills.length; i += FILLS_PER_TX) chunks.push(opts.fills.slice(i, i + FILLS_PER_TX));
  if (!chunks.length && opts.ammSize > 0n) chunks.push([]);

  for (let ci = 0; ci < chunks.length; ci++) {
    let chunk = chunks[ci];
    const withAmm = ci === chunks.length - 1 && opts.ammSize > 0n;
    // build, pre-flight, drop makers that cannot pay, rebuild (at most twice)
    for (let attempt = 0; attempt < 2; attempt++) {
      const b = new Builder();
      const results: FillOutcome[] = [];
      let takerFee = 0n;
      const takerUsdcAta = b.ensureAta(takerPk, USDC_MINT);
      const takerOAta = b.ensureAta(takerPk, O);

      for (const f of chunk) {
        const size = BigInt(f.size);
        const makerPk = pk(f.maker);
        if (taker.side === "BUY") {
          // normal: maker sells O at makerPrice
          const usdc = notional(size, f.makerPrice, true);
          b.pull(taker.wallet, USDC_MINT, b.ensureAta(makerPk, USDC_MINT), usdc);
          b.pull(f.maker, O, takerOAta, size);
          const fee = feeOf(usdc);
          takerFee += fee;
          results.push({ fill: f, ok: true, usdc, fee });
        } else if (f.kind === "normal") {
          // maker buys O at makerPrice; fee comes out of the taker's proceeds
          const usdc = notional(size, f.makerPrice, true);
          const fee = feeOf(usdc);
          b.pull(taker.wallet, O, b.ensureAta(makerPk, O), size);
          b.pull(f.maker, USDC_MINT, takerUsdcAta, usdc - fee);
          b.pull(f.maker, USDC_MINT, keeperUsdcAta, fee);
          results.push({ fill: f, ok: true, usdc, fee });
        } else {
          // merge: taker sells O, maker sells the other outcome; redeem the pair for 1 USDC each
          const keeperO = b.ensureAta(keeper.publicKey, O);
          const keeperOther = b.ensureAta(keeper.publicKey, other);
          b.pull(taker.wallet, O, keeperO, size);
          b.pull(f.maker, other, keeperOther, size);
          b.ixs.push(await client.ix.redeemPair({ signer: keeper.publicKey, market: mm.market, amount: Number(size) }));
          const makerGets = notional(size, f.makerPrice, false);
          const takerGross = size - makerGets; // raw USDC: 1 share redeems 1_000_000 raw = 1 USDC
          const fee = feeOf(takerGross);
          b.pay(USDC_MINT, b.ensureAta(makerPk, USDC_MINT), makerGets);
          b.pay(USDC_MINT, takerUsdcAta, takerGross - fee);
          results.push({ fill: f, ok: true, usdc: takerGross, fee });
        }
      }
      if (taker.side === "BUY") b.pull(taker.wallet, USDC_MINT, keeperUsdcAta, takerFee);

      // the AMM leg
      let ammResult: FillOutcome | null = null;
      let ammSurplusMint: PublicKeyT | null = null;
      let ammPromised = 0n;
      if (withAmm) {
        const k = opts.ammSize;
        if (taker.side === "BUY") {
          const x = usdcForShares(acct, taker.outcome, Math.ceil(Number(k) * (1 + AMM_TOLERANCE)));
          // limit check, per share before the AMM fee
          if (x !== null && (x * (1 - AMM_FEE) * 100) / Number(k) <= taker.price + 0.5) {
            // pm-AMM swap needs the signer's YES and NO accounts to both exist
            b.ensureAta(keeper.publicKey, O);
            b.ensureAta(keeper.publicKey, other);
            b.pull(taker.wallet, USDC_MINT, keeperUsdcAta, BigInt(x));
            b.ixs.push(
              await client.ix.swap({
                signer: keeper.publicKey,
                market: mm.market,
                direction: taker.outcome === "YES" ? "usdcToYes" : "usdcToNo",
                amountIn: x,
                minOutput: Number(k),
                creatorAuthority: acct.authority,
              }),
            );
            b.pay(O, takerOAta, k);
            ammSurplusMint = O;
            ammPromised = k;
            ammResult = { fill: { kind: "amm", size: k.toString(), price: Math.round((x * 100) / Number(k)) }, ok: true, usdc: BigInt(x), fee: 0n };
          } else ammResult = { fill: { kind: "amm", size: k.toString(), price: taker.price }, ok: false, error: "amm_price_moved", usdc: 0n, fee: 0n };
        } else {
          const q = quote(acct, taker.outcome === "YES" ? "yesToUsdc" : "noToUsdc", Number(k));
          const minOut = q ? Math.floor(q.out * (1 - AMM_TOLERANCE)) : 0;
          if (q && (minOut / (1 - AMM_FEE) * 100) / Number(k) >= taker.price - 0.5) {
            b.ensureAta(keeper.publicKey, O);
            b.ensureAta(keeper.publicKey, other);
            b.pull(taker.wallet, O, ata(O, keeper.publicKey), k);
            b.ixs.push(
              await client.ix.swap({
                signer: keeper.publicKey,
                market: mm.market,
                direction: taker.outcome === "YES" ? "yesToUsdc" : "noToUsdc",
                amountIn: Number(k),
                minOutput: minOut,
                creatorAuthority: acct.authority,
              }),
            );
            b.pay(USDC_MINT, takerUsdcAta, BigInt(minOut));
            ammSurplusMint = USDC_MINT;
            ammPromised = BigInt(minOut);
            ammResult = { fill: { kind: "amm", size: k.toString(), price: Math.round((minOut * 100) / Number(k)) }, ok: true, usdc: BigInt(minOut), fee: 0n };
          } else ammResult = { fill: { kind: "amm", size: k.toString(), price: taker.price }, ok: false, error: "amm_price_moved", usdc: 0n, fee: 0n };
        }
      }

      b.memo(`hypeline:fill:t${taker.hash.slice(0, 12)}${chunk.map((f) => `:m${f.makerHash.slice(0, 12)}`).join("")}${ammResult?.ok ? ":amm" : ""}`);

      // pre-flight: does everybody have the balance + allowance this transaction pulls?
      const bad = await shortfalls(b);
      if (bad.has(taker.wallet)) {
        const err = `taker_${bad.get(taker.wallet)}`;
        for (const r of results) out.push({ ...r, ok: false, error: err });
        if (ammResult) out.push({ ...ammResult, ok: false, error: err });
        break;
      }
      const badMakers = chunk.filter((f) => bad.has(f.maker));
      if (badMakers.length && attempt === 0) {
        for (const f of badMakers) out.push({ fill: f, ok: false, error: `maker_${bad.get(f.maker)}`, usdc: 0n, fee: 0n });
        chunk = chunk.filter((f) => !bad.has(f.maker));
        if (!chunk.length && !withAmm) break;
        continue; // rebuild without them
      }

      const nothing = !chunk.length && !(ammResult?.ok);
      if (nothing) {
        if (ammResult) out.push(ammResult);
        break;
      }
      try {
        const sig = await send(b);
        for (const r of results) out.push({ ...r, tx: sig });
        if (ammResult) out.push({ ...ammResult, tx: ammResult.ok ? sig : undefined });
        if (ammResult?.ok && ammSurplusMint) void refundSurplus(sig, taker.wallet, ammSurplusMint, ammPromised, taker.side === "BUY" ? 0n : 0n);
      } catch (e) {
        const msg = (e as Error).message.slice(0, 160);
        for (const r of results) out.push({ ...r, ok: false, error: `tx_failed: ${msg}` });
        if (ammResult) out.push({ ...ammResult, ok: false, error: `tx_failed: ${msg}` });
      }
      break;
    }
  }
  return out;
}

/**
 * The AMM leg delivered exactly the promised amount; the swap usually yields a
 * little more (the tolerance). Send that surplus to the taker so the keeper
 * never keeps user value.
 */
async function refundSurplus(sig: string, wallet: string, mint: PublicKeyT, promised: bigint, _unused: bigint) {
  try {
    const tx = await connection.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    const keeperAta = ata(mint, keeper.publicKey).toBase58();
    const keys = tx?.transaction.message.getAccountKeys().staticAccountKeys.map((k) => k.toBase58()) ?? [];
    const idx = keys.indexOf(keeperAta);
    const pre = tx?.meta?.preTokenBalances?.find((b) => b.accountIndex === idx)?.uiTokenAmount.amount;
    const post = tx?.meta?.postTokenBalances?.find((b) => b.accountIndex === idx)?.uiTokenAmount.amount;
    // an account created inside this transaction has no "pre" entry: it started at 0
    if (post === undefined || idx < 0) return;
    const preAmount = pre ?? "0";
    // keeper's net gain on this mint in the tx = swap output − promised (+ book fees when mint is USDC)
    let surplus = BigInt(post) - BigInt(preAmount);
    if (mint.equals(USDC_MINT)) {
      const fees = db.prepare("SELECT COALESCE(SUM(CAST(fee AS INTEGER)),0) f FROM clob_fills WHERE tx = ? AND kind != 'amm'").get(sig) as { f: number };
      surplus -= BigInt(fees.f);
    }
    if (surplus <= 0n) return;
    const to = ata(mint, pk(wallet));
    const b = new Builder();
    b.ensureAta(pk(wallet), mint);
    b.pay(mint, to, surplus);
    b.memo(`hypeline:refund:${sig.slice(0, 16)}`);
    const rsig = await send(b);
    db.prepare("INSERT INTO clob_refunds (fill_tx, wallet, mint, amount, tx, ts) VALUES (?,?,?,?,?,?)").run(sig, wallet, mint.toBase58(), surplus.toString(), rsig, now());
    void promised;
  } catch (e) {
    console.warn("[clob] surplus refund failed", sig, (e as Error).message);
  }
}

/** Book-fill fees go to Hypeline in full (no pm-AMM protocol share); same creator/lister/treasury split. */
export function bookClobFee(sig: string, m: MarketRow, volumeUsdc: number, feeUsdc: number) {
  if (feeUsdc <= 0) return;
  const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
  const lister = m.proposer ? feeUsdc * FEES.split.lister : 0;
  const creator = feeUsdc * FEES.split.creator;
  db.prepare(
    "INSERT OR IGNORE INTO fee_ledger (sig, market_id, ts, volume, fee, protocol, authority, creator, lister, treasury) VALUES (?,?,?,?,?,?,?,?,?,?)",
  ).run(sig, m.id, now(), volumeUsdc, r6(feeUsdc), 0, r6(feeUsdc), r6(creator), r6(lister), r6(feeUsdc - creator - lister));
}

/** Record a settled fill for both sides in the shared `trades` table (portfolio, leaderboard, activity). */
export function recordTrade(sig: string, m: MarketRow, wallet: string, outcome: Outcome, side: "BUY" | "SELL", shares: bigint, usdc: bigint, price: number) {
  const dir = `${side === "BUY" ? "buy" : "sell"}_${outcome.toLowerCase()}`;
  const s = Number(shares) / 1e6;
  const u = Number(usdc) / 1e6;
  db.prepare("INSERT OR IGNORE INTO trades (sig, market_id, wallet, direction, usdc, yes_delta, no_delta, price, ts) VALUES (?,?,?,?,?,?,?,?,?)").run(
    sig,
    m.id,
    wallet,
    dir,
    side === "BUY" ? u : -u,
    outcome === "YES" ? (side === "BUY" ? s : -s) : 0,
    outcome === "NO" ? (side === "BUY" ? s : -s) : 0,
    price / 100,
    now(),
  );
}

export { recordFill };
