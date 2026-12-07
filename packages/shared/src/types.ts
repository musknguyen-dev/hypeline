export type MarketType =
  | "video_views"
  | "channel_subs"
  | "channel_views"
  | "video_duel"
  | "x_post_likes"
  | "x_post_reposts"
  | "x_post_views"
  | "x_followers";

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
  /** X posts only: reposts, quotes and bookmarks */
  reposts?: number;
  quotes?: number;
  bookmarks?: number;
  /**
   * X posts only: the like count read from a SECOND, independent source
   * (X's embed / syndication service) in the same round. Null when that source
   * did not answer. Lets anyone check the primary source was not tampered with.
   */
  altLikes?: number | null;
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

export interface XMedia {
  type: "photo" | "video" | "gif";
  url: string; // image (photo) or poster frame (video / gif)
  width: number;
  height: number;
}

/** An X (Twitter) post, read from FxTwitter and cross-checked with X's syndication service. */
export interface XPost {
  kind: "x_post";
  /** `xt_<post id>` */
  id: string;
  postId: string;
  text: string;
  /** `xu_<author user id>` */
  authorId: string;
  authorName: string;
  handle: string;
  authorAvatar: string | null;
  verified: "blue" | "business" | "government" | null;
  media: XMedia[];
  /** quoted post, when this one quotes another */
  quote: { handle: string; name: string; text: string } | null;
  publishedAt: number;
  likes: number;
  reposts: number;
  replies: number;
  quotes: number;
  bookmarks: number;
  views: number | null;
  authorFollowers: number;
  altLikes: number | null;
  available: boolean;
}

/** An X (Twitter) account. */
export interface XAccount {
  kind: "x_account";
  /** `xu_<numeric user id>` */
  id: string;
  userId: string;
  name: string;
  handle: string;
  avatar: string | null;
  banner: string | null;
  bio: string;
  verified: "blue" | "business" | "government" | null;
  publishedAt: number;
  followers: number;
  following: number;
  posts: number;
  available: boolean;
}

export type AnyTarget = YtTarget | XPost | XAccount;

/** What the market card / page needs to draw an X post or account. */
export interface XMeta {
  kind: "x_post" | "x_account";
  handle: string;
  name: string;
  avatar: string | null;
  verified: "blue" | "business" | "government" | null;
  text: string;
  media: XMedia[];
  quote: { handle: string; name: string; text: string } | null;
  url: string;
  publishedAt: number;
  banner?: string | null;
}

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
  | "unavailable"
  /** X: a burst of likes / reposts that brings no replies, quotes or bookmarks (bot engagement) */
  | "x_mix"
  /** X: likes / reposts jump while views barely move (engagement nobody saw) */
  | "x_reach"
  /** X: followers jump in one interval far above the account's usual pace */
  | "follower_spike"
  /** X: the two independent data sources disagree on the like count */
  | "source_mismatch";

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
  /** X posts only */
  reposts?: number;
  quotes?: number;
  bookmarks?: number;
  ts: number;
  d24: { views: number; likes: number; comments: number; subs: number; reposts?: number; hours: number };
}

/** Where the oracle reads the counts from. */
export type DataSource = "youtube_api" | "youtube_rss" | "simulation" | "x_fxtwitter";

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
  /** X markets only: the post / account as it is drawn */
  x?: XMeta | null;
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
