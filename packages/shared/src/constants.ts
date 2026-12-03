/** Product + chain constants shared by server and web. Devnet only. */
export const APP_NAME = "Hypeline";

export const DEVNET = {
  rpc: "https://api.devnet.solana.com",
  programId: "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y",
  usdcMint: "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ", // mUSDC, 6 dp
  faucetUrl: "https://pm-amm-devnet.vercel.app/api/faucet",
  memoProgramId: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
} as const;

export const USDC_DECIMALS = 6;
export const MICRO = 1_000_000;

/** Economics (mUSDC, human units). */
export const RULES = {
  creatorBond: 10,
  /** non-refundable listing fee, paid with the bond, kept by the treasury */
  creationFee: 1,
  disputeBond: 25,
  disputeReward: 10,
  seedLiquidity: 100,
  /** Max potential payout (winning tokens) a single wallet may hold per market. */
  payoutCapPerWallet: 500,
  swapFeeBps: 200,
  minDurationSecs: 15 * 60,
  maxDurationSecs: 180 * 86_400,
  minThresholdMultiple: 1.1,
  openingPriceMin: 0.03,
  openingPriceMax: 0.97,
  snapshotEverySecs: 15 * 60,
  anchorEverySecs: 60 * 60,
} as const;

export const INTEGRITY_LEVELS = { watch: 30, flagged: 60 } as const;

export const solscanTx = (sig: string) => `https://solscan.io/tx/${sig}?cluster=devnet`;
export const solscanAccount = (a: string) => `https://solscan.io/account/${a}?cluster=devnet`;

/**
 * Fee split. The pm-AMM program charges 2% on the USDC leg of every buy/sell
 * and splits it on-chain 50/50 between the protocol DAO and the market
 * authority (Hypeline's keeper). Hypeline then splits its half off-chain:
 */
export const FEES = {
  totalBps: 200,
  protocolShare: 0.5, // → pm-AMM protocol DAO, on-chain
  authorityShare: 0.5, // → Hypeline (market authority), on-chain
  /** Hypeline's half, re-allocated by the ledger: */
  split: { creator: 0.4, lister: 0.1, treasury: 0.5 },
} as const;

/** Share of trading volume that each party receives (derived from FEES). */
export const FEE_OF_VOLUME = {
  protocol: (FEES.totalBps / 10_000) * FEES.protocolShare,
  creator: (FEES.totalBps / 10_000) * FEES.authorityShare * FEES.split.creator,
  lister: (FEES.totalBps / 10_000) * FEES.authorityShare * FEES.split.lister,
  treasury: (FEES.totalBps / 10_000) * FEES.authorityShare * FEES.split.treasury,
} as const;

/**
 * Creator rewards: every market on a channel is a "mission". The creator share
 * of fees is escrowed per market and paid out only if the mission is hit cleanly.
 */
export const CREATOR = {
  /** of a missed mission's escrow: to the streak bonus pool, the rest to treasury */
  missToPool: 0.5,
  /** missions considered for the tier */
  window: 10,
  strikeWindowDays: 90,
  strikesToSuspend: 2,
  suspendDays: 30,
  minClaim: 1,
  verifyCodeTtlDays: 7,
  tiers: [
    { key: "rookie", multiplier: 1, minHits: 0, minRate: 0, minStreak: 0 },
    { key: "rising", multiplier: 1.25, minHits: 2, minRate: 0.4, minStreak: 0 },
    { key: "star", multiplier: 1.5, minHits: 4, minRate: 0.6, minStreak: 0 },
    { key: "legend", multiplier: 2, minHits: 6, minRate: 0.75, minStreak: 3 },
  ],
} as const;

export type CreatorTierKey = (typeof CREATOR.tiers)[number]["key"];

/** Tier from the last `window` missions (newest first) and the current streak. */
export function creatorTier(recent: ("hit" | "miss" | "flagged")[], streak: number) {
  const w = recent.slice(0, CREATOR.window);
  const hits = w.filter((r) => r === "hit").length;
  const rate = w.length ? hits / w.length : 0;
  let tier: (typeof CREATOR.tiers)[number] = CREATOR.tiers[0];
  for (const t of CREATOR.tiers) if (hits >= t.minHits && rate >= t.minRate && streak >= t.minStreak) tier = t;
  return { ...tier, hits, rate, window: w.length };
}

/** Fee charged by the AMM on one trade, from the user's USDC leg. */
export function feeOfTrade(direction: string, usdc: number) {
  const r = FEES.totalBps / 10_000;
  if (direction.startsWith("buy")) return Math.abs(usdc) * r; // taken off the input
  if (direction.startsWith("sell")) return (Math.abs(usdc) / (1 - r)) * r; // taken off the curve output
  return 0; // claims / redemptions are free
}
