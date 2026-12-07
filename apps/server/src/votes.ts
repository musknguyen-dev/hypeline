/**
 * Community integrity vote (see packages/shared/src/vote.ts for the rules).
 * Lifecycle:  flagged → voting ─┬─ continue → back to normal (flag cleared)
 *                               └─ refund   → voiding → (at close) resolve + refunds → voided
 */
import { refundPlan, tally, VOTE, voteDuration, voteWeight, type IntegrityReport, type VoteChoice } from "@hypeline/shared";
import * as chain from "./chain";
import { db, logEvent, now } from "./db";
import type { MarketRow } from "./markets";

for (const sql of [
  "ALTER TABLE markets ADD COLUMN vote_state TEXT NOT NULL DEFAULT 'none'",
  "ALTER TABLE markets ADD COLUMN cleared_score INTEGER",
  "ALTER TABLE markets ADD COLUMN prev_status TEXT",
  "ALTER TABLE markets ADD COLUMN creation_fee REAL NOT NULL DEFAULT 0",
  "ALTER TABLE markets ADD COLUMN bond_amount REAL",
]) {
  try {
    db.exec(sql);
  } catch {
    /* column exists */
  }
}

// bonds posted before the amount was stored per market were 50 mUSDC
db.exec("UPDATE markets SET bond_amount = 50 WHERE bond_tx IS NOT NULL AND bond_amount IS NULL");

db.exec(`
CREATE TABLE IF NOT EXISTS integrity_votes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  market_id INTEGER NOT NULL,
  opened_ts INTEGER NOT NULL,
  ends_ts INTEGER NOT NULL,
  trigger_score INTEGER NOT NULL,
  signals TEXT NOT NULL,
  eligible TEXT NOT NULL,
  status TEXT NOT NULL,
  result TEXT,
  basis TEXT,
  tally TEXT
);
CREATE INDEX IF NOT EXISTS integrity_votes_market ON integrity_votes(market_id);
CREATE TABLE IF NOT EXISTS integrity_ballots (
  vote_id INTEGER NOT NULL,
  wallet TEXT NOT NULL,
  choice TEXT NOT NULL,
  weight REAL NOT NULL,
  ts INTEGER NOT NULL,
  PRIMARY KEY (vote_id, wallet)
);
CREATE TABLE IF NOT EXISTS market_refunds (
  market_id INTEGER NOT NULL,
  wallet TEXT NOT NULL,
  cost REAL NOT NULL,
  shares REAL NOT NULL,
  amount REAL NOT NULL,
  tx TEXT,
  ts INTEGER NOT NULL,
  PRIMARY KEY (market_id, wallet)
);
`);

interface VoteRow {
  id: number;
  market_id: number;
  opened_ts: number;
  ends_ts: number;
  trigger_score: number;
  signals: string;
  eligible: string;
  status: "open" | "closed";
  result: VoteChoice | null;
  basis: string | null;
  tally: string | null;
}

type Eligible = { wallet: string; volume: number; weight: number };

const currentVote = (marketId: number) =>
  db.prepare("SELECT * FROM integrity_votes WHERE market_id = ? AND status != 'cancelled' ORDER BY id DESC LIMIT 1").get(marketId) as VoteRow | undefined;

/** Traders who may vote on a market's integrity: everyone who traded before `at`, except the lister and the channel owner. */
function electorate(r: MarketRow, at: number): Eligible[] {
  const channelOwner = (db.prepare("SELECT wallet FROM channel_owners WHERE channel_id = ?").get(r.channel_id) as { wallet: string } | undefined)?.wallet;
  const excluded = new Set([r.proposer, channelOwner].filter(Boolean));
  const rows = db
    .prepare("SELECT wallet, SUM(ABS(usdc)) volume FROM trades WHERE market_id = ? AND ts <= ? AND direction != 'claim' GROUP BY wallet")
    .all(r.id, at) as { wallet: string; volume: number }[];
  return rows.filter((x) => !excluded.has(x.wallet)).map((x) => ({ wallet: x.wallet, volume: x.volume, weight: voteWeight(x.volume) }));
}

/** A vote only makes sense when someone holds a stake to protect. */
export const hasElectorate = (r: MarketRow) => electorate(r, now()).length > 0;

/** Does this integrity report require a (new) community vote? */
export function needsVote(r: MarketRow & { vote_state?: string; cleared_score?: number | null }, report: IntegrityReport) {
  if (["resolved", "rejected", "voting", "voiding", "voided", "pending"].includes(r.status)) return false;
  if (report.score < VOTE.triggerScore) return false;
  // nobody traded yet: there is no one to ask and nothing to refund, so trading stays open;
  // the flag still counts at resolution (organic-counts rule)
  if (!hasElectorate(r)) return false;
  if (r.vote_state === "cleared") return report.score >= (r.cleared_score ?? 0) + VOTE.reopenDelta;
  return r.vote_state !== "refund";
}

/** Freeze the electorate and open a vote. */
export function openVote(r: MarketRow, report: IntegrityReport) {
  const t = now();
  const eligible = electorate(r, t);
  const ends = t + voteDuration(r.deadline_ts - r.created_ts);
  const id = Number(
    db
      .prepare("INSERT INTO integrity_votes (market_id, opened_ts, ends_ts, trigger_score, signals, eligible, status) VALUES (?,?,?,?,?,?,'open')")
      .run(r.id, t, ends, report.score, JSON.stringify(report.signals), JSON.stringify(eligible)).lastInsertRowid,
  );
  db.prepare("UPDATE markets SET prev_status = status, status = 'voting', vote_state = 'open' WHERE id = ?").run(r.id);
  logEvent(r.id, "vote_opened", { vote: id, score: report.score, ends, eligible: eligible.length });
  return id;
}

function voteTally(v: VoteRow) {
  const eligible = JSON.parse(v.eligible) as Eligible[];
  const ballots = db.prepare("SELECT wallet, choice, weight, ts FROM integrity_ballots WHERE vote_id = ?").all(v.id) as {
    wallet: string;
    choice: VoteChoice;
    weight: number;
    ts: number;
  }[];
  return { eligible, ballots, tally: tally(ballots, eligible) };
}

export function castBallot(marketId: number, wallet: string, choice: VoteChoice): { ok: true } | { ok: false; reason: string } {
  const v = currentVote(marketId);
  if (!v || v.status !== "open") return { ok: false, reason: "no_open_vote" };
  if (now() >= v.ends_ts) return { ok: false, reason: "vote_closed" };
  const me = (JSON.parse(v.eligible) as Eligible[]).find((e) => e.wallet === wallet);
  if (!me) return { ok: false, reason: "not_eligible" };
  db.prepare(
    "INSERT INTO integrity_ballots (vote_id, wallet, choice, weight, ts) VALUES (?,?,?,?,?) ON CONFLICT(vote_id, wallet) DO UPDATE SET choice = excluded.choice, ts = excluded.ts",
  ).run(v.id, wallet, choice, me.weight, now());
  return { ok: true };
}

/** Public view of the latest vote of a market (+ the caller's eligibility). */
export function voteView(marketId: number, wallet: string | null) {
  const v = currentVote(marketId);
  if (!v) return null;
  const { eligible, ballots, tally: t } = voteTally(v);
  const final = v.status === "closed" && v.tally ? (JSON.parse(v.tally) as typeof t) : t;
  const me = wallet ? eligible.find((e) => e.wallet === wallet) : undefined;
  const refunds =
    v.result === "refund"
      ? (db.prepare("SELECT wallet, cost, shares, amount, tx FROM market_refunds WHERE market_id = ?").all(marketId) as {
          wallet: string;
          cost: number;
          shares: number;
          amount: number;
          tx: string | null;
        }[])
      : [];
  return {
    id: v.id,
    status: v.status,
    openedTs: v.opened_ts,
    endsTs: v.ends_ts,
    triggerScore: v.trigger_score,
    signals: JSON.parse(v.signals),
    result: v.result,
    basis: v.basis,
    tally: final,
    ballots: ballots.map((b) => ({ wallet: b.wallet, choice: b.choice, weight: b.weight, ts: b.ts })),
    me: wallet ? { eligible: !!me, weight: me?.weight ?? 0, volume: me?.volume ?? 0, choice: ballots.find((b) => b.wallet === wallet)?.choice ?? null } : null,
    refunds,
  };
}

/**
 * A vote opened by a signal that later turned out to be a platform-wide
 * counter refresh (not manipulation): when the recomputed score is back under
 * the trigger and nobody has voted yet, close it as dismissed and restore the
 * market. Once a ballot is cast the vote runs to its end as usual.
 */
export function dismissFalseAlarm(r: MarketRow & { prev_status?: string | null }, report: IntegrityReport) {
  if (r.status !== "voting" || report.score >= VOTE.triggerScore) return false;
  const v = currentVote(r.id);
  if (!v || v.status !== "open") return false;
  const ballots = (db.prepare("SELECT COUNT(*) n FROM integrity_ballots WHERE vote_id = ?").get(v.id) as { n: number }).n;
  if (ballots > 0) return false;
  db.prepare("UPDATE integrity_votes SET status = 'closed', result = 'continue', basis = 'dismissed' WHERE id = ?").run(v.id);
  db.prepare("UPDATE markets SET status = ?, vote_state = 'none' WHERE id = ?").run(r.prev_status ?? "live", r.id);
  logEvent(r.id, "vote_dismissed", { vote: v.id, score: report.score, reason: "platform_refresh" });
  return true;
}

/**
 * Undo community refunds that should not have happened: the vote closed on
 * "no quorum" without a single ballot, the refund has not been executed yet
 * (that only happens after trading closes), and either the current engine
 * scores the market under the trigger or nobody was eligible to vote at all.
 * The market goes back to where it was; the vote is recorded as dismissed.
 * Returns the restored market ids.
 */
export function restoreFalseRefunds(rescore: (r: MarketRow) => IntegrityReport): number[] {
  const restored: number[] = [];
  const rows = db.prepare("SELECT * FROM markets WHERE status = 'voiding'").all() as unknown as (MarketRow & { prev_status: string | null })[];
  for (const r of rows) {
    const v = currentVote(r.id);
    if (!v || v.status !== "closed" || v.result !== "refund" || v.basis !== "no_quorum") continue;
    const ballots = (db.prepare("SELECT COUNT(*) n FROM integrity_ballots WHERE vote_id = ?").get(v.id) as { n: number }).n;
    const paid = (db.prepare("SELECT COUNT(*) n FROM market_refunds WHERE market_id = ?").get(r.id) as { n: number }).n;
    if (ballots > 0 || paid > 0 || r.resolve_tx) continue;
    const report = rescore(r);
    // nobody could vote: under the current rules no vote would have opened (the flag still counts at resolution)
    const noElectorate = (JSON.parse(v.eligible) as Eligible[]).length === 0;
    if (report.score >= VOTE.triggerScore && !noElectorate) continue;
    db.prepare("UPDATE integrity_votes SET result = 'continue', basis = 'dismissed' WHERE id = ?").run(v.id);
    db.prepare("UPDATE markets SET status = ?, vote_state = 'none', outcome_reason = NULL WHERE id = ?").run(r.prev_status ?? "live", r.id);
    logEvent(r.id, "vote_dismissed", { vote: v.id, score: report.score, reason: "rescored_clean" });
    restored.push(r.id);
  }
  return restored;
}

/** Close votes that ended. Called by the keeper every tick. */
export function closeDueVotes() {
  const due = db.prepare("SELECT * FROM integrity_votes WHERE status = 'open' AND ends_ts <= ?").all(now()) as unknown as VoteRow[];
  for (const v of due) {
    const { tally: t } = voteTally(v);
    db.prepare("UPDATE integrity_votes SET status = 'closed', result = ?, basis = ?, tally = ? WHERE id = ?").run(t.result, t.basis, JSON.stringify(t), v.id);
    const m = db.prepare("SELECT * FROM markets WHERE id = ?").get(v.market_id) as unknown as MarketRow & { prev_status: string | null };
    if (t.result === "continue") {
      // back to where it was; the keeper's time-based transitions take it from there
      db.prepare("UPDATE markets SET status = ?, vote_state = 'cleared', cleared_score = ? WHERE id = ?").run(m.prev_status ?? "live", v.trigger_score, m.id);
    } else {
      db.prepare("UPDATE markets SET status = 'voiding', vote_state = 'refund', outcome_reason = 'community_refund' WHERE id = ?").run(m.id);
    }
    logEvent(m.id, "vote_closed", { vote: v.id, result: t.result, basis: t.basis, continue: t.continueWeight, refund: t.refundWeight });
  }
}

/**
 * Execute a community refund once the market's on-chain trading has closed
 * (pm-AMM can only resolve after endTs). Idempotent: payouts already sent are skipped.
 */
export async function executeRefund(m: MarketRow): Promise<{ side: "yes" | "no"; tx: string | null } | null> {
  if (now() < m.close_ts) return null;
  const v = currentVote(m.id);
  const cutoff = v?.opened_ts ?? now();
  const costs = db
    .prepare("SELECT wallet, SUM(usdc) cost FROM trades WHERE market_id = ? AND ts <= ? AND direction != 'claim' GROUP BY wallet")
    .all(m.id, cutoff) as { wallet: string; cost: number }[];
  const positions: { wallet: string; cost: number; yes: number; no: number }[] = [];
  if (m.pda) {
    const { PublicKey } = await import("@solana/web3.js");
    const market = new PublicKey(m.pda);
    const yesMint = chain.client.yesMint(market);
    const noMint = chain.client.noMint(market);
    for (const c of costs) {
      const owner = new PublicKey(c.wallet);
      const [yes, no] = await Promise.all([tokenBal(owner, yesMint), tokenBal(owner, noMint)]);
      positions.push({ wallet: c.wallet, cost: c.cost, yes, no });
    }
  }
  const plan = refundPlan(positions);
  let tx: string | null = null;
  if (m.pda && !m.resolve_tx) tx = await chain.resolveMarket(m.pda, plan.side);
  for (const l of plan.lines) {
    const done = db.prepare("SELECT tx FROM market_refunds WHERE market_id = ? AND wallet = ?").get(m.id, l.wallet) as { tx: string | null } | undefined;
    if (done?.tx) continue;
    let sig: string | null = null;
    if (l.refund >= 0.000001) sig = await chain.payout(l.wallet, Math.floor(l.refund * 1e6) / 1e6);
    db.prepare(
      "INSERT INTO market_refunds (market_id, wallet, cost, shares, amount, tx, ts) VALUES (?,?,?,?,?,?,?) ON CONFLICT(market_id, wallet) DO UPDATE SET tx = excluded.tx, amount = excluded.amount",
    ).run(m.id, l.wallet, l.cost, l.shares, l.refund, sig ?? (l.refund < 0.000001 ? "none" : null), now());
  }
  db.prepare("UPDATE markets SET status = 'voided', outcome = ?, resolve_tx = COALESCE(resolve_tx, ?), price = ? WHERE id = ?").run(
    plan.side,
    tx,
    plan.side === "yes" ? 1 : 0,
    m.id,
  );
  logEvent(m.id, "refunded", { side: plan.side, refunds: plan.refunds, wallets: plan.lines.length, tx });
  return { side: plan.side, tx };
}

async function tokenBal(owner: import("@solana/web3.js").PublicKey, mint: import("@solana/web3.js").PublicKey) {
  const { getAssociatedTokenAddressSync } = await import("@solana/spl-token");
  try {
    const b = await chain.connection.getTokenAccountBalance(getAssociatedTokenAddressSync(mint, owner));
    return Number(b.value.uiAmount ?? 0);
  } catch {
    return 0;
  }
}
