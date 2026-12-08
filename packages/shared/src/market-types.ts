import type { MarketType } from "./types";

/**
 * Every kind of market and what each one measures.
 *
 * YouTube
 * - video_views:   one video's views ≥ threshold at the deadline
 * - channel_subs:  a channel's public subscriber count ≥ threshold (3 s.f.)
 * - channel_views: a channel's total (lifetime) views ≥ threshold. Exact,
 *                  never rounded, and huge, so buying enough fakes to move it
 *                  costs far more than any market could pay.
 * - video_duel:    head-to-head. YES if video A has MORE views than video B at
 *                  the deadline. Stored as the margin A − B against threshold 1.
 *
 * X (Twitter)
 * - x_post_likes:   one post's likes ≥ threshold at the deadline
 * - x_post_reposts: one post's reposts ≥ threshold at the deadline
 * - x_post_views:   one post's views ≥ threshold at the deadline
 * - x_followers:    an account's followers ≥ threshold at the deadline
 */
export const MARKET_TYPES = [
  "video_views",
  "channel_subs",
  "channel_views",
  "video_duel",
  "x_post_likes",
  "x_post_reposts",
  "x_post_views",
  "x_followers",
] as const satisfies readonly MarketType[];

export const X_MARKET_TYPES = ["x_post_likes", "x_post_reposts", "x_post_views", "x_followers"] as const satisfies readonly MarketType[];

export type TargetKind = "video" | "channel" | "x_post" | "x_account";

/** Which kind of thing does this market read? */
export const targetKindOf = (t: MarketType): TargetKind =>
  t === "channel_subs" || t === "channel_views"
    ? "channel"
    : t === "x_followers"
      ? "x_account"
      : t === "x_post_likes" || t === "x_post_reposts" || t === "x_post_views"
        ? "x_post"
        : "video";

/** The snapshot counter the market is settled on. */
export type Metric = "views" | "subs" | "likes" | "reposts";
export const metricOf = (t: MarketType): Metric =>
  t === "channel_subs" || t === "x_followers" ? "subs" : t === "x_post_likes" ? "likes" : t === "x_post_reposts" ? "reposts" : "views";

export const isDuel = (t: MarketType) => t === "video_duel";

/** Markets on X (Twitter) posts and accounts. */
export const isX = (t: MarketType) => t.startsWith("x_");
export const isXPost = (t: MarketType) => targetKindOf(t) === "x_post";

/** Burst-then-decay growth (videos, posts) vs. steady growth (channels, accounts). */
export const isVideoGrowth = (t: MarketType) => t === "video_views" || t === "video_duel" || isXPost(t);

/** Duel margin threshold: A must lead by at least one view. */
export const DUEL_THRESHOLD = 1;

/** Target ids: X posts are `xt_<post id>`, X accounts `xu_<numeric user id>`. */
export const X_POST_PREFIX = "xt_";
export const X_ACCOUNT_PREFIX = "xu_";
export const isXTargetId = (id: string) => id.startsWith(X_POST_PREFIX) || id.startsWith(X_ACCOUNT_PREFIX);

/** The counter is already at or past the target (a head-to-head has no fixed target). */
export const reachedTarget = (m: { type: string; current: number; threshold: number }) => !isDuel(m.type as never) && m.current >= m.threshold;
