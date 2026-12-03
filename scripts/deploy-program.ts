/**
 * Deploy (or upgrade) programs/hypeline-exchange to devnet with the
 * upgradeable BPF loader, straight from Node (no Solana CLI needed on Windows).
 *
 *   cd programs/hypeline-exchange && cargo build-sbf && cd ../..
 *   npx tsx scripts/deploy-program.ts            # BUFFER=<addr> resumes a partial upload
 *
 * Built for the rate-limited public devnet RPC: every call retries with
 * backoff, chunk writes are fired at a steady pace and confirmed in batches
 * (one getSignatureStatuses per round), and missing ones are re-sent.
 *
 * Payer + upgrade authority: the keeper (apps/server/keeper-wallet.json).
 * Program id: programs/hypeline-exchange/program-keypair.json.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const web3 = require("@solana/web3.js") as typeof import("@solana/web3.js");
const { PublicKey, Keypair, SystemProgram, Transaction, TransactionInstruction, SYSVAR_RENT_PUBKEY, SYSVAR_CLOCK_PUBKEY } = web3;
type Ix = InstanceType<typeof TransactionInstruction>;
type Kp = InstanceType<typeof Keypair>;

const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const RPC = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const conn = new web3.Connection(RPC, { commitment: "confirmed", disableRetryOnRateLimit: true });
const keeper = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.resolve("apps/server/keeper-wallet.json"), "utf8"))));
const programKp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.resolve("programs/hypeline-exchange/program-keypair.json"), "utf8"))));
const SO = path.resolve("programs/hypeline-exchange/target/deploy/hypeline_exchange.so");
const CHUNK = 900;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const u64 = (n: number | bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};

/** Any RPC call, retried with backoff while the endpoint rate-limits. */
async function rpc<T>(label: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const msg = (e as Error).message;
      if (attempt >= 25) throw new Error(`${label}: ${msg}`);
      await sleep(Math.min(15_000, (/429|Too many/i.test(msg) ? 2500 : 1000) * attempt));
    }
  }
}

async function blockhash() {
  return (await rpc("blockhash", () => conn.getLatestBlockhash("confirmed"))).blockhash;
}

function sign(ixs: Ix[], signers: Kp[], bh: string) {
  const tx = new Transaction({ feePayer: keeper.publicKey, recentBlockhash: bh }).add(...ixs);
  tx.sign(keeper, ...signers);
  return tx;
}

/** Send one transaction and wait until it is confirmed (re-sending on expiry). */
async function sendOne(ixs: Ix[], signers: Kp[], label: string) {
  for (let round = 1; round <= 6; round++) {
    const tx = sign(ixs, signers, await blockhash());
    const sig = await rpc(`${label} send`, () => conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3 }));
    for (let i = 0; i < 30; i++) {
      await sleep(1500);
      const st = (await rpc(`${label} status`, () => conn.getSignatureStatuses([sig]))).value[0];
      if (st?.err) throw new Error(`${label} failed: ${JSON.stringify(st.err)}`);
      if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return sig;
    }
    console.log(`  ${label}: not confirmed, re-sending (round ${round})`);
  }
  throw new Error(`${label}: never confirmed`);
}

/** Write all chunks: fire at a steady pace, confirm in batches, re-send what did not land. */
async function writeChunks(buffer: InstanceType<typeof PublicKey>, bytes: Buffer) {
  let pending = [] as number[];
  for (let off = 0; off < bytes.length; off += CHUNK) pending.push(off);
  const total = pending.length;
  for (let round = 1; pending.length && round <= 8; round++) {
    const bh = await blockhash();
    const sent = new Map<string, number>();
    for (const off of pending) {
      const chunk = bytes.subarray(off, off + CHUNK);
      const tx = sign(
        [
          new TransactionInstruction({
            programId: LOADER,
            keys: [{ pubkey: buffer, isSigner: false, isWritable: true }, { pubkey: keeper.publicKey, isSigner: true, isWritable: false }],
            data: Buffer.concat([u32(1), u32(off), u64(chunk.length), chunk]),
          }),
        ],
        [],
        bh,
      );
      try {
        const sig = await rpc("write", () => conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 }));
        sent.set(sig, off);
      } catch (e) {
        console.log(`  write @${off} not sent: ${(e as Error).message.slice(0, 80)}`);
      }
      await sleep(220); // ~4-5 tx/s
    }
    // confirm in batches of 200 signatures per call
    const landed = new Set<number>();
    const sigs = [...sent.keys()];
    for (let wait = 0; wait < 20 && landed.size < sent.size; wait++) {
      await sleep(2500);
      for (let i = 0; i < sigs.length; i += 200) {
        const batch = sigs.slice(i, i + 200);
        const st = await rpc("statuses", () => conn.getSignatureStatuses(batch));
        st.value.forEach((s, j) => {
          if (s && !s.err && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) landed.add(sent.get(batch[j])!);
        });
      }
    }
    pending = pending.filter((o) => !landed.has(o));
    console.log(`  round ${round}: ${total - pending.length}/${total} chunks written`);
  }
  if (pending.length) throw new Error(`${pending.length} chunks could not be written`);
}

async function main() {
  const bytes = fs.readFileSync(SO);
  const programId = programKp.publicKey;
  const [programData] = PublicKey.findProgramAddressSync([programId.toBuffer()], LOADER);
  const existing = await rpc("program", () => conn.getAccountInfo(programId));
  const bal = (await rpc("balance", () => conn.getBalance(keeper.publicKey))) / 1e9;
  console.log(`program ${programId.toBase58()} · ${(bytes.length / 1024).toFixed(1)} KB · ${existing ? "upgrade" : "first deploy"} · keeper ${bal.toFixed(3)} SOL`);

  let buffer: InstanceType<typeof PublicKey>;
  if (process.env.BUFFER) buffer = new PublicKey(process.env.BUFFER);
  else {
    const kp = Keypair.generate();
    const space = 37 + bytes.length;
    const lamports = await rpc("rent", () => conn.getMinimumBalanceForRentExemption(space));
    await sendOne(
      [
        SystemProgram.createAccount({ fromPubkey: keeper.publicKey, newAccountPubkey: kp.publicKey, lamports, space, programId: LOADER }),
        new TransactionInstruction({ programId: LOADER, keys: [{ pubkey: kp.publicKey, isSigner: false, isWritable: true }, { pubkey: keeper.publicKey, isSigner: false, isWritable: false }], data: u32(0) }),
      ],
      [kp],
      "create buffer",
    );
    buffer = kp.publicKey;
    fs.writeFileSync(path.resolve("programs/hypeline-exchange/target/deploy/buffer.txt"), buffer.toBase58());
  }
  console.log(`buffer ${buffer.toBase58()} (resume with BUFFER=<this>)`);
  await writeChunks(buffer, bytes);

  if (!existing) {
    const lamports = await rpc("rent", () => conn.getMinimumBalanceForRentExemption(36));
    const sig = await sendOne(
      [
        SystemProgram.createAccount({ fromPubkey: keeper.publicKey, newAccountPubkey: programId, lamports, space: 36, programId: LOADER }),
        new TransactionInstruction({
          programId: LOADER,
          keys: [
            { pubkey: keeper.publicKey, isSigner: true, isWritable: true },
            { pubkey: programData, isSigner: false, isWritable: true },
            { pubkey: programId, isSigner: false, isWritable: true },
            { pubkey: buffer, isSigner: false, isWritable: true },
            { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
            { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            { pubkey: keeper.publicKey, isSigner: true, isWritable: false },
          ],
          // DeployWithMaxDataLen: room to grow 2x for upgrades
          data: Buffer.concat([u32(2), u64(bytes.length * 2)]),
        }),
      ],
      [programKp],
      "deploy",
    );
    console.log(`deployed: ${sig}`);
  } else {
    const sig = await sendOne(
      [
        new TransactionInstruction({
          programId: LOADER,
          keys: [
            { pubkey: programData, isSigner: false, isWritable: true },
            { pubkey: programId, isSigner: false, isWritable: true },
            { pubkey: buffer, isSigner: false, isWritable: true },
            { pubkey: keeper.publicKey, isSigner: false, isWritable: true }, // spill: buffer lamports come back
            { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
            { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
            { pubkey: keeper.publicKey, isSigner: true, isWritable: false },
          ],
          data: u32(3), // Upgrade
        }),
      ],
      [],
      "upgrade",
    );
    console.log(`upgraded: ${sig}`);
  }
  console.log(`keeper now ${((await rpc("balance", () => conn.getBalance(keeper.publicKey))) / 1e9).toFixed(3)} SOL`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
