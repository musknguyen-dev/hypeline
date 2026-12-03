/**
 * End-to-end test of deposits on devnet against a running server.
 *   npx tsx scripts/e2e-deposit.ts
 * A fresh wallet (funded with a little SOL by the keeper) signs in, deposits
 * SOL and receives mUSDC, replays the same signature (no double credit), tries
 * to claim someone else's transfer, and claims the free daily drip twice.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const web3 = require("@solana/web3.js") as typeof import("@solana/web3.js");
const spl = require("@solana/spl-token") as typeof import("@solana/spl-token");
const nacl = require("tweetnacl") as typeof import("tweetnacl");
const bs58m = require("bs58");
const bs58 = (bs58m.default ?? bs58m) as { encode(b: Uint8Array): string };

const API = process.env.API ?? "http://localhost:8795/api";
const conn = new web3.Connection(
  process.env.RPC_URL ?? "https://api.devnet.solana.com",
  "confirmed",
);
const USDC = new web3.PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const keeper = web3.Keypair.fromSecretKey(
  Uint8Array.from(
    JSON.parse(
      fs.readFileSync(path.resolve("apps/server/keeper-wallet.json"), "utf8"),
    ),
  ),
);

let failures = 0;
const check = (cond: boolean, label: string, extra?: unknown) => {
  console.log(
    `${cond ? "  ✓" : "  ✗"} ${label}${extra !== undefined ? `  ${JSON.stringify(extra)}` : ""}`,
  );
  if (!cond) failures++;
};

class User {
  kp = web3.Keypair.generate();
  cookie = "";
  get wallet() {
    return this.kp.publicKey.toBase58();
  }
  async api<T = Record<string, unknown>>(
    method: string,
    p: string,
    body?: unknown,
  ) {
    const res = await fetch(API + p, {
      method,
      headers: {
        "content-type": "application/json",
        cookie: this.cookie,
        origin: "http://localhost:5195",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0];
    return {
      status: res.status,
      body: (await res.json().catch(() => ({}))) as T,
    };
  }
  async login() {
    const n = await this.api<{ message: string }>(
      "GET",
      `/auth/nonce?wallet=${this.wallet}`,
    );
    const sig = nacl.sign.detached(
      new TextEncoder().encode(n.body.message),
      this.kp.secretKey,
    );
    const r = await this.api("POST", "/auth/verify", {
      wallet: this.wallet,
      message: n.body.message,
      signature: bs58.encode(sig),
    });
    if (r.status !== 200)
      throw new Error(`login failed ${JSON.stringify(r.body)}`);
  }
  usdc() {
    return conn
      .getTokenAccountBalance(
        spl.getAssociatedTokenAddressSync(USDC, this.kp.publicKey),
      )
      .then((b) => Number(b.value.uiAmount ?? 0))
      .catch(() => 0);
  }
}

const send = (
  from: InstanceType<typeof web3.Keypair>,
  to: InstanceType<typeof web3.PublicKey>,
  sol: number,
) =>
  web3.sendAndConfirmTransaction(
    conn,
    new web3.Transaction().add(
      web3.SystemProgram.transfer({
        fromPubkey: from.publicKey,
        toPubkey: to,
        lamports: Math.round(sol * 1e9),
      }),
    ),
    [from],
    {
      commitment: "confirmed",
    },
  );

async function main() {
  const u = new User();
  const other = new User();
  console.log(`user ${u.wallet}`);
  await send(keeper, u.kp.publicKey, 0.06);
  await u.login();
  await other.login();

  const cfg = (
    await u.api<{
      usdcPerSol: number;
      maxSol: number;
      available: number;
      treasury: string;
    }>("GET", "/deposit/config")
  ).body;
  check(
    cfg.treasury === keeper.publicKey.toBase58() && cfg.usdcPerSol > 0,
    "config",
    cfg,
  );

  // 1) a SOL deposit is credited at the quoted rate
  const sig = await send(u.kp, keeper.publicKey, 0.03);
  const r1 = await u.api<{ status: string; usdc: number }>(
    "POST",
    "/deposit/sol",
    { signature: sig },
  );
  const got = await u.usdc();
  check(
    r1.status === 200 &&
      r1.body.status === "paid" &&
      Math.abs(r1.body.usdc - 0.03 * cfg.usdcPerSol) < 0.01,
    "SOL deposit credited",
    r1.body,
  );
  check(
    Math.abs(got - 0.03 * cfg.usdcPerSol) < 0.01,
    "mUSDC arrived in the wallet",
    got,
  );

  // 2) replaying the same signature never pays twice
  const r2 = await u.api<{ status: string }>("POST", "/deposit/sol", {
    signature: sig,
  });
  check(
    r2.status === 200 &&
      r2.body.status === "paid" &&
      Math.abs((await u.usdc()) - got) < 1e-9,
    "replay returns the receipt, no second payout",
    r2.body,
  );

  // 3) someone else cannot claim this transfer
  const r3 = await other.api("POST", "/deposit/sol", { signature: sig });
  check(r3.status === 403, "another wallet cannot claim it", r3.body);

  // 4) a transaction that does not pay the treasury is rejected
  const sig4 = await send(u.kp, other.kp.publicKey, 0.001);
  const r4 = await u.api("POST", "/deposit/sol", { signature: sig4 });
  check(r4.status === 400, "transfer not to the treasury is rejected", r4.body);

  // 5) below the minimum: the SOL is refunded
  const before5 = await conn.getBalance(u.kp.publicKey);
  const sig5 = await send(u.kp, keeper.publicKey, 0.005);
  const r5 = await u.api<{ status: string; reason: string }>(
    "POST",
    "/deposit/sol",
    { signature: sig5 },
  );
  const after5 = await conn.getBalance(u.kp.publicKey);
  check(
    r5.body.status === "refunded" &&
      r5.body.reason === "below_min" &&
      before5 - after5 < 0.0001 * 1e9,
    "below-minimum deposit refunded",
    { ...r5.body, lost: (before5 - after5) / 1e9 },
  );

  // 6) the free drip: once per day
  const f1 = await u.api<{ usdc: number }>("POST", "/deposit/free");
  check(f1.status === 200 && f1.body.usdc > 0, "free daily mUSDC", f1.body);
  const f2 = await u.api<{ error: string }>("POST", "/deposit/free");
  check(
    f2.status === 429 && f2.body.error === "already_claimed",
    "second claim the same day is refused",
    f2.body,
  );

  // 7) unauthenticated requests are refused
  const anon = await new User().api("POST", "/deposit/sol", { signature: sig });
  check(anon.status === 401, "requires sign-in", anon.status);

  console.log(
    failures ? `\n${failures} check(s) failed` : "\nall deposit checks passed",
  );
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
