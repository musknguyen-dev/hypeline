/**
 * Order book safety rails, end to end on devnet:
 *   cd apps/server && npx tsx src/seed.ts --pause-test   (then)   npx tsx scripts/e2e-pause.ts [votingMarketId]
 *
 * 1. close: a fresh 12-minute market goes live, a user rests an order; once
 *    trading closes the book halts, the order is cancelled ("market_closed")
 *    and new orders are refused
 * 2. vote: a market in a community vote is halted (not tradable, orders refused)
 * Both go through the same halt path (clob/routes.ts syncHalts).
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
const VOTING = process.argv[2] ? Number(process.argv[2]) : null;
const USDC = new web3.PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const conn = new web3.Connection(process.env.RPC_URL ?? "https://api.devnet.solana.com", "confirmed");
const keeper = web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.resolve("apps/server/keeper-wallet.json"), "utf8"))));
const SH = 1_000_000n;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nowS = () => Math.floor(Date.now() / 1000);

let failures = 0;
const check = (cond: boolean, label: string, extra?: unknown) => {
  console.log(`${cond ? "  ✓" : "  ✗"} ${label}${extra !== undefined ? `  ${JSON.stringify(extra)}` : ""}`);
  if (!cond) failures++;
};

const kp = web3.Keypair.generate();
const wallet = kp.publicKey.toBase58();
let cookie = "";
async function api<T = any>(method: string, p: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(API + p, { method, headers: { "content-type": "application/json", cookie, origin: "http://localhost:5195" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0];
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
}
async function order(marketId: number, price: number) {
  const nonce = (await api<{ nonce: number }>("GET", `/clob/nonce?wallet=${wallet}`)).body.nonce;
  const o: Order = { side: "BUY", outcome: "YES", size: 5n * SH, price, marketId, expiry: nowS() + 3600, nonce, salt: newSalt() };
  const signature = bs58.encode(nacl.sign.detached(orderMessageBytes(o), kp.secretKey));
  return api("POST", "/clob/orders", { ...o, size: o.size.toString(), signature, tif: "GTC", postOnly: true });
}

async function main() {
  // the newest live 12-minute market on demo_v_ai06 (listed by the keeper on its next tick)
  let m: any = null;
  for (let i = 0; i < 40 && !m; i++) {
    const list = (await api<any[]>("GET", "/markets?sim=1")).body;
    m = list
      .filter((x) => x.targetId === "demo_v_ai06" && x.status === "live" && x.pda && x.timeline.closeTs - x.timeline.createdTs < 3600 && x.timeline.closeTs > nowS() + 60)
      .sort((a, b) => b.id - a.id)[0] ?? null;
    if (!m) await sleep(5000);
  }
  if (!m) throw new Error("no fresh short demo_v_ai06 market: run `npx tsx src/seed.ts --pause-test` in apps/server first");
  console.log(`market #${m.id}: trading closes in ${m.timeline.closeTs - nowS()}s`);

  const ata = spl.getAssociatedTokenAddressSync(USDC, kp.publicKey);
  await web3.sendAndConfirmTransaction(
    conn,
    new web3.Transaction().add(
      web3.SystemProgram.transfer({ fromPubkey: keeper.publicKey, toPubkey: kp.publicKey, lamports: 0.01 * web3.LAMPORTS_PER_SOL }),
      spl.createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, ata, kp.publicKey, USDC),
      spl.createTransferCheckedInstruction(spl.getAssociatedTokenAddressSync(USDC, keeper.publicKey), USDC, ata, keeper.publicKey, 5n * SH, 6),
    ),
    [keeper],
    { commitment: "confirmed" },
  );
  await web3.sendAndConfirmTransaction(conn, new web3.Transaction().add(spl.createApproveCheckedInstruction(ata, USDC, new web3.PublicKey((await api("GET", "/clob/config")).body.delegate), kp.publicKey, 5n * SH, 6)), [kp], { commitment: "confirmed" });
  const n = await api<{ message: string }>("GET", `/auth/nonce?wallet=${wallet}`);
  await api("POST", "/auth/verify", { wallet, message: n.body.message, signature: bs58.encode(nacl.sign.detached(new TextEncoder().encode(n.body.message), kp.secretKey)) });

  console.log("1. trading close");
  const r1 = await order(m.id, 5);
  check(r1.status === 200 && r1.body.status === "resting", "resting order placed while live", r1.body.status ?? r1.body.error);
  const book1 = (await api("GET", `/clob/markets/${m.id}/book`)).body;
  check(book1.tradable === true && book1.book.yes.bids.some((l: any) => l.price === 5), "book is tradable and shows the 5¢ bid");

  const wait = m.timeline.closeTs - nowS() + 15;
  console.log(`   waiting ${wait}s for trading close + one halt sweep…`);
  await sleep(wait * 1000);
  let open: any[] = [];
  for (let i = 0; i < 6; i++) {
    open = (await api<any[]>("GET", `/clob/me/orders?marketId=${m.id}`)).body;
    if (!open.length) break;
    await sleep(5000);
  }
  check(open.length === 0, "the resting order was cancelled at close");
  const book2 = (await api("GET", `/clob/markets/${m.id}/book`)).body;
  check(book2.tradable === false && book2.book.yes.bids.length === 0, "the book is halted and empty");
  const r2 = await order(m.id, 6);
  check(r2.status === 409 && r2.body.error === "market_not_tradable", "new orders are refused after close", r2.body.error);

  if (VOTING) {
    console.log(`2. community vote (market #${VOTING})`);
    const vm = (await api("GET", `/markets/${VOTING}`)).body;
    // a vote can finish while this test waits: voting → voiding (refund) / voided are all paused states
    check(["voting", "voiding", "voided"].includes(vm.status), "market is paused by the integrity process", vm.status);
    const vb = (await api("GET", `/clob/markets/${VOTING}/book`)).body;
    check(vb.tradable === false, "its book is halted");
    const r3 = await order(VOTING, 5);
    check(r3.status === 409 && r3.body.error === "market_not_tradable", "orders are refused during the vote", r3.body.error);
  }

  console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
