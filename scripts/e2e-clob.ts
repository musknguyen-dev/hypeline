/**
 * End-to-end order-book test on devnet against a running local server.
 *   npx tsx scripts/e2e-clob.ts [marketId]
 *
 * Two fresh wallets (funded by the keeper) go through the real flow: sign in,
 * approve the keeper as delegate, sign orders, and settle every match type:
 *   1. AMM leg      B market-buys YES (routes to pm-AMM)
 *   2. normal fill  A rests a YES bid, B sells into it
 *   3. merge        A rests a NO ask, B sells YES into it (keeper redeems the pair)
 *   4. cancel-all   A rests an order and cancels everything
 * Asserts on-chain balances move exactly as the API reports.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { orderMessageBytes, newSalt, type Order } from "../packages/shared/src/orders";

const require = createRequire(import.meta.url);
const web3 = require("@solana/web3.js") as typeof import("@solana/web3.js");
const spl = require("@solana/spl-token") as typeof import("@solana/spl-token");
const nacl = require("tweetnacl") as typeof import("tweetnacl");
const bs58m = require("bs58");
const bs58 = (bs58m.default ?? bs58m) as { encode(b: Uint8Array): string };

const API = process.env.API ?? "http://localhost:8795/api";
const MARKET = Number(process.argv[2] ?? 20);
const RPC = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const USDC = new web3.PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const conn = new web3.Connection(RPC, "confirmed");
const keeper = web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.resolve("apps/server/keeper-wallet.json"), "utf8"))));
const SH = 1_000_000n;
/** Who users approve: the exchange program authority (contract mode) or the keeper. */
let DELEGATE = keeper.publicKey;
let MODE = "keeper";

let failures = 0;
const check = (cond: boolean, label: string, extra?: unknown) => {
  console.log(`${cond ? "  ✓" : "  ✗"} ${label}${extra !== undefined ? `  ${JSON.stringify(extra)}` : ""}`);
  if (!cond) failures++;
};

class User {
  kp = web3.Keypair.generate();
  cookie = "";
  constructor(public name: string) {}
  get wallet() {
    return this.kp.publicKey.toBase58();
  }
  async api<T = any>(method: string, p: string, body?: unknown): Promise<{ status: number; body: T }> {
    const res = await fetch(API + p, {
      method,
      headers: { "content-type": "application/json", cookie: this.cookie, origin: "http://localhost:5195" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0];
    return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
  }
  async login() {
    const n = await this.api<{ message: string }>("GET", `/auth/nonce?wallet=${this.wallet}`);
    const sig = nacl.sign.detached(new TextEncoder().encode(n.body.message), this.kp.secretKey);
    const r = await this.api("POST", "/auth/verify", { wallet: this.wallet, message: n.body.message, signature: bs58.encode(sig) });
    if (r.status !== 200) throw new Error(`${this.name} login failed ${JSON.stringify(r.body)}`);
  }
  async approve(mint: web3.PublicKey, amount: bigint) {
    const ata = spl.getAssociatedTokenAddressSync(mint, this.kp.publicKey);
    const tx = new web3.Transaction().add(
      spl.createAssociatedTokenAccountIdempotentInstruction(this.kp.publicKey, ata, this.kp.publicKey, mint),
      spl.createApproveCheckedInstruction(ata, mint, DELEGATE, this.kp.publicKey, amount, 6),
    );
    return web3.sendAndConfirmTransaction(conn, tx, [this.kp], { commitment: "confirmed" });
  }
  async balance(mint: web3.PublicKey) {
    const ata = spl.getAssociatedTokenAddressSync(mint, this.kp.publicKey);
    return BigInt((await conn.getTokenAccountBalance(ata).catch(() => ({ value: { amount: "0" } }))).value.amount);
  }
  async order(o: Omit<Order, "marketId" | "expiry" | "nonce" | "salt"> & { tif?: string; postOnly?: boolean }) {
    const nonce = (await this.api<{ nonce: number }>("GET", `/clob/nonce?wallet=${this.wallet}`)).body.nonce;
    const order: Order = { ...o, marketId: MARKET, expiry: Math.floor(Date.now() / 1000) + 3600, nonce, salt: newSalt() };
    const signature = bs58.encode(nacl.sign.detached(orderMessageBytes(order), this.kp.secretKey));
    return this.api("POST", "/clob/orders", { ...order, size: order.size.toString(), signature, tif: o.tif ?? "GTC", postOnly: o.postOnly ?? false });
  }
}

async function fund(u: User) {
  const ata = spl.getAssociatedTokenAddressSync(USDC, u.kp.publicKey);
  const tx = new web3.Transaction().add(
    web3.SystemProgram.transfer({ fromPubkey: keeper.publicKey, toPubkey: u.kp.publicKey, lamports: 0.02 * web3.LAMPORTS_PER_SOL }),
    spl.createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, ata, u.kp.publicKey, USDC),
    spl.createTransferCheckedInstruction(spl.getAssociatedTokenAddressSync(USDC, keeper.publicKey), USDC, ata, keeper.publicKey, 20n * SH, 6),
  );
  await web3.sendAndConfirmTransaction(conn, tx, [keeper], { commitment: "confirmed" });
}

async function main() {
  const clobCfg = await fetch(`${API}/clob/config`).then((r) => r.json());
  DELEGATE = new web3.PublicKey(clobCfg.delegate);
  MODE = clobCfg.mode;
  console.log(`settlement mode: ${MODE} · approve ${DELEGATE.toBase58()}`);
  const cfg = await fetch(`${API}/clob/config`).then((r) => r.json());
  if (!cfg.ready) throw new Error("order book not ready");
  const m = await fetch(`${API}/markets/${MARKET}`).then((r) => r.json());
  const pda = new web3.PublicKey(m.pda);
  const [YES, NO] = ["yes_mint", "no_mint"].map((s) => web3.PublicKey.findProgramAddressSync([Buffer.from(s), pda.toBuffer()], new web3.PublicKey(m.programId ?? "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y"))[0]);
  console.log(`market #${MARKET} ${m.pda}  YES ${YES.toBase58()}`);

  const A = new User("A");
  const B = new User("B");
  console.log("funding + login…");
  await Promise.all([fund(A), fund(B)]);
  await Promise.all([A.login(), B.login()]);

  // 0. no approval yet → the API asks for one
  const pre = await B.order({ side: "BUY", outcome: "YES", size: 5n * SH, price: 70, tif: "IOC" });
  check(pre.status === 409 && pre.body.error === "approval_needed", "order without approval is refused with approval_needed", pre.body.error);

  await Promise.all([A.approve(USDC, 15n * SH), B.approve(USDC, 15n * SH)]);

  console.log("1. AMM leg: B market-buys 10 YES");
  const usdcB0 = await B.balance(USDC);
  const r1 = await B.order({ side: "BUY", outcome: "YES", size: 10n * SH, price: 75, tif: "IOC" });
  check(r1.status === 200 && r1.body.status === "filled", "B's market buy filled", { status: r1.body.status, fills: r1.body.fills });
  check(r1.body.fills?.[0]?.kind === "amm", "it routed to pm-AMM (empty book)");
  await new Promise((r) => setTimeout(r, 4000)); // let the surplus refund land
  const yesB = await B.balance(YES);
  check(yesB >= 10n * SH, "B holds ≥ 10 YES on-chain", yesB.toString());
  check((await B.balance(USDC)) < usdcB0, "B's USDC went down");

  // prices relative to the live AMM, so the book / merge is always the better route for B
  const ammYesBid = ((await A.api("GET", `/clob/markets/${MARKET}/book`)).body.amm?.yes?.bids?.[0]?.price as number) ?? 50;
  const bid = Math.min(98, ammYesBid + 6);
  const fee = (usdc: bigint) => (usdc * 100n + 9_999n) / 10_000n; // 1%, rounded up like the program
  const notionalUp = (shares: bigint, p: number) => (shares * BigInt(p) + 99n) / 100n;
  console.log(`2. normal fill: A bids 5 YES @ ${bid}¢ (AMM bid ${ammYesBid}¢), B sells into it`);
  const r2a = await A.order({ side: "BUY", outcome: "YES", size: 5n * SH, price: bid, postOnly: true });
  check(r2a.status === 200 && r2a.body.status === "resting", "A's post-only bid rests", r2a.body.status ?? r2a.body.error);
  await B.approve(YES, 20n * SH);
  const usdcB1 = await B.balance(USDC);
  const r2b = await B.order({ side: "SELL", outcome: "YES", size: 5n * SH, price: bid - 1, tif: "IOC" });
  const f2 = r2b.body.fills?.[0];
  check(r2b.body.status === "filled" && f2?.kind === "normal" && f2?.price === bid, `B sold 5 YES to A at A's ${bid}¢ (better than the AMM)`, f2);
  const gotB = (await B.balance(USDC)) - usdcB1;
  const want2 = notionalUp(5n * SH, bid) - fee(notionalUp(5n * SH, bid));
  check(gotB === want2, `B received exactly 5 × ${bid}¢ − 1% = ${Number(want2) / 1e6} mUSDC`, gotB.toString());
  check((await A.balance(YES)) === 5n * SH, "A holds exactly 5 YES");

  const q = Math.max(1, 100 - Math.min(98, ammYesBid + 6)); // B then gets 100 − q, above the AMM
  console.log(`3. merge: A rests a NO ask @ ${q}¢, B sells YES into it`);
  const r3buy = await A.order({ side: "BUY", outcome: "NO", size: 5n * SH, price: 80, tif: "IOC" });
  check(r3buy.body.status === "filled", "A bought NO through the AMM", r3buy.body.status ?? r3buy.body.error);
  await new Promise((r) => setTimeout(r, 4000));
  await A.approve(NO, 20n * SH);
  const r3a = await A.order({ side: "SELL", outcome: "NO", size: 5n * SH, price: q, postOnly: true });
  check(r3a.body.status === "resting", `A's NO ask rests at ${q}¢`, r3a.body.status ?? r3a.body.error);
  const usdcA = await A.balance(USDC);
  const usdcB2 = await B.balance(USDC);
  const r3b = await B.order({ side: "SELL", outcome: "YES", size: 5n * SH, price: 100 - q - 5, tif: "IOC" });
  const f3 = r3b.body.fills?.[0];
  check(r3b.body.status === "filled" && f3?.kind === "merge" && f3?.price === 100 - q, `B's YES merged with A's NO: B gets ${100 - q}¢`, f3);
  const makerGets = (5n * SH * BigInt(q)) / 100n;
  const takerGross = 5n * SH - makerGets;
  check((await A.balance(USDC)) - usdcA === makerGets, `A received exactly 5 × ${q}¢ = ${Number(makerGets) / 1e6} mUSDC`);
  check((await B.balance(USDC)) - usdcB2 === takerGross - fee(takerGross), `B received 5 × ${100 - q}¢ − 1% = ${Number(takerGross - fee(takerGross)) / 1e6} mUSDC`);

  console.log("4. cancel-all");
  const r4 = await A.order({ side: "BUY", outcome: "YES", size: 2n * SH, price: 10 });
  check(r4.body.status === "resting", "A rests a 10¢ bid");
  const c = await A.api("POST", "/clob/orders/cancel-all", {});
  check(c.body.ok && c.body.cancelled >= 1, "cancel-all cancelled it", c.body);
  const open = await A.api<unknown[]>("GET", `/clob/me/orders?marketId=${MARKET}`);
  check(Array.isArray(open.body) && open.body.length === 0, "A has no open orders left");
  const stale = await A.order({ side: "BUY", outcome: "YES", size: 2n * SH, price: 10 });
  check(stale.status === 200, "new orders use the bumped nonce automatically");

  if (MODE === "contract") {
    console.log("5. on-chain cancel-all: the program itself retires every older order");
    const program = new web3.PublicKey(cfg.program ?? (await fetch(`${API}/clob/config`).then((r) => r.json())).program);
    const [noncePda] = web3.PublicKey.findProgramAddressSync([Buffer.from("nonce"), A.kp.publicKey.toBuffer()], program);
    const before = (await A.api<{ nonce: number }>("GET", `/clob/nonce?wallet=${A.wallet}`)).body.nonce;
    await web3.sendAndConfirmTransaction(
      conn,
      new web3.Transaction().add(
        new web3.TransactionInstruction({
          programId: program,
          keys: [
            { pubkey: A.kp.publicKey, isSigner: true, isWritable: true },
            { pubkey: noncePda, isSigner: false, isWritable: true },
            { pubkey: web3.SystemProgram.programId, isSigner: false, isWritable: false },
          ],
          data: Buffer.from([3]),
        }),
      ),
      [A.kp],
      { commitment: "confirmed" },
    );
    const after = (await A.api<{ nonce: number }>("GET", `/clob/nonce?wallet=${A.wallet}`)).body.nonce;
    check(after === before + 1, "the on-chain nonce went up", { before, after });
    // an order signed with the old nonce is refused
    const order: Order = { side: "BUY", outcome: "YES", size: 2n * SH, price: 10, marketId: MARKET, expiry: Math.floor(Date.now() / 1000) + 600, nonce: before, salt: newSalt() };
    const signature = bs58.encode(nacl.sign.detached(orderMessageBytes(order), A.kp.secretKey));
    const old = await A.api("POST", "/clob/orders", { ...order, size: order.size.toString(), signature, tif: "GTC", postOnly: true });
    check(old.status === 409 && old.body.error === "stale_nonce", "an order signed before the cancel is refused", old.body.error);
  }

  console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
