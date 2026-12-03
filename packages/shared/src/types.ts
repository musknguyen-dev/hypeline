export type MarketType = "video_views" | "channel_subs" | "channel_views" | "video_duel";

/**
 * pending   – proposal accepted, waiting for on-chain creation
 * live      – trading open
 * closed    – trading closed, waiting for the deadline measurement
 * auditing  – measured, audit window running (fake-view purge re-check)
 * proposed  – outcome proposed, dispute window open
 * disputed  – a dispute is open, under review
 * resolved  – resolved on-chain
 * rejected  – proposal rejected before listing (bond refunded)
 */
export type MarketStatus =
  | "pending"
  | "live"
  | "closed"
  | "auditing"
  | "proposed"
  | "disputed"
  | "resolved"
  | "rejected"
  /** integrity flagged: trading paused while traders vote continue / refund */
  | "voting"
  /** the vote chose refund: waiting for the on-chain close to resolve + refund */
  | "voiding"
  /** cancelled by the community: resolved on-chain and traders refunded */
  | "voided";

export type Outcome = "yes" | "no";
export type IntegrityLevel = "clean" | "watch" | "flagged";

export interface Snapshot {
  ts: number; // unix secs
  views: number;
  likes: number;
  comments: number;
  subs: number;
}

export interface YtVideo {
  kind: "video";
  id: string;
  title: string;
  channelId: string;
  channelTitle: string;
  channelAvatar: string | null;
  thumbnail: string;
  publishedAt: number; // unix secs
  views: number;
  likes: number;
  comments: number;
  channelSubs: number;
  available: boolean;
}

export interface YtChannel {
  kind: "channel";
  id: string;
  title: string;
  handle: string | null;
  avatar: string | null;
  thumbnail: string; // latest upload thumbnail or avatar
  publishedAt: number;
  subs: number;
  views: number;
  videoCount: number;
  available: boolean;
}

export type YtTarget = YtVideo | YtChannel;

export interface Timeline {
  createdTs: number;
  closeTs: number;
  deadlineTs: number;
  auditEndTs: number;
  disputeEndTs: number;
}

export type SignalKey =
  | "like_ratio"
  | "comment_ratio"
  | "velocity_spike"
  | "audit_drop"
  | "sub_spike"
  | "unavailable";

export interface IntegritySignal {
  key: SignalKey;
  severity: number; // 0..1
  value: number;
  baseline: number;
  ts: number | null;
}

export interface IntegrityReport {
  score: number; // 0..100
  level: IntegrityLevel;
  signals: IntegritySignal[];
}

/** Latest YouTube counts of the market's target, with change over the last 24 h. */
export interface TargetStats {
  views: number;
  likes: number;
  comments: number;
  subs: number;
  ts: number;
  d24: { views: number; likes: number; comments: number; subs: number; hours: number };
}

/** Where the oracle reads the counts from. */
export type DataSource = "youtube_api" | "youtube_rss" | "simulation";

/** Video B of a head-to-head market (video A is the market's own target). */
export interface VersusDTO {
  targetId: string;
  title: string;
  channelId: string;
  channelTitle: string;
  channelAvatar: string | null;
  thumbnail: string;
  stats: TargetStats | null;
}

export interface MarketDTO {
  stats: TargetStats | null;
  /** head-to-head only: the other video */
  versus: VersusDTO | null;
  source: DataSource;
  id: number;
  pda: string | null;
  chainMarketId: number | null;
  type: MarketType;
  targetId: string;
  channelId: string;
  title: string;
  channelTitle: string;
  channelAvatar: string | null;
  thumbnail: string;
  threshold: number;
  current: number;
  startValue: number;
  timeline: Timeline;
  status: MarketStatus;
  outcome: Outcome | null;
  /** outcome proposed after the audit (status proposed / disputed) */
  proposedOutcome?: Outcome | null;
  outcomeReason: string | null;
  proposer: string | null;
  /** Display name of the Hypeline user who listed the market (null = listed by Hypeline). */
  proposerName: string | null;
  modelProbability: number;
  price: number; // last known YES price (0..1)
  volume: number; // mUSDC
  traders: number;
  integrity: IntegrityReport;
  createTx: string | null;
  resolveTx: string | null;
  bondTx: string | null;
  bondStatus: "held" | "refunded" | "slashed" | null;
}

export interface MarketDetailDTO extends MarketDTO {
  history: { ts: number; price: number }[];
  series: Snapshot[];
  /** head-to-head only: video B's snapshots */
  versusSeries: Snapshot[];
  anchors: { ts: number; head: string; tx: string | null }[];
  disputes: DisputeDTO[];
  proposedOutcome: Outcome | null;
}

export interface TradeDTO {
  sig: string;
  marketId: number;
  wallet: string;
  direction: string;
  usdc: number;
  tokens: number;
  price: number;
  ts: number;
}

export interface DisputeDTO {
  id: number;
  marketId: number;
  wallet: string;
  reason: string;
  status: "open" | "upheld" | "rejected";
  bondTx: string;
  ts: number;
}

export interface CommentDTO {
  id: number;
  marketId: number;
  wallet: string;
  name: string | null;
  body: string;
  ts: number;
}

export interface UserDTO {
  wallet: string;
  name: string | null;
  createdTs: number;
}
