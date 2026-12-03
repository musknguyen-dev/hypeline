/**
 * Proves the exchange PROGRAM enforces market pauses (not just the server):
 * pause market N on-chain, submit a correctly signed AMM fill directly, expect
 * the program to reject it with Paused (custom error 2), then unpause.
 *   npx tsx src/check-onchain-pause.ts [marketId]
 */
import { createRequire } from "node:module";
import nacl from "tweetnacl";
import { newSalt, orderMessageBytes, type Order } from "@hypeline/shared";
import { client, connection, keeper, USDC_MINT } from "./chain";
import { getMarket } from "./markets";
import { ammFillIx, authorityPda, computeBudget, ed25519Ix, ensureMarket, sendV0, setMarketPaused } from "./clob/exchange";

const require = createRequire(import.meta.url);
const web3 = require("@solana/web3.js") as typeof import("@solana/web3.js");
const spl = require("@solana/spl-token") as typeof import("@solana/spl-token");
const bs58m = require("bs58");
const bs58 = (bs58m.default ?? bs58m) as { encode(b: Uint8Array): string };

const id = Number(process.argv[2] ?? 20);
const m = getMarket(id)!;
const pm = new web3.PublicKey(m.pda!);
const alt = await ensureMarket(id, m.pda!);
const acct = (await client.fetchMarket(pm))!;

// a funded, approved user with a valid signed order
const user = web3.Keypair.generate();
const ata = spl.getAssociatedTokenAddressSync(USDC_MINT, user.publicKey);
const yesAta = spl.getAssociatedTokenAddressSync(client.yesMint(pm), user.publicKey);
await web3.sendAndConfirmTransaction(
  connection,
  new web3.Transaction().add(
    web3.SystemProgram.transfer({ fromPubkey: keeper.publicKey, toPubkey: user.publicKey, lamports: 0.01 * 1e9 }),
    spl.createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, ata, user.publicKey, USDC_MINT),
    spl.createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, yesAta, user.publicKey, client.yesMint(pm)),
    spl.createTransferCheckedInstruction(spl.getAssociatedTokenAddressSync(USDC_MINT, keeper.publicKey), USDC_MINT, ata, keeper.publicKey, 2_000_000n, 6),
  ),
  [keeper],
  { commitment: "confirmed" },
);
await web3.sendAndConfirmTransaction(connection, new web3.Transaction().add(spl.createApproveCheckedInstruction(ata, USDC_MINT, authorityPda(), user.publicKey, 2_000_000n, 6)), [user], { commitment: "confirmed" });
const order: Order = { side: "BUY", outcome: "YES", size: 1_000_000n, price: 99, marketId: id, expiry: Math.floor(Date.now() / 1000) + 600, nonce: 0, salt: newSalt() };
const signed = { wallet: user.publicKey.toBase58(), order, signature: bs58.encode(nacl.sign.detached(orderMessageBytes(order), user.secretKey)), hash: "" };
const { orderHash } = await import("@hypeline/shared");
signed.hash = orderHash(order);
const fill = () => sendV0([computeBudget(900_000), ed25519Ix([{ pubkey: user.publicKey, signature: signed.signature, order }]), ammFillIx({ id, pm, acct }, signed, 500_000n, 1n)], alt);

console.log(`pausing market #${id} on-chain…`);
await setMarketPaused(id, true);
let rejected = "";
try {
  await fill();
} catch (e) {
  rejected = (e as Error).message;
}
const ok1 = /custom program error: 0x2\b|"Custom":2/.test(rejected);
console.log(`${ok1 ? "  ✓" : "  ✗"} the program refused the fill while paused  ${rejected.match(/(0x2|Custom":2)/)?.[0] ?? rejected.slice(0, 120)}`);

console.log("unpausing…");
await setMarketPaused(id, false);
let sig = "";
try {
  sig = await fill();
} catch (e) {
  console.log("  fill error", (e as Error).message.slice(0, 200));
}
console.log(`${sig ? "  ✓" : "  ✗"} the same signed order fills once unpaused  ${sig.slice(0, 20)}…`);
process.exit(ok1 && sig ? 0 : 1);
