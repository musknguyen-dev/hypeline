/**
 * Order-book edge cases on devnet against a running local server.
 *   npx tsx scripts/e2e-clob-edge.ts [marketId]
 *
 *  a. one taker sweeps 6 maker orders → settled in 2 atomic transactions (4 + 2)
 *  b. FOK that cannot fill completely is rejected and changes nothing
 *  c. a maker who revoked the approval is cancelled; the taker is not charged for it
 *  d. a sell with no bids still fills through the AMM
 *  e. selling more than you hold is refused up front
 *  f. two takers race for the same maker order: it fills exactly once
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
const USDC = new web3.PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const PROGRAM = new web3.PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const conn = new web3.Connection(process.env.RPC_URL ?? "https://api.devnet.solana.com", "confirmed");
const keeper = web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.resolve("apps/server/keeper-wallet.json"), "utf8"))));
const SH = 1_000_000n;
/** Who users approve: the exchange program authority (contract mode) or the keeper. */
let DELEGATE = keeper.publicKey;
let MODE = "keeper";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const check = (cond: boolean, label: string, extra?: unknown) => {
  console.log(`${cond ? "  ✓" : "  ✗"} ${label}${extra !== undefined ? `  ${JSON.stringify(extra)}` : ""}`);
  if (!cond) failures++;
};

let YES: web3.PublicKey;

class User {
  kp = web3.Keypair.generate();
  cookie = "";
  constructor(public name: string) {}
  get wallet() {
    return this.kp.publicKey.toBase58();
  }
  async api<T = any>(method: string, p: string, body?: unknown): Promise<{ status: number; body: T }> {
    const res = await fetch(API + p, { method, headers: { "content-type": "application/json", cookie: this.cookie, origin: "http://localhost:5195" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0];
    return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
  }
  async login() {
    const n = await this.api<{ message: string }>("GET", `/auth/nonce?wallet=${this.wallet}`);
    await this.api("POST", "/auth/verify", { wallet: this.wallet, message: n.body.message, signature: bs58.encode(nacl.sign.detached(new TextEncoder().encode(n.body.message), this.kp.secretKey)) });
  }
  async approve(mint: web3.PublicKey, amount: bigint) {
    const ata = spl.getAssociatedTokenAddressSync(mint, this.kp.publicKey);
    await web3.sendAndConfirmTransaction(
      conn,
      new web3.Transaction().add(
        spl.createAssociatedTokenAccountIdempotentInstruction(this.kp.publicKey, ata, this.kp.publicKey, mint),
        spl.createApproveCheckedInstruction(ata, mint, DELEGATE, this.kp.publicKey, amount, 6),
      ),
      [this.kp],
      { commitment: "confirmed" },
    );
  }
  async revoke(mint: web3.PublicKey) {
    const ata = spl.getAssociatedTokenAddressSync(mint, this.kp.publicKey);
    await web3.sendAndConfirmTransaction(conn, new web3.Transaction().add(spl.createRevokeInstruction(ata, this.kp.publicKey)), [this.kp], { commitment: "confirmed" });
  }
  async balance(mint: web3.PublicKey) {
    const ata = spl.getAssociatedTokenAddressSync(mint, this.kp.publicKey);
    return BigInt((await conn.getTokenAccountBalance(ata).catch(() => ({ value: { amount: "0" } }))).value.amount);
  }
  async order(o: { side: "BUY" | "SELL"; shares: bigint; price: number; tif?: string; postOnly?: boolean }) {
    const nonce = (await this.api<{ nonce: number }>("GET", `/clob/nonce?wallet=${this.wallet}`)).body.nonce;
    const order: Order = { side: o.side, outcome: "YES", size: o.shares, price: o.price, marketId: MARKET, expiry: Math.floor(Date.now() / 1000) + 1800, nonce, salt: newSalt() };
    const signature = bs58.encode(nacl.sign.detached(orderMessageBytes(order), this.kp.secretKey));
    return this.api("POST", "/clob/orders", { ...order, size: order.size.toString(), signature, tif: o.tif ?? "GTC", postOnly: o.postOnly ?? false });
  }
}

async function fund(users: User[], usdc: bigint) {
  const tx = new web3.Transaction();
  for (const u of users) {
    const ata = spl.getAssociatedTokenAddressSync(USDC, u.kp.publicKey);
    tx.add(
      web3.SystemProgram.transfer({ fromPubkey: keeper.publicKey, toPubkey: u.kp.publicKey, lamports: 0.02 * web3.LAMPORTS_PER_SOL }),
      spl.createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, ata, u.kp.publicKey, USDC),
      spl.createTransferCheckedInstruction(spl.getAssociatedTokenAddressSync(USDC, keeper.publicKey), USDC, ata, keeper.publicKey, usdc, 6),
    );
  }
  await web3.sendAndConfirmTransaction(conn, tx, [keeper], { commitment: "confirmed" });
}

async function main() {
  const clobCfg = await fetch(`${API}/clob/config`).then((r) => r.json());
  DELEGATE = new web3.PublicKey(clobCfg.delegate);
  MODE = clobCfg.mode;
  console.log(`settlement mode: ${MODE} · approve ${DELEGATE.toBase58()}`);
  const m = (await fetch(`${API}/markets/${MARKET}`).then((r) => r.json())) as { pda: string };
  YES = web3.PublicKey.findProgramAddressSync([Buffer.from("yes_mint"), new web3.PublicKey(m.pda).toBuffer()], PROGRAM)[0];
  const [A, B, C] = [new User("A"), new User("B"), new User("C")];
  console.log("setup: fund, login, buy inventory");
  await fund([A, B, C], 20n * SH);
  await Promise.all([A.login(), B.login(), C.login()]);
  await Promise.all([A.approve(USDC, 20n * SH), B.approve(USDC, 20n * SH), C.approve(USDC, 20n * SH)]);
  for (const u of [A, C]) {
    const r = await u.order({ side: "BUY", shares: 8n * SH, price: 80, tif: "IOC" });
    if (r.body.status !== "filled") throw new Error(`${u.name} could not buy inventory: ${JSON.stringify(r.body)}`);
  }
  await sleep(3000);
  await Promise.all([A.approve(YES, 50n * SH), C.approve(YES, 50n * SH)]);
  const book = (await A.api("GET", `/clob/markets/${MARKET}/book`)).body;
  const ammBid = book.amm.yes.bids[0].price as number;
  const ask = Math.max(2, ammBid - 3); // below the AMM so the book is the better source for buyers
  console.log(`AMM bid ${ammBid}¢ → makers ask ${ask}¢`);

  console.log("a. one buy sweeps 6 maker orders");
  for (let i = 0; i < 3; i++) for (const u of [A, C]) {
    const r = await u.order({ side: "SELL", shares: 1n * SH, price: ask, postOnly: true });
    if (r.body.status !== "resting") throw new Error(`${u.name} ask did not rest: ${JSON.stringify(r.body)}`);
  }
  const yesB0 = await B.balance(YES);
  const ra = await B.order({ side: "BUY", shares: 6n * SH, price: ask, tif: "IOC" });
  const txs = new Set((ra.body.fills ?? []).filter((f: any) => f.ok).map((f: any) => f.tx));
  check(ra.body.status === "filled" && ra.body.fills.length === 6 && ra.body.fills.every((f: any) => f.ok && f.kind === "normal" && f.price === ask), "6 normal fills at the makers' price", ra.body.fills?.map((f: any) => `${f.kind}@${f.price}:${f.ok}`));
  const expectTx = MODE === "contract" ? 6 : 2; // contract: one program-verified transaction per maker
  check(txs.size === expectTx, `settled in ${expectTx} atomic transactions`, txs.size);
  check((await B.balance(YES)) - yesB0 === 6n * SH, "B received exactly 6 YES");

  console.log("b. FOK that cannot fill completely");
  const usdcB = await B.balance(USDC);
  // affordable ($1) but nothing sells at 2¢: the book and the AMM are both far above
  const rb = await B.order({ side: "BUY", shares: 50n * SH, price: 2, tif: "FOK" });
  check(rb.status === 400 && rb.body.error === "fok_not_filled", "rejected with fok_not_filled", rb.body.error);
  check((await B.balance(USDC)) === usdcB, "B's balance did not change");

  console.log("c. a maker revokes the approval after posting");
  const rc0 = await A.order({ side: "SELL", shares: 1n * SH, price: ask, postOnly: true });
  check(rc0.body.status === "resting", "A's ask rests");
  await A.revoke(YES);
  const usdcB2 = await B.balance(USDC);
  const rc = await B.order({ side: "BUY", shares: 1n * SH, price: ask, tif: "IOC" });
  check(rc.body.fills?.[0]?.ok === false && /maker_not_approved/.test(rc.body.fills?.[0]?.error ?? ""), "the fill is refused before any transaction", rc.body.fills?.[0]?.error);
  check((await B.balance(USDC)) === usdcB2, "B was not charged");
  const aOpen = (await A.api<any[]>("GET", `/clob/me/orders?marketId=${MARKET}`)).body;
  check(aOpen.length === 0, "A's unbacked order was cancelled");

  console.log("d. a sell with no bids fills through the AMM");
  const usdcC = await C.balance(USDC);
  const rd = await C.order({ side: "SELL", shares: 1n * SH, price: 1, tif: "IOC" });
  check(rd.body.status === "filled" && rd.body.fills?.[0]?.kind === "amm", "C's market sell filled via the AMM", rd.body.fills?.[0]);
  check((await C.balance(USDC)) > usdcC, "C received mUSDC");

  console.log("e. selling more than you hold");
  const re = await C.order({ side: "SELL", shares: 9999n * SH, price: 1, tif: "IOC" });
  check(re.status === 409 && re.body.error === "insufficient_balance", "refused up front", re.body.error);

  console.log("f. two takers race for one maker order");
  const rf0 = await C.order({ side: "SELL", shares: 2n * SH, price: ask, postOnly: true });
  check(rf0.body.status === "resting", "C rests 2 YES");
  const yesC = await C.balance(YES);
  const [x, y] = await Promise.all([A.order({ side: "BUY", shares: 2n * SH, price: ask, tif: "IOC" }), B.order({ side: "BUY", shares: 2n * SH, price: ask, tif: "IOC" })]);
  const bookFilled = [x, y].flatMap((r) => (r.body.fills ?? []).filter((f: any) => f.ok && f.kind === "normal")).reduce((a: bigint, f: any) => a + BigInt(f.size), 0n);
  check(bookFilled === 2n * SH, "the maker order filled exactly once (2 shares in total)", bookFilled.toString());
  check(yesC - (await C.balance(YES)) === 2n * SH, "C delivered exactly 2 YES on-chain");

  console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
