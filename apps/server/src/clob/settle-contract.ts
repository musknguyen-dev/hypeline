/**
 * Settlement through the on-chain exchange program (exchange.ts). One fill =
 * one atomic transaction that the PROGRAM validates (signatures, prices,
 * nonces, expiry, pauses, fill amounts). The keeper only submits it.
 */
import { createRequire } from "node:module";
import type { MarketAccount } from "@pm-amm/sdk";
import type { PublicKey as PublicKeyT } from "@solana/web3.js";
import { BOOK_TAKER_FEE_BPS, notional, type Order } from "@hypeline/shared";
import { client, connection, USDC_MINT } from "../chain";
import type { MarketRow } from "../markets";
import { quote } from "./amm";
import type { EngineFill } from "./engine";
import { ammFillIx, authorityPda, computeBudget, ed25519Ix, ensureAtas, ensureMarket, fillIx, sendV0, type SignedSide } from "./exchange";
import type { FillOutcome } from "./settle";
import { getOrder } from "./store";

const require = createRequire(import.meta.url);
const web3 = require("@solana/web3.js") as typeof import("@solana/web3.js");
const spl = require("@solana/spl-token") as typeof import("@solana/spl-token");
const { PublicKey } = web3;

const ata = (mint: PublicKeyT, owner: PublicKeyT) => spl.getAssociatedTokenAddressSync(mint, owner, true);
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const feeOf = (usdc: bigint) => ceilDiv(usdc * BigInt(BOOK_TAKER_FEE_BPS), 10_000n);

export const rowToSigned = (row: NonNullable<ReturnType<typeof getOrder>>): SignedSide => ({
  wallet: row.maker,
  hash: row.hash,
  signature: row.signature,
  order: { side: row.side, outcome: row.outcome, size: BigInt(row.size), price: row.price, marketId: row.market_id, expiry: row.expiry, nonce: row.nonce, salt: row.salt } as Order,
});

/** Which wallets cannot cover what a fill pulls (allowance to the program authority, or balance). */
async function shortfalls(needs: { owner: string; mint: PublicKeyT; amount: bigint }[]) {
  const merged = new Map<string, { owner: string; account: PublicKeyT; amount: bigint }>();
  for (const n of needs) {
    if (n.amount <= 0n) continue;
    const account = ata(n.mint, new PublicKey(n.owner));
    const k = account.toBase58();
    const cur = merged.get(k);
    merged.set(k, { owner: n.owner, account, amount: (cur?.amount ?? 0n) + n.amount });
  }
  const list = [...merged.values()];
  const res = await connection.getMultipleParsedAccounts(list.map((l) => l.account), { commitment: "confirmed" });
  const auth = authorityPda().toBase58();
  const bad = new Map<string, string>();
  list.forEach((l, i) => {
    const info = (res.value[i]?.data as { parsed?: { info?: Record<string, unknown> } } | undefined)?.parsed?.info;
    if (!info) return bad.set(l.owner, "no_token_account");
    const amount = BigInt((info.tokenAmount as { amount: string }).amount);
    const delegated = BigInt((info.delegatedAmount as { amount: string } | undefined)?.amount ?? "0");
    if (amount < l.amount) bad.set(l.owner, "insufficient_balance");
    else if (info.delegate !== auth) bad.set(l.owner, "not_approved");
    else if (delegated < l.amount) bad.set(l.owner, "allowance_too_low");
  });
  return bad;
}

/** Net change of `owner`'s token balance for `mint` in a confirmed transaction. */
async function delta(sig: string, owner: string, mint: PublicKeyT) {
  for (let i = 0; i < 5; i++) {
    const tx = await connection.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    if (tx?.meta) {
      const m = mint.toBase58();
      const pick = (bs: typeof tx.meta.postTokenBalances) => BigInt(bs?.find((b) => b.owner === owner && b.mint === m)?.uiTokenAmount.amount ?? "0");
      return pick(tx.meta.postTokenBalances) - pick(tx.meta.preTokenBalances);
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  return 0n;
}

export async function settleViaContract(opts: {
  market: MarketRow;
  acct: MarketAccount;
  taker: SignedSide;
  fills: EngineFill[];
  ammSize: bigint;
}): Promise<FillOutcome[]> {
  const { market, acct, taker } = opts;
  const pm = new PublicKey(market.pda!);
  const alt = await ensureMarket(market.id, market.pda!);
  const mk = { id: market.id, pm, acct };
  const yes = client.yesMint(pm);
  const no = client.noMint(pm);
  const O = taker.order.outcome === "YES" ? yes : no;
  const other = taker.order.outcome === "YES" ? no : yes;
  const takerPk = new PublicKey(taker.wallet);
  const out: FillOutcome[] = [];

  // every account a fill pays into must exist
  const atas: { owner: PublicKeyT; mint: PublicKeyT }[] = [{ owner: takerPk, mint: USDC_MINT }, { owner: takerPk, mint: O }];
  for (const f of opts.fills) {
    const m = new PublicKey(f.maker);
    atas.push({ owner: m, mint: USDC_MINT }, { owner: m, mint: f.kind === "normal" ? O : other });
  }
  await ensureAtas(atas);

  for (const f of opts.fills) {
    const size = BigInt(f.size);
    const row = getOrder(f.makerHash);
    if (!row) {
      out.push({ fill: f, ok: false, error: "maker_missing", usdc: 0n, fee: 0n });
      continue;
    }
    const maker = rowToSigned(row);
    const usdc = f.kind === "normal" ? notional(size, f.makerPrice, true) : size - notional(size, f.makerPrice, false);
    const fee = feeOf(usdc);
    // who pays what in this fill
    const needs =
      taker.order.side === "BUY"
        ? [{ owner: taker.wallet, mint: USDC_MINT, amount: usdc + fee }, { owner: f.maker, mint: O, amount: size }]
        : f.kind === "normal"
          ? [{ owner: taker.wallet, mint: O, amount: size }, { owner: f.maker, mint: USDC_MINT, amount: usdc }]
          : [{ owner: taker.wallet, mint: O, amount: size }, { owner: f.maker, mint: other, amount: size }];
    const bad = await shortfalls(needs);
    if (bad.has(taker.wallet)) {
      out.push({ fill: f, ok: false, error: `taker_${bad.get(taker.wallet)}`, usdc: 0n, fee: 0n });
      continue;
    }
    if (bad.has(f.maker)) {
      out.push({ fill: f, ok: false, error: `maker_${bad.get(f.maker)}`, usdc: 0n, fee: 0n });
      continue;
    }
    try {
      const sig = await sendV0([computeBudget(f.kind === "merge" ? 700_000 : 400_000), ed25519Ix([{ pubkey: takerPk, signature: taker.signature, order: taker.order }, { pubkey: new PublicKey(f.maker), signature: maker.signature, order: maker.order }]), fillIx(mk, taker, maker, size, f.kind === "normal" ? 0 : 1)], alt);
      out.push({ fill: f, ok: true, tx: sig, usdc, fee });
    } catch (e) {
      out.push({ fill: f, ok: false, error: `tx_failed: ${(e as Error).message.slice(0, 160)}`, usdc: 0n, fee: 0n });
    }
  }

  if (opts.ammSize > 0n) {
    const k = Number(opts.ammSize);
    const dir = taker.order.side === "BUY" ? (taker.order.outcome === "YES" ? "usdcToYes" : "usdcToNo") : taker.order.outcome === "YES" ? "yesToUsdc" : "noToUsdc";
    let amountIn: bigint;
    let minOut: bigint;
    if (taker.order.side === "BUY") {
      // the smallest spend that buys the full k shares; the program caps the spend at
      // the signed price × remaining size and keeps any tiny surplus for the taker
      const spendFor = (shares: number) => {
        let lo = 0;
        let hi = Math.max(shares * 2, 2_000_000);
        while ((quote(acct, dir as "usdcToYes", hi)?.out ?? 0) < shares && hi < 1e15) hi *= 2;
        while (hi - lo > 1) {
          const mid = Math.floor((lo + hi) / 2);
          if ((quote(acct, dir as "usdcToYes", mid)?.out ?? 0) >= shares) hi = mid;
          else lo = mid;
        }
        return hi;
      };
      // the off-chain curve port agrees with the program to ~1e-6: aim 0.02% higher so the
      // taker always gets at least k shares, unless that would exceed what the signature allows
      const bookFilled = out.filter((r) => r.ok).reduce((s, r) => s + BigInt(r.fill.size), 0n);
      const remaining = Number(taker.order.size - bookFilled);
      const withHeadroom = spendFor(Math.ceil(k * 1.0002));
      const cap = Math.floor((taker.order.price * remaining) / 98); // program: amount_in * 98 <= price * remaining
      amountIn = BigInt(withHeadroom <= cap ? withHeadroom : Math.min(spendFor(k), cap));
      minOut = BigInt(Math.floor(k * 0.99));
    } else {
      amountIn = opts.ammSize;
      minOut = BigInt(Math.floor((quote(acct, dir as "yesToUsdc", k)?.out ?? 0) * 0.99));
    }
    const bad = await shortfalls([{ owner: taker.wallet, mint: taker.order.side === "BUY" ? USDC_MINT : O, amount: amountIn }]);
    const fill = { kind: "amm" as const, size: opts.ammSize.toString(), price: taker.order.price };
    if (amountIn <= 0n || minOut <= 0n) out.push({ fill, ok: false, error: "amm_too_small", usdc: 0n, fee: 0n });
    else if (bad.has(taker.wallet)) out.push({ fill, ok: false, error: `taker_${bad.get(taker.wallet)}`, usdc: 0n, fee: 0n });
    else {
      try {
        const sig = await sendV0([computeBudget(900_000), ed25519Ix([{ pubkey: takerPk, signature: taker.signature, order: taker.order }]), ammFillIx(mk, taker, amountIn, minOut)], alt);
        // what the program actually paid out, from the confirmed transaction
        const shares = taker.order.side === "BUY" ? await delta(sig, taker.wallet, O) : amountIn;
        const usdc = taker.order.side === "BUY" ? amountIn : await delta(sig, taker.wallet, USDC_MINT);
        out.push({ fill: { ...fill, size: shares.toString(), price: shares > 0n ? Math.round(Number((usdc * 100n) / shares)) : taker.order.price }, ok: true, tx: sig, usdc, fee: 0n });
      } catch (e) {
        out.push({ fill, ok: false, error: `tx_failed: ${(e as Error).message.slice(0, 160)}`, usdc: 0n, fee: 0n });
      }
    }
  }
  return out;
}
