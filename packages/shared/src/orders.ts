/**
 * Order-book order format: the contract shared by the web app (signing), the
 * Node server, the Rust matching engine and the on-chain settlement program.
 *
 * A user signs a short, human-readable UTF-8 message with their wallet. The
 * on-chain program never parses text: it rebuilds this exact message from the
 * order's numeric fields and compares bytes with the message inside the
 * ed25519 signature-verify instruction. The message is kept short (~65 bytes)
 * because every signed order must fit in one Solana transaction (1232 bytes).
 *
 *   Hypeline v1 BUY 20.000000 YES @57c m20 e1796300000 n0 s3735928559
 *
 * - size:   shares in raw 6-decimal units, printed with exactly 6 decimals
 * - price:  limit price in whole cents, 1..99 (1¢ tick)
 * - m:      Hypeline market id (the program maps it to the pm-AMM market)
 * - e:      unix expiry (seconds); the engine also cancels at trading close
 * - n:      the maker's cancel-all generation (on-chain nonce)
 * - s:      random u32 so identical orders get distinct hashes
 * The signer's public key is the maker: it is carried by the ed25519
 * instruction itself, so it is not repeated in the text.
 */
import { sha256 } from "@noble/hashes/sha256";

export const ORDER_VERSION = 1;
export const PRICE_TICKS = 100; // cents
export const MIN_PRICE = 1;
export const MAX_PRICE = 99;
export const SHARE_DECIMALS = 6;
export const SHARE_UNIT = 1_000_000n;
/** Smallest order: 1 share. */
export const MIN_SIZE_RAW = SHARE_UNIT;
/** Taker fee on order-book fills, in basis points of the USDC leg (maker pays 0). */
export const BOOK_TAKER_FEE_BPS = 100;

export type OrderSide = "BUY" | "SELL";
export type OrderOutcome = "YES" | "NO";

export interface Order {
  side: OrderSide;
  outcome: OrderOutcome;
  /** Shares, raw 6-decimal units. */
  size: bigint;
  /** Limit price in cents (1..99). */
  price: number;
  marketId: number;
  /** Unix seconds. */
  expiry: number;
  nonce: number;
  salt: number;
}

export interface SignedOrder extends Order {
  maker: string; // base58 public key
  signature: string; // base58 ed25519 signature over orderMessage(order)
}

const U32 = 0xffff_ffff;
const U64 = (1n << 64n) - 1n;

export function validateOrder(o: Order): string | null {
  if (o.side !== "BUY" && o.side !== "SELL") return "bad_side";
  if (o.outcome !== "YES" && o.outcome !== "NO") return "bad_outcome";
  if (!Number.isInteger(o.price) || o.price < MIN_PRICE || o.price > MAX_PRICE) return "bad_price";
  if (typeof o.size !== "bigint" || o.size < MIN_SIZE_RAW || o.size > U64) return "bad_size";
  if (!Number.isSafeInteger(o.marketId) || o.marketId <= 0) return "bad_market";
  if (!Number.isSafeInteger(o.expiry) || o.expiry <= 0) return "bad_expiry";
  if (!Number.isInteger(o.nonce) || o.nonce < 0 || o.nonce > U32) return "bad_nonce";
  if (!Number.isInteger(o.salt) || o.salt < 0 || o.salt > U32) return "bad_salt";
  return null;
}

/** Raw 6-decimal units → "20.000000" (exactly 6 decimals, no grouping). */
export function formatShares(raw: bigint): string {
  const whole = raw / SHARE_UNIT;
  const frac = (raw % SHARE_UNIT).toString().padStart(SHARE_DECIMALS, "0");
  return `${whole}.${frac}`;
}

/** The exact text the wallet signs. Any change here must be mirrored in Rust. */
export function orderMessage(o: Order): string {
  return `Hypeline v${ORDER_VERSION} ${o.side} ${formatShares(o.size)} ${o.outcome} @${o.price}c m${o.marketId} e${o.expiry} n${o.nonce} s${o.salt}`;
}

export const orderMessageBytes = (o: Order) => new TextEncoder().encode(orderMessage(o));

/** sha256 of the signed message, hex. Used as the order id and the on-chain fill-tracking seed. */
export function orderHash(o: Order): string {
  return [...sha256(orderMessageBytes(o))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** USDC (raw 6-dp) for `shares` at `priceCents`, rounded toward the side that pays (never short-changes). */
export function notional(shares: bigint, priceCents: number, roundUp: boolean): bigint {
  const num = shares * BigInt(priceCents);
  const q = num / BigInt(PRICE_TICKS);
  return roundUp && num % BigInt(PRICE_TICKS) !== 0n ? q + 1n : q;
}

/** Random u32 salt. */
export function newSalt(): number {
  const a = new Uint32Array(1);
  globalThis.crypto.getRandomValues(a);
  return a[0];
}

/** JSON-safe form (bigint → string) for HTTP. */
export const orderToJson = (o: SignedOrder) => ({ ...o, size: o.size.toString() });
export const orderFromJson = (j: Record<string, unknown>): SignedOrder => ({ ...(j as unknown as SignedOrder), size: BigInt(String(j.size)) });
