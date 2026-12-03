/** Sign-In With Solana: nonce → wallet signs a message → session cookie. */
import crypto from "node:crypto";
import { createRequire } from "node:module";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { APP_NAME } from "@hypeline/shared";
import { db, now } from "./db";
import { env } from "./env";

const require = createRequire(import.meta.url);
const nacl = require("tweetnacl") as typeof import("tweetnacl");
const bs58 = (require("bs58") as { default: typeof import("bs58").default }).default ?? require("bs58");

const COOKIE = "hl_session";
const SESSION_DAYS = 30;

export function isWallet(s: string) {
  try {
    return bs58.decode(s).length === 32;
  } catch {
    return false;
  }
}

export function issueNonce(wallet: string, origin: string) {
  const nonce = crypto.randomBytes(16).toString("hex");
  const issued = new Date().toISOString();
  // Sign-In With Solana (CAIP-122) layout. Wallets such as Phantom parse it and
  // check the first-line domain against the page asking for the signature: it
  // must be the site's real host, or the wallet warns or refuses to sign.
  let domain = "localhost";
  try {
    domain = new URL(origin).host;
  } catch {
    /* keep the fallback */
  }
  const message = [
    `${domain} wants you to sign in with your Solana account:`,
    wallet,
    "",
    `Sign in to ${APP_NAME} to trade, vote, create markets and comment. Free: this does not send a transaction.`,
    "",
    `URI: ${origin}`,
    "Version: 1",
    "Chain ID: devnet",
    `Nonce: ${nonce}`,
    `Issued At: ${issued}`,
  ].join("\n");
  db.prepare("DELETE FROM nonces WHERE expires_ts < ?").run(now());
  db.prepare("INSERT INTO nonces (nonce, wallet, message, expires_ts) VALUES (?, ?, ?, ?)").run(nonce, wallet, message, now() + 600);
  return { nonce, message };
}

/** Pure check of an ed25519 signature over a UTF-8 message (unit tested). */
export function verifySignature(wallet: string, message: string, signatureB58: string) {
  try {
    return nacl.sign.detached.verify(new TextEncoder().encode(message), bs58.decode(signatureB58), bs58.decode(wallet));
  } catch {
    return false;
  }
}

export function verifyAndLogin(c: Context, wallet: string, message: string, signature: string): string | null {
  const nonce = /Nonce: ([0-9a-f]{32})/.exec(message)?.[1];
  if (!nonce) return "malformed message";
  const row = db.prepare("SELECT * FROM nonces WHERE nonce = ?").get(nonce) as
    | { wallet: string; message: string; expires_ts: number }
    | undefined;
  if (!row || row.wallet !== wallet || row.message !== message) return "unknown or reused nonce";
  if (row.expires_ts < now()) return "sign-in request expired";
  if (!verifySignature(wallet, message, signature)) return "invalid signature";
  db.prepare("DELETE FROM nonces WHERE nonce = ?").run(nonce);
  db.prepare("INSERT OR IGNORE INTO users (wallet, name, created_ts) VALUES (?, NULL, ?)").run(wallet, now());
  const token = crypto.randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO sessions (token, wallet, expires_ts) VALUES (?, ?, ?)").run(token, wallet, now() + SESSION_DAYS * 86_400);
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    sameSite: "Lax",
    secure: env.cookieSecure,
    path: "/",
    maxAge: SESSION_DAYS * 86_400,
  });
  return null;
}

export function sessionWallet(c: Context): string | null {
  const token = getCookie(c, COOKIE);
  if (!token) return null;
  const row = db.prepare("SELECT wallet, expires_ts FROM sessions WHERE token = ?").get(token) as
    | { wallet: string; expires_ts: number }
    | undefined;
  if (!row || row.expires_ts < now()) return null;
  return row.wallet;
}

export function logout(c: Context) {
  const token = getCookie(c, COOKIE);
  if (token) db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
  deleteCookie(c, COOKIE, { path: "/" });
}

export const requireAuth: MiddlewareHandler<{ Variables: { wallet: string } }> = async (c, next) => {
  const wallet = sessionWallet(c);
  if (!wallet) return c.json({ error: "Sign in with your wallet first" }, 401);
  c.set("wallet", wallet);
  await next();
};
