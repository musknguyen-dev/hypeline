import type { MarketType } from "./types";

/**
 * The four kinds of market and what each one measures.
 *
 * - video_views:   one video's views ≥ threshold at the deadline
 * - channel_subs:  a channel's public subscriber count ≥ threshold (3 s.f.)
 * - channel_views: a channel's total (lifetime) views ≥ threshold. Exact,
 *                  never rounded, and huge, so buying enough fakes to move it
 *                  costs far more than any market could pay.
 * - video_duel:    head-to-head. YES if video A has MORE views than video B at
 *                  the deadline. Stored as the margin A − B against threshold 1.
 */
export const MARKET_TYPES = ["video_views", "channel_subs", "channel_views", "video_duel"] as const satisfies readonly MarketType[];

/** Does this market read a video or a channel? */
export const targetKindOf = (t: MarketType): "video" | "channel" => (t === "channel_subs" || t === "channel_views" ? "channel" : "video");

/** The snapshot counter the market is settled on. */
export const metricOf = (t: MarketType): "views" | "subs" => (t === "channel_subs" ? "subs" : "views");

export const isDuel = (t: MarketType) => t === "video_duel";

/** Video-like growth (decaying burst) vs. channel-like growth (steady). */
export const isVideoGrowth = (t: MarketType) => t === "video_views" || t === "video_duel";

/** Duel margin threshold: A must lead by at least one view. */
export const DUEL_THRESHOLD = 1;
