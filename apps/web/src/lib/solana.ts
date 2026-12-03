import { AnchorProvider } from "@anchor-lang/core";
import { PmAmmClient } from "@pm-amm/sdk";
import { Connection, PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { DEVNET, MICRO } from "@hypeline/shared";

export const PROGRAM_ID = new PublicKey(DEVNET.programId);
export const USDC_MINT = new PublicKey(DEVNET.usdcMint);
export const connection = new Connection(import.meta.env.VITE_RPC_URL || DEVNET.rpc, "confirmed");

export interface SignerWallet {
  publicKey: PublicKey;
  signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T>;
  signAllTransactions<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]>;
}

export const readClient = PmAmmClient.readOnly(connection, PROGRAM_ID, USDC_MINT);

export function makeClient(wallet: SignerWallet) {
  const provider = new AnchorProvider(connection, wallet as never, { commitment: "confirmed" });
  return { client: PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT), provider };
}

/** mUSDC transfer to the treasury (creator / dispute bonds). */
export function bondTransfer(from: PublicKey, treasury: string, amountUsdc: number) {
  const to = new PublicKey(treasury);
  const fromAta = getAssociatedTokenAddressSync(USDC_MINT, from);
  const toAta = getAssociatedTokenAddressSync(USDC_MINT, to);
  return new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(from, toAta, to, USDC_MINT),
    createTransferCheckedInstruction(fromAta, USDC_MINT, toAta, from, Math.round(amountUsdc * MICRO), 6),
  );
}

export async function tokenBalance(owner: PublicKey, mint: PublicKey) {
  try {
    const b = await connection.getTokenAccountBalance(getAssociatedTokenAddressSync(mint, owner));
    return Number(b.value.uiAmount ?? 0);
  } catch {
    return 0;
  }
}

/** All SPL balances of an owner in one RPC call: mint → amount. */
export async function allTokenBalances(owner: PublicKey) {
  const res = await connection.getParsedTokenAccountsByOwner(owner, {
    programId: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
  });
  const out = new Map<string, number>();
  for (const a of res.value) {
    const info = (a.account.data as { parsed: { info: { mint: string; tokenAmount: { uiAmount: number | null } } } }).parsed.info;
    out.set(info.mint, (out.get(info.mint) ?? 0) + (info.tokenAmount.uiAmount ?? 0));
  }
  return out;
}

/** Turn a raw program / wallet error into something readable. */
export function txErrorMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/User rejected|rejected the request|declined/i.test(msg)) return "rejected";
  if (/SlippageExceeded|6007/.test(msg)) return "slippage";
  if (/insufficient funds|0x1\b|InsufficientFunds/i.test(msg)) return "funds";
  if (/MarketExpired|expired|6003|6004/i.test(msg)) return "expired";
  if (/429|Too Many Requests/i.test(msg)) return "rate";
  return msg.length > 140 ? msg.slice(0, 140) + "…" : msg;
}
