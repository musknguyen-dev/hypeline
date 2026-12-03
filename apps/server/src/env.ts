import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEVNET } from "@hypeline/shared";

const here = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_ROOT = path.resolve(here, "..");

export const env = {
  port: Number(process.env.PORT ?? 8795),
  dbPath: process.env.DB_PATH ?? path.join(SERVER_ROOT, "hypeline.db"),
  rpcUrl: process.env.RPC_URL ?? DEVNET.rpc,
  youtubeKey: process.env.YOUTUBE_API_KEY ?? "",
  keeperWalletPath: process.env.KEEPER_WALLET ?? path.join(SERVER_ROOT, "keeper-wallet.json"),
  adminToken: process.env.ADMIN_TOKEN ?? "",
  /** Keeper tick interval. */
  tickMs: Number(process.env.KEEPER_TICK_MS ?? 20_000),
  keeperEnabled: process.env.KEEPER !== "off",
  webOrigin: process.env.WEB_ORIGIN ?? "http://localhost:5195",
  webDist: process.env.WEB_DIST ?? path.resolve(SERVER_ROOT, "../web/dist"),
  cookieSecure: process.env.COOKIE_SECURE === "1",
  /** User-created markets are off for now: only Hypeline lists markets. */
  createEnabled: process.env.CREATE_ENABLED !== "0",
};

export const mockMode = !env.youtubeKey;
