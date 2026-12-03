/**
 * Real, recently uploaded YouTube videos / rising channels picked for launch
 * (collected Dec 3 2026 from YouTube search, "this week" filter).
 *   npx tsx src/seed.ts --real
 * Without YOUTUBE_API_KEY, video markets run on each channel's public RSS feed
 * (views + ratings, recent uploads only) and channel/subscriber markets are skipped.
 * horizon = days until the deadline, mult = target as a multiple of the current count.
 */
export interface RealTarget {
  url: string;
  channelId: string;
  type: "video_views" | "channel_subs";
  horizonDays: number;
  mult: number;
  note: string;
}

export const REAL_TARGETS: RealTarget[] = [
  { url: "https://www.youtube.com/watch?v=qlgNO13qHho", channelId: "UCiQMYozSSTkJ2twtZM1bG9w", type: "video_views", horizonDays: 7, mult: 2.5, note: "zollotech · iPhone Duo review" },
  { url: "https://www.youtube.com/watch?v=Q2yOBzD7QqY", channelId: "UCIVSqoHCUN1XdEpiVItxfoQ", type: "video_views", horizonDays: 7, mult: 3, note: "aCookieGod · 10,000 days Minecraft hardcore" },
  { url: "https://www.youtube.com/watch?v=rOfjNqGI_38", channelId: "UCB2ymZNDRo4sm-SXVPykMbA", type: "video_views", horizonDays: 5, mult: 2, note: "Pepper · Minecraft Earth Serpent" },
  { url: "https://www.youtube.com/watch?v=aRl4sJ-v5-0", channelId: "UCJX9p4c81NoZ4_TFME-yY6g", type: "video_views", horizonDays: 7, mult: 2.5, note: "The Chui Show · Kolkata street food" },
  { url: "https://www.youtube.com/watch?v=qzRxKg8a5Go", channelId: "UC_w7dCrE9wMdGPOo-29p0IQ", type: "video_views", horizonDays: 10, mult: 2, note: "I Can Do That · stealth camp boat" },
  { url: "https://www.youtube.com/watch?v=x9QNMgvrNfY", channelId: "UC-6l1LiHsSI67Q9xEXxjghg", type: "video_views", horizonDays: 7, mult: 3, note: "azrilich · human blender" },
  { url: "https://www.youtube.com/watch?v=Y3udsupi_Yk", channelId: "UC_nrEDtq-0OQEVupubH_QuQ", type: "video_views", horizonDays: 7, mult: 2.5, note: "Lesnoy · hidden forest house" },
  { url: "https://www.youtube.com/watch?v=StdjLobB6E8", channelId: "UCxOiod5rFE6Gq27ENJwA1gw", type: "video_views", horizonDays: 10, mult: 3, note: "zoe ng · solo China trip vlog" },
  { url: "https://www.youtube.com/watch?v=SQKBxabSZEs", channelId: "UCt_wvuJMNMxkTdR6A8DcgUA", type: "video_views", horizonDays: 14, mult: 4, note: "Colloblue · Dance Okwonkwo music video" },
  { url: "https://www.youtube.com/watch?v=-Ox17Va_Iao", channelId: "UCKC11MOR51CLg4JpYj8jb4g", type: "video_views", horizonDays: 7, mult: 3, note: "Metro Boomin · Trance (official video)" },
  // subscriber markets: need YOUTUBE_API_KEY
  { url: "https://www.youtube.com/channel/UCB2ymZNDRo4sm-SXVPykMbA", channelId: "UCB2ymZNDRo4sm-SXVPykMbA", type: "channel_subs", horizonDays: 30, mult: 1.1, note: "Pepper · Minecraft" },
  { url: "https://www.youtube.com/channel/UCIVSqoHCUN1XdEpiVItxfoQ", channelId: "UCIVSqoHCUN1XdEpiVItxfoQ", type: "channel_subs", horizonDays: 30, mult: 1.15, note: "aCookieGod · Minecraft" },
  { url: "https://www.youtube.com/channel/UCxOiod5rFE6Gq27ENJwA1gw", channelId: "UCxOiod5rFE6Gq27ENJwA1gw", type: "channel_subs", horizonDays: 45, mult: 1.3, note: "zoe ng · travel vlogs" },
  { url: "https://www.youtube.com/channel/UC_w7dCrE9wMdGPOo-29p0IQ", channelId: "UC_w7dCrE9wMdGPOo-29p0IQ", type: "channel_subs", horizonDays: 30, mult: 1.1, note: "I Can Do That · builds" },
];
