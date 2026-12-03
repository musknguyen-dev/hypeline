/**
 * Client for the on-chain settlement program (programs/hypeline-exchange).
 *
 * Users approve the program's `authority` PDA (not a wallet) as SPL delegate.
 * Every fill is one versioned transaction:
 *   [compute budget, ed25519 verify (taker + maker signatures), fill | amm_fill]
 * The program checks the signatures, prices, nonces, expiry, pauses and
 * per-order fill amounts itself; the keeper only submits and pays fees.
 * Each market gets an address lookup table with its fixed accounts so a fill
 * fits in 1232 bytes.
 */
import { createRequire } from "node:module";
import type { MarketAccount } from "@pm-amm/sdk";
import type { PublicKey as PublicKeyT, TransactionInstruction as TxIx, AddressLookupTableAccount } from "@solana/web3.js";
import { orderMessageBytes, type Order } from "@hypeline/shared";
import { client, connection, keeper, keeperUsdcAta, USDC_MINT } from "../chain";
import { db } from "../db";

const require = createRequire(import.meta.url);
const web3 = require("@solana/web3.js") as typeof import("@solana/web3.js");
const spl = require("@solana/spl-token") as typeof import("@solana/spl-token");
const bs58m = require("bs58");
const bs58 = (bs58m.default ?? bs58m) as { decode(s: string): Uint8Array };
const { PublicKey, TransactionInstruction, SystemProgram, ComputeBudgetProgram, TransactionMessage, VersionedTransaction, AddressLookupTableProgram } = web3;

export const EXCHANGE_ID = new PublicKey(process.env.EXCHANGE_PROGRAM_ID ?? "DKBKuburf46ppdQ9SS1AP5nDkzxGd2GH5to1drLdSngA");
const PM_AMM = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const PROTOCOL_DAO = new PublicKey("4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph");
const ED25519 = new PublicKey("Ed25519SigVerify111111111111111111111111111");
const IX_SYSVAR = new PublicKey("Sysvar1nstructions1111111111111111111111111");
export const FEE_BPS = 100;

const pda = (seeds: (Buffer | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds, EXCHANGE_ID)[0];
export const configPda = () => pda([Buffer.from("config")]);
export const authorityPda = () => pda([Buffer.from("authority")]);
const idLe = (id: number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(id));
  return b;
};
export const marketPda = (id: number) => pda([Buffer.from("market"), idLe(id)]);
export const noncePda = (user: PublicKeyT) => pda([Buffer.from("nonce"), user.toBuffer()]);
export const fillPda = (user: PublicKeyT, hash: string) => pda([Buffer.from("fill"), user.toBuffer(), Buffer.from(hash, "hex")]);
const ata = (mint: PublicKeyT, owner: PublicKeyT) => spl.getAssociatedTokenAddressSync(mint, owner, true);

/** 35-byte order layout (programs/hypeline-exchange/src/order.rs). */
export function packOrder(o: Order) {
  const b = Buffer.alloc(35);
  b[0] = o.side === "BUY" ? 0 : 1;
  b[1] = o.outcome === "YES" ? 0 : 1;
  b.writeBigUInt64LE(o.size, 2);
  b[10] = o.price;
  b.writeBigUInt64LE(BigInt(o.marketId), 11);
  b.writeBigInt64LE(BigInt(o.expiry), 19);
  b.writeUInt32LE(o.nonce, 27);
  b.writeUInt32LE(o.salt, 31);
  return b;
}

/** One ed25519 precompile instruction verifying several (pubkey, signature, message) triples. */
export function ed25519Ix(items: { pubkey: PublicKeyT; signature: string; order: Order }[]) {
  const n = items.length;
  const header = 2 + 14 * n;
  const blobs = items.map((it) => ({ pk: it.pubkey.toBuffer(), sig: Buffer.from(bs58.decode(it.signature)), msg: Buffer.from(orderMessageBytes(it.order)) }));
  const size = header + blobs.reduce((a, b) => a + 32 + 64 + b.msg.length, 0);
  const data = Buffer.alloc(size);
  data[0] = n;
  let cur = header;
  blobs.forEach((b, i) => {
    const pkOff = cur;
    b.pk.copy(data, cur);
    cur += 32;
    const sigOff = cur;
    b.sig.copy(data, cur);
    cur += 64;
    const msgOff = cur;
    b.msg.copy(data, cur);
    cur += b.msg.length;
    const o = 2 + 14 * i;
    data.writeUInt16LE(sigOff, o);
    data.writeUInt16LE(0xffff, o + 2);
    data.writeUInt16LE(pkOff, o + 4);
    data.writeUInt16LE(0xffff, o + 6);
    data.writeUInt16LE(msgOff, o + 8);
    data.writeUInt16LE(b.msg.length, o + 10);
    data.writeUInt16LE(0xffff, o + 12);
  });
  return new TransactionInstruction({ programId: ED25519, keys: [], data });
}

const w = (pubkey: PublicKeyT) => ({ pubkey, isSigner: false, isWritable: true });
const r = (pubkey: PublicKeyT) => ({ pubkey, isSigner: false, isWritable: false });

// ---------------------------------------------------------------- deployment state

let deployed: boolean | null = null;
/** The program is live on devnet and the config is initialized. */
export async function contractReady() {
  if (deployed) return true;
  const [prog, cfg] = await connection.getMultipleAccountsInfo([EXCHANGE_ID, configPda()]);
  deployed = !!prog?.executable && !!cfg && cfg.owner.equals(EXCHANGE_ID);
  return deployed;
}

// ---- Address Lookup Table instructions, encoded by hand with Node's Buffer
// (byte-identical to web3.js, without depending on its u64 codec package).
const ALT_PROGRAM = new PublicKey("AddressLookupTab1e1111111111111111111111111");
const u32le = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const u64le = (n: number | bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};

/** CreateLookupTable (index 0): [u32 0][u64 recent slot][u8 bump]; the table address is a PDA of (authority, slot). */
export function createLookupTableIx(authority: PublicKeyT, slot: number): [TxIx, PublicKeyT] {
  const [table, bump] = PublicKey.findProgramAddressSync([authority.toBuffer(), u64le(slot)], ALT_PROGRAM);
  const ix = new TransactionInstruction({
    programId: ALT_PROGRAM,
    keys: [
      { pubkey: table, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
      { pubkey: authority, isSigner: true, isWritable: true }, // payer
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([u32le(0), u64le(slot), Buffer.from([bump])]),
  });
  return [ix, table];
}

/** ExtendLookupTable (index 2): [u32 2][u64 count][32-byte keys…]. */
export function extendLookupTableIx(table: PublicKeyT, authority: PublicKeyT, addresses: PublicKeyT[]): TxIx {
  return new TransactionInstruction({
    programId: ALT_PROGRAM,
    keys: [
      { pubkey: table, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
      { pubkey: authority, isSigner: true, isWritable: true }, // payer
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([u32le(2), u64le(addresses.length), ...addresses.map((a) => a.toBuffer())]),
  });
}

async function sendLegacy(ixs: TxIx[]) {
  return web3.sendAndConfirmTransaction(connection, new web3.Transaction().add(...ixs), [keeper], { commitment: "confirmed" });
}

/** One-time setup: config (fee, operator = keeper, treasury = keeper mUSDC) + the authority's mUSDC account. */
export async function initExchange() {
  const cfg = configPda();
  if (!(await connection.getAccountInfo(cfg))) {
    const data = Buffer.alloc(3);
    data[0] = 0;
    data.writeUInt16LE(FEE_BPS, 1);
    await sendLegacy([
      new TransactionInstruction({
        programId: EXCHANGE_ID,
        keys: [{ pubkey: keeper.publicKey, isSigner: true, isWritable: true }, w(cfg), r(SystemProgram.programId), r(keeperUsdcAta)],
        data,
      }),
    ]);
  }
  const auth = authorityPda();
  await sendLegacy([spl.createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, ata(USDC_MINT, auth), auth, USDC_MINT)]);
  deployed = null;
  return contractReady();
}

db.exec("CREATE TABLE IF NOT EXISTS exchange_markets (market_id INTEGER PRIMARY KEY, alt TEXT NOT NULL)");

/** Register a market with the program (once), create the authority's YES/NO accounts and the lookup table. */
export async function ensureMarket(marketId: number, pmMarket: string): Promise<PublicKeyT> {
  const row = db.prepare("SELECT alt FROM exchange_markets WHERE market_id = ?").get(marketId) as { alt: string } | undefined;
  if (row) return new PublicKey(row.alt);
  const pm = new PublicKey(pmMarket);
  const mcfg = marketPda(marketId);
  const auth = authorityPda();
  const yes = client.yesMint(pm);
  const no = client.noMint(pm);
  const setup: TxIx[] = [];
  if (!(await connection.getAccountInfo(mcfg))) {
    setup.push(
      new TransactionInstruction({
        programId: EXCHANGE_ID,
        keys: [{ pubkey: keeper.publicKey, isSigner: true, isWritable: true }, r(configPda()), w(mcfg), r(pm), r(SystemProgram.programId)],
        data: Buffer.concat([Buffer.from([1]), idLe(marketId)]),
      }),
    );
  }
  setup.push(
    spl.createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, ata(yes, auth), auth, yes),
    spl.createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, ata(no, auth), auth, no),
  );
  await sendLegacy(setup);

  // lookup table with every fixed account a fill on this market touches.
  // It needs a slot the cluster still lists as recent; load-balanced public RPC
  // nodes can lag, so take a fresh "processed" slot and retry with a new one.
  const acct = await client.fetchMarket(pm);
  const fixed = [
    configPda(), auth, mcfg, IX_SYSVAR, USDC_MINT, yes, no, keeperUsdcAta, spl.TOKEN_PROGRAM_ID, SystemProgram.programId,
    PM_AMM, pm, client.marketVault(pm), ata(USDC_MINT, auth), ata(yes, auth), ata(no, auth), ata(USDC_MINT, PROTOCOL_DAO),
    ata(USDC_MINT, acct!.authority), EXCHANGE_ID, ED25519, ComputeBudgetProgram.programId, spl.ASSOCIATED_TOKEN_PROGRAM_ID,
  ];
  let alt: PublicKeyT | null = null;
  for (let attempt = 1; attempt <= 6 && !alt; attempt++) {
    // a slot a few behind "confirmed": every RPC node behind the load balancer has seen it, and it stays
    // valid for the ~512 slots the ALT program accepts (a "processed" slot can be ahead of the node that simulates)
    const slot = Math.max(0, (await connection.getSlot("confirmed")) - 8 - 4 * attempt);
    const [createIx, key] = createLookupTableIx(keeper.publicKey, slot);
    try {
      await sendLegacy([createIx, extendLookupTableIx(key, keeper.publicKey, fixed)]);
      alt = key;
    } catch (e) {
      // the ALT program reports a stale / future slot as InvalidInstructionData ("… is not a recent slot" in the logs)
      const logs = ((e as { logs?: string[] }).logs ?? []).join(" ");
      if (attempt === 6 || !/not a recent slot|invalid instruction data|blockhash|429/i.test(`${(e as Error).message} ${logs}`)) throw e;
      await new Promise((res) => setTimeout(res, 1200 * attempt));
    }
  }
  if (!alt) throw new Error("lookup table creation failed");
  // a lookup table is usable from the next slot on
  await new Promise((res) => setTimeout(res, 1500));
  db.prepare("INSERT OR REPLACE INTO exchange_markets (market_id, alt) VALUES (?, ?)").run(marketId, alt.toBase58());
  return alt;
}

const altCache = new Map<string, AddressLookupTableAccount>();
async function lookupTable(alt: PublicKeyT) {
  const k = alt.toBase58();
  const c = altCache.get(k);
  if (c) return c;
  for (let i = 0; i < 10; i++) {
    const res = await connection.getAddressLookupTable(alt);
    if (res.value && res.value.state.addresses.length > 0) {
      altCache.set(k, res.value);
      return res.value;
    }
    await new Promise((r2) => setTimeout(r2, 800));
  }
  throw new Error("lookup table not ready");
}

/** Send one versioned transaction (operator = keeper pays). */
export async function sendV0(ixs: TxIx[], alt: PublicKeyT) {
  const table = await lookupTable(alt);
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({ payerKey: keeper.publicKey, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message([table]);
  const tx = new VersionedTransaction(msg);
  tx.sign([keeper]);
  const raw = tx.serialize();
  if (raw.length > 1232) throw new Error(`transaction too large (${raw.length} bytes)`);
  const sig = await connection.sendRawTransaction(raw, { skipPreflight: false });
  const res = await connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error(`transaction failed: ${JSON.stringify(res.value.err)}`);
  return sig;
}

/** On-chain cancel-all nonce of a wallet (0 until the user ever cancels all). */
export async function onchainNonce(user: string) {
  const a = await connection.getAccountInfo(noncePda(new PublicKey(user)));
  return a && a.owner.equals(EXCHANGE_ID) && a.data.length >= 4 ? a.data.readUInt32LE(0) : 0;
}

export interface SignedSide {
  wallet: string;
  order: Order;
  signature: string;
  hash: string;
}

/** fill: taker vs one maker (kind 0 normal, 1 merge). */
export function fillIx(market: { id: number; pm: PublicKeyT; acct: MarketAccount }, taker: SignedSide, maker: SignedSide, size: bigint, kind: 0 | 1) {
  const t = new PublicKey(taker.wallet);
  const m = new PublicKey(maker.wallet);
  const yes = client.yesMint(market.pm);
  const no = client.noMint(market.pm);
  const o = taker.order.outcome === "YES" ? yes : no;
  const other = taker.order.outcome === "YES" ? no : yes;
  const makerMint = kind === 0 ? o : other;
  const auth = authorityPda();
  const data = Buffer.alloc(1 + 35 + 35 + 8 + 1);
  data[0] = 5;
  packOrder(taker.order).copy(data, 1);
  packOrder(maker.order).copy(data, 36);
  data.writeBigUInt64LE(size, 71);
  data[79] = kind;
  const keys = [
    { pubkey: keeper.publicKey, isSigner: true, isWritable: true },
    r(configPda()), w(auth), r(marketPda(market.id)), r(IX_SYSVAR), // authority writable: pm-AMM redeem_pair takes its signer as writable
    r(t), r(m), w(fillPda(t, taker.hash)), w(fillPda(m, maker.hash)), r(noncePda(t)), r(noncePda(m)),
    // merge burns YES + NO (pm-AMM redeem_pair): both mints must be writable
    r(USDC_MINT), kind === 1 ? w(o) : r(o), kind === 1 ? w(other) : r(other),
    w(ata(USDC_MINT, t)), w(ata(o, t)), w(ata(USDC_MINT, m)), w(ata(makerMint, m)),
    w(keeperUsdcAta), r(spl.TOKEN_PROGRAM_ID), r(SystemProgram.programId),
  ];
  if (kind === 1)
    keys.push(r(PM_AMM), r(market.pm), w(client.marketVault(market.pm)), w(ata(yes, auth)), w(ata(no, auth)), w(ata(USDC_MINT, auth)));
  return new TransactionInstruction({ programId: EXCHANGE_ID, keys, data });
}

/** amm_fill: the taker order against pm-AMM (exact output measured on-chain). */
export function ammFillIx(market: { id: number; pm: PublicKeyT; acct: MarketAccount }, taker: SignedSide, amountIn: bigint, minOut: bigint) {
  const t = new PublicKey(taker.wallet);
  const yes = client.yesMint(market.pm);
  const no = client.noMint(market.pm);
  const o = taker.order.outcome === "YES" ? yes : no;
  const auth = authorityPda();
  const data = Buffer.alloc(1 + 35 + 16);
  data[0] = 6;
  packOrder(taker.order).copy(data, 1);
  data.writeBigUInt64LE(amountIn, 36);
  data.writeBigUInt64LE(minOut, 44);
  return new TransactionInstruction({
    programId: EXCHANGE_ID,
    keys: [
      { pubkey: keeper.publicKey, isSigner: true, isWritable: true },
      r(configPda()), w(auth), r(marketPda(market.id)), r(IX_SYSVAR),
      r(t), w(fillPda(t, taker.hash)), r(noncePda(t)),
      r(USDC_MINT), w(yes), w(no), w(ata(USDC_MINT, t)), w(ata(o, t)),
      r(PM_AMM), w(market.pm), w(client.marketVault(market.pm)),
      w(ata(USDC_MINT, auth)), w(ata(yes, auth)), w(ata(no, auth)),
      w(ata(USDC_MINT, PROTOCOL_DAO)), w(ata(USDC_MINT, market.acct.authority)),
      r(spl.TOKEN_PROGRAM_ID), r(SystemProgram.programId),
    ],
    data,
  });
}

/** set_paused (operator): mirrors keeper pauses on-chain. */
export async function setMarketPaused(marketId: number, paused: boolean) {
  const data = Buffer.concat([Buffer.from([2]), idLe(marketId), Buffer.from([paused ? 1 : 0])]);
  return sendLegacy([
    new TransactionInstruction({ programId: EXCHANGE_ID, keys: [{ pubkey: keeper.publicKey, isSigner: true, isWritable: false }, w(configPda()), w(marketPda(marketId))], data }),
  ]);
}

/** Recipient token accounts that do not exist yet (created by the keeper before the fill). */
export async function ensureAtas(pairs: { owner: PublicKeyT; mint: PublicKeyT }[]) {
  const uniq = new Map<string, { owner: PublicKeyT; mint: PublicKeyT; ata: PublicKeyT }>();
  for (const p of pairs) {
    const a = ata(p.mint, p.owner);
    uniq.set(a.toBase58(), { ...p, ata: a });
  }
  const list = [...uniq.values()];
  const infos = await connection.getMultipleAccountsInfo(list.map((x) => x.ata));
  const missing = list.filter((_, i) => !infos[i]);
  if (missing.length) await sendLegacy(missing.map((x) => spl.createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, x.ata, x.owner, x.mint)));
}

export const computeBudget = (units = 600_000) => ComputeBudgetProgram.setComputeUnitLimit({ units });
