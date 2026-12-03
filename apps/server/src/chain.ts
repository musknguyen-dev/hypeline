/**
 * Everything on-chain the keeper does: create / resolve markets, read prices,
 * anchor snapshot hashes (SPL Memo), receive and refund bonds, verify trades.
 * Devnet only. The keeper wallet is the oracle authority of every market and
 * the bond treasury.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import type { MarketAccount, PmAmmClient as PmAmmClientT } from "@pm-amm/sdk";
import type { Connection as ConnectionT, Keypair as KeypairT, PublicKey as PublicKeyT } from "@solana/web3.js";
import { DEVNET, MICRO } from "@hypeline/shared";
import { env } from "./env";

// @anchor-lang/core is CommonJS: load the SDK's CJS build (its ESM build fails under raw Node).
const require = createRequire(import.meta.url);
const web3 = require("@solana/web3.js") as typeof import("@solana/web3.js");
const anchor = require("@anchor-lang/core");
const splToken = require("@solana/spl-token") as typeof import("@solana/spl-token");
const sdk = require("@pm-amm/sdk") as typeof import("@pm-amm/sdk");
const math = require("@pm-amm/sdk/math") as typeof import("@pm-amm/sdk/math");

const { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, LAMPORTS_PER_SOL } = web3;

export const PROGRAM_ID = new PublicKey(DEVNET.programId);
export const USDC_MINT = new PublicKey(DEVNET.usdcMint);
const MEMO_PROGRAM = new PublicKey(DEVNET.memoProgramId);

function loadKeeper(): KeypairT {
  // hosted: the secret key comes from the environment (JSON byte array), never from the image
  if (process.env.KEEPER_SECRET) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(process.env.KEEPER_SECRET)));
  if (fs.existsSync(env.keeperWalletPath))
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(env.keeperWalletPath, "utf8"))));
  const kp = Keypair.generate();
  fs.writeFileSync(env.keeperWalletPath, JSON.stringify(Array.from(kp.secretKey)));
  console.log(`[chain] created keeper wallet ${kp.publicKey.toBase58()} (devnet only)`);
  return kp;
}

export const keeper = loadKeeper();
export const connection: ConnectionT = new Connection(env.rpcUrl, "confirmed");
const provider = new anchor.AnchorProvider(connection, new anchor.Wallet(keeper), { commitment: "confirmed" });
export const client: PmAmmClientT = sdk.PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);
export const keeperUsdcAta = splToken.getAssociatedTokenAddressSync(USDC_MINT, keeper.publicKey);

// ------------------------------------------------------------------ funds

export async function balances(owner: PublicKeyT = keeper.publicKey) {
  const ata = splToken.getAssociatedTokenAddressSync(USDC_MINT, owner);
  const [lamports, usdc] = await Promise.all([
    connection.getBalance(owner),
    connection
      .getTokenAccountBalance(ata)
      .then((b) => Number(b.value.uiAmount ?? 0))
      .catch(() => 0),
  ]);
  return { sol: lamports / LAMPORTS_PER_SOL, usdc };
}

let lastFaucet = 0;
/** Top up the keeper from the pm-AMM faucet (1 claim / hour). */
export async function ensureKeeperFunds(minUsdc = 150, minSol = 0.08) {
  const b = await balances();
  if (b.usdc >= minUsdc && b.sol >= minSol) return b;
  if (Date.now() - lastFaucet < 60 * 60_000) return b;
  lastFaucet = Date.now();
  try {
    const res = await fetch(DEVNET.faucetUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet: keeper.publicKey.toBase58() }),
    });
    const body = (await res.json()) as { signature?: string; error?: string };
    if (res.ok && body.signature) {
      await connection.confirmTransaction(body.signature, "confirmed");
      console.log("[chain] keeper funded by faucet");
    } else console.warn(`[chain] faucet refused: ${body.error ?? res.status}`);
  } catch (e) {
    console.warn("[chain] faucet unreachable", (e as Error).message);
  }
  if ((await connection.getBalance(keeper.publicKey)) < minSol * LAMPORTS_PER_SOL) {
    try {
      const sig = await connection.requestAirdrop(keeper.publicKey, LAMPORTS_PER_SOL);
      await connection.confirmTransaction(sig, "confirmed");
    } catch {
      /* public airdrop is rate-limited: fine */
    }
  }
  return balances();
}

// ------------------------------------------------------------------ markets

export async function createMarket(input: { name: string; durationSecs: number; initialPriceBps: number; depositUsdc: number }) {
  const bps = Math.max(100, Math.min(9900, Math.round(input.initialPriceBps)));
  return client.send.createMarket({ ...input, initialPriceBps: bps, durationSecs: Math.max(300, Math.round(input.durationSecs)) });
}

export async function resolveMarket(pda: string, side: "yes" | "no") {
  return client.send.resolveMarket(new PublicKey(pda), side);
}

/** Current YES price (rescaled to now the way the program does). */
export function priceOf(m: MarketAccount, nowSecs = Math.floor(Date.now() / 1000)) {
  if (m.winningSide === 1) return 1;
  if (m.winningSide === 2) return 0;
  const endTs = m.endTs.toNumber();
  const lZero = math.i80f48ToNumber(m.lZero);
  const lEff = lZero * Math.sqrt(Math.max(endTs - nowSecs, 1));
  const lLast = lZero * Math.sqrt(Math.max(endTs - m.lastAccrualTs.toNumber(), 1));
  const scale = lLast > 0 ? lEff / lLast : 0;
  const x = math.i80f48ToNumber(m.reserveYes) * scale;
  const y = math.i80f48ToNumber(m.reserveNo) * scale;
  return lEff > 0 ? math.capitalPhi((y - x) / lEff) : 0.5;
}

export async function fetchMarkets(pdas: string[]): Promise<(MarketAccount | null)[]> {
  if (!pdas.length) return [];
  const ns = client.program.account as unknown as {
    market: { fetchMultiple(a: PublicKeyT[]): Promise<(MarketAccount | null)[]> };
  };
  const out: (MarketAccount | null)[] = [];
  for (let i = 0; i < pdas.length; i += 100) out.push(...(await ns.market.fetchMultiple(pdas.slice(i, i + 100).map((p) => new PublicKey(p)))));
  return out;
}

// ------------------------------------------------------------------ memo anchoring

export async function anchorMemo(text: string) {
  const ix = new TransactionInstruction({ programId: MEMO_PROGRAM, keys: [], data: Buffer.from(text, "utf8") });
  return provider.sendAndConfirm(new Transaction().add(ix), []) as Promise<string>;
}

// ------------------------------------------------------------------ bonds

/** Send mUSDC from the treasury (keeper) to a wallet: bond refunds and rewards. */
export async function payout(to: string, amountUsdc: number) {
  const owner = new PublicKey(to);
  const ata = splToken.getAssociatedTokenAddressSync(USDC_MINT, owner);
  const tx = new Transaction().add(
    splToken.createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, ata, owner, USDC_MINT),
    splToken.createTransferCheckedInstruction(keeperUsdcAta, USDC_MINT, ata, keeper.publicKey, Math.round(amountUsdc * MICRO), 6),
  );
  return provider.sendAndConfirm(tx, []) as Promise<string>;
}

async function getParsedTx(sig: string) {
  for (let i = 0; i < 6; i++) {
    const t = await connection.getParsedTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    if (t) return t;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}

type TokenBal = { accountIndex: number; mint: string; owner?: string; uiTokenAmount: { uiAmount: number | null } };

function tokenDelta(pre: TokenBal[] = [], post: TokenBal[] = [], owner: string, mint: string) {
  const sum = (arr: TokenBal[]) =>
    arr.filter((b) => b.owner === owner && b.mint === mint).reduce((a, b) => a + (b.uiTokenAmount.uiAmount ?? 0), 0);
  return sum(post) - sum(pre);
}

/**
 * Check that `sig` moved at least `amount` mUSDC from `wallet` (signer) to the
 * treasury. Returns null when valid, or a reason.
 */
export async function verifyBond(sig: string, wallet: string, amount: number): Promise<string | null> {
  const t = await getParsedTx(sig);
  if (!t) return "transaction not found";
  if (t.meta?.err) return "transaction failed";
  const signer = t.transaction.message.accountKeys.find((k) => k.signer)?.pubkey.toBase58();
  if (signer !== wallet) return "bond must be signed by your wallet";
  const got = tokenDelta(t.meta?.preTokenBalances as TokenBal[], t.meta?.postTokenBalances as TokenBal[], keeper.publicKey.toBase58(), DEVNET.usdcMint);
  if (got + 1e-9 < amount) return `bond must be ${amount} mUSDC to the treasury`;
  return null;
}

export interface VerifiedTrade {
  wallet: string;
  usdc: number; // + = spent, − = received
  yes: number;
  no: number;
  ts: number;
}

/** Read a swap tx and derive what the signer paid and received. */
export async function verifyTrade(sig: string, pda: string): Promise<VerifiedTrade | string> {
  const t = await getParsedTx(sig);
  if (!t) return "transaction not found";
  if (t.meta?.err) return "transaction failed";
  const keys = t.transaction.message.accountKeys.map((k) => k.pubkey.toBase58());
  if (!keys.includes(DEVNET.programId) || !keys.includes(pda)) return "not a trade on this market";
  const wallet = t.transaction.message.accountKeys.find((k) => k.signer)!.pubkey.toBase58();
  const market = new PublicKey(pda);
  const yesMint = client.yesMint(market).toBase58();
  const noMint = client.noMint(market).toBase58();
  const pre = t.meta?.preTokenBalances as TokenBal[];
  const post = t.meta?.postTokenBalances as TokenBal[];
  const usdc = -tokenDelta(pre, post, wallet, DEVNET.usdcMint);
  const yes = tokenDelta(pre, post, wallet, yesMint);
  const no = tokenDelta(pre, post, wallet, noMint);
  if (Math.abs(yes) < 1e-9 && Math.abs(no) < 1e-9) return "no YES/NO tokens moved";
  return { wallet, usdc, yes, no, ts: t.blockTime ?? Math.floor(Date.now() / 1000) };
}

/** Gas sponsorship: a little devnet SOL so guests can pay fees + token-account rent. */
export async function sendSol(to: string, sol: number) {
  const tx = new Transaction().add(
    web3.SystemProgram.transfer({ fromPubkey: keeper.publicKey, toPubkey: new PublicKey(to), lamports: Math.round(sol * LAMPORTS_PER_SOL) }),
  );
  return provider.sendAndConfirm(tx, []) as Promise<string>;
}

export const keeperAddress = keeper.publicKey.toBase58();
