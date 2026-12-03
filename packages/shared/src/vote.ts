/**
 * Community integrity vote.
 *
 * When the integrity engine flags a market (score ≥ VOTE.triggerScore), trading
 * pauses on Hypeline and the traders who were already in the market decide:
 *   "continue" – the growth is genuine enough: resolve by the measured count
 *   "refund"   – cancel the market and make every trader whole
 *
 * Fairness rules
 * - Eligible voters are fixed when the vote opens: wallets with a verified trade
 *   in this market before that moment. Lister and channel owner cannot vote.
 * - Weight = √(volume traded before the vote): big traders count more, but a
 *   100× bigger trader only gets 10× the say, and splitting into many wallets
 *   does not help (√a + √b ≤ √2·√(a+b) and each wallet must have traded first).
 * - Quorum: ≥ min(3, eligible voters) voters AND ≥ 25% of eligible weight.
 *   No quorum → refund (protects traders when nobody shows up).
 * - Weighted majority wins; a tie refunds.
 */
export const VOTE = {
  triggerScore: 60,
  /** a cleared market re-opens a vote only if the score climbs this much higher */
  reopenDelta: 15,
  minVoters: 3,
  quorumWeight: 0.25,
  /** 10% of the market's duration, clamped */
  durationShare: 0.1,
  minDurationSecs: 10 * 60,
  maxDurationSecs: 24 * 3600,
} as const;

export type VoteChoice = "continue" | "refund";

export const voteWeight = (volume: number) => Math.sqrt(Math.max(0, volume));

export function voteDuration(marketDurationSecs: number) {
  return Math.round(Math.min(VOTE.maxDurationSecs, Math.max(VOTE.minDurationSecs, marketDurationSecs * VOTE.durationShare)));
}

export interface Tally {
  continueWeight: number;
  refundWeight: number;
  continueVoters: number;
  refundVoters: number;
  eligibleWeight: number;
  eligibleVoters: number;
  participation: number; // share of eligible weight that voted
  quorumMet: boolean;
  /** what happens if the vote closed now */
  result: VoteChoice;
  /** why that result: majority, tie, or no quorum */
  basis: "majority" | "tie" | "no_quorum";
}

export function tally(
  votes: { choice: VoteChoice; weight: number }[],
  eligible: { weight: number }[],
): Tally {
  const eligibleWeight = eligible.reduce((a, e) => a + e.weight, 0);
  const eligibleVoters = eligible.length;
  const c = votes.filter((v) => v.choice === "continue");
  const r = votes.filter((v) => v.choice === "refund");
  const continueWeight = c.reduce((a, v) => a + v.weight, 0);
  const refundWeight = r.reduce((a, v) => a + v.weight, 0);
  const participation = eligibleWeight > 0 ? (continueWeight + refundWeight) / eligibleWeight : 0;
  const quorumMet = votes.length >= Math.min(VOTE.minVoters, eligibleVoters) && eligibleVoters > 0 && participation >= VOTE.quorumWeight - 1e-12;
  let result: VoteChoice = "refund";
  let basis: Tally["basis"] = "no_quorum";
  if (quorumMet) {
    if (Math.abs(continueWeight - refundWeight) < 1e-9) basis = "tie";
    else {
      basis = "majority";
      result = continueWeight > refundWeight ? "continue" : "refund";
    }
  }
  return { continueWeight, refundWeight, continueVoters: c.length, refundVoters: r.length, eligibleWeight, eligibleVoters, participation, quorumMet, result, basis };
}

/**
 * Refund plan for a cancelled market. pm-AMM binary markets cannot be voided
 * on-chain, so the market resolves to one side and the treasury tops every
 * trader up to their net cost:
 *   refund_i = max(0, cost_i − winningShares_i)
 * The side is chosen to leave the least windfall (shares worth more than what
 * was paid), so the cancellation is as close to "nobody wins, nobody loses" as
 * the chain allows. Ties resolve NO.
 */
export function refundPlan(positions: { wallet: string; cost: number; yes: number; no: number }[]) {
  const evalSide = (side: "yes" | "no") => {
    let windfall = 0;
    let refunds = 0;
    const lines = positions.map((p) => {
      const shares = side === "yes" ? p.yes : p.no;
      const cost = Math.max(0, p.cost);
      windfall += Math.max(0, shares - cost);
      const refund = Math.max(0, cost - shares);
      refunds += refund;
      return { wallet: p.wallet, cost, shares, refund };
    });
    return { side, windfall, refunds, lines };
  };
  const y = evalSide("yes");
  const n = evalSide("no");
  return y.windfall < n.windfall - 1e-9 ? y : n;
}
