/**
 * YouTube data source.
 *  - Real: YouTube Data API v3 (videos.list / channels.list, batched by 50).
 *  - Simulation: ids starting with "demo_" always come from a deterministic
 *    simulator (also used for everything when no API key is configured), so the
 *    manipulation demo can inject bought views on purpose.
 */
import { analyzeYouTube, CHANNEL_ID, type YtChannel, type YtParseError, type YtTarget, type YtVideo } from "@hypeline/shared";
import { db, now } from "./db";
import { env } from "./env";

const API = "https://www.googleapis.com/youtube/v3";

export class YtError extends Error {
  constructor(public code: "not_found" | "bad_url" | "quota" | "upstream", msg: string) {
    super(msg);
  }
}

// ---------------------------------------------------------------- real API

async function api<T>(endpoint: string, params: Record<string, string>): Promise<T> {
  const qs = new URLSearchParams({ ...params, key: env.youtubeKey });
  const res = await fetch(`${API}/${endpoint}?${qs}`);
  if (res.status === 403) throw new YtError("quota", "YouTube API quota exceeded or key invalid");
  if (!res.ok) throw new YtError("upstream", `YouTube API ${res.status}`);
  return (await res.json()) as T;
}

interface ApiVideo {
  id: string;
  snippet: { title: string; channelId: string; channelTitle: string; publishedAt: string; thumbnails: Record<string, { url: string }> };
  statistics: { viewCount?: string; likeCount?: string; commentCount?: string };
  status?: { privacyStatus?: string };
}
interface ApiChannel {
  id: string;
  snippet: { title: string; customUrl?: string; publishedAt: string; thumbnails: Record<string, { url: string }> };
  statistics: { subscriberCount?: string; viewCount?: string; videoCount?: string; hiddenSubscriberCount?: boolean };
  brandingSettings?: { image?: { bannerExternalUrl?: string } };
}

const bestThumb = (t: Record<string, { url: string }>) =>
  (t.maxres ?? t.standard ?? t.high ?? t.medium ?? t.default)?.url ?? "";

async function fetchChannelsReal(ids: string[]): Promise<Map<string, YtChannel>> {
  const out = new Map<string, YtChannel>();
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const data = await api<{ items?: ApiChannel[] }>("channels", {
      part: "snippet,statistics,brandingSettings",
      id: chunk.join(","),
      maxResults: "50",
    });
    for (const c of data.items ?? []) out.set(c.id, toChannel(c));
  }
  return out;
}

function toChannel(c: ApiChannel): YtChannel {
  const avatar = bestThumb(c.snippet.thumbnails) || null;
  const banner = c.brandingSettings?.image?.bannerExternalUrl;
  return {
    kind: "channel",
    id: c.id,
    title: c.snippet.title,
    handle: c.snippet.customUrl ?? null,
    avatar,
    thumbnail: banner ? `${banner}=w1280-fcrop64=1,00005a57ffffa5a8-k-c0xffffffff-no-nd-rj` : avatar ?? "",
    publishedAt: Math.floor(Date.parse(c.snippet.publishedAt) / 1000),
    subs: Number(c.statistics.subscriberCount ?? 0),
    views: Number(c.statistics.viewCount ?? 0),
    videoCount: Number(c.statistics.videoCount ?? 0),
    available: !c.statistics.hiddenSubscriberCount,
  };
}

async function fetchVideosReal(ids: string[]): Promise<Map<string, YtVideo>> {
  const out = new Map<string, YtVideo>();
  const raw: ApiVideo[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const data = await api<{ items?: ApiVideo[] }>("videos", {
      part: "snippet,statistics,status",
      id: ids.slice(i, i + 50).join(","),
      maxResults: "50",
    });
    raw.push(...(data.items ?? []));
  }
  const channels = await fetchChannelsReal([...new Set(raw.map((v) => v.snippet.channelId))]);
  for (const v of raw) {
    const ch = channels.get(v.snippet.channelId);
    out.set(v.id, {
      kind: "video",
      id: v.id,
      title: v.snippet.title,
      channelId: v.snippet.channelId,
      channelTitle: v.snippet.channelTitle,
      channelAvatar: ch?.avatar ?? null,
      thumbnail: bestThumb(v.snippet.thumbnails),
      publishedAt: Math.floor(Date.parse(v.snippet.publishedAt) / 1000),
      views: Number(v.statistics.viewCount ?? 0),
      likes: Number(v.statistics.likeCount ?? 0),
      comments: Number(v.statistics.commentCount ?? 0),
      channelSubs: ch?.subs ?? 0,
      available: (v.status?.privacyStatus ?? "public") !== "private",
    });
  }
  return out;
}

async function channelIdForHandle(handle: string): Promise<string> {
  if (env.youtubeKey) {
    const data = await api<{ items?: ApiChannel[] }>("channels", { part: "id", forHandle: `@${handle}` });
    const id = data.items?.[0]?.id;
    if (id) return id;
  }
  const id = await scrapeChannelId(`https://www.youtube.com/@${encodeURIComponent(handle)}`);
  if (!id) throw new YtError("not_found", `No channel found for @${handle}`);
  return id;
}

/** /c/Name, /user/Name and bare vanity paths. */
async function channelIdForLegacy(path: string): Promise<string> {
  const [kind, name] = path.split("/");
  if (env.youtubeKey && kind === "user" && name) {
    const data = await api<{ items?: ApiChannel[] }>("channels", { part: "id", forUsername: name });
    const id = data.items?.[0]?.id;
    if (id) return id;
  }
  const id = await scrapeChannelId(`https://www.youtube.com/${path.split("/").map(encodeURIComponent).join("/")}`);
  if (!id) throw new YtError("not_found", "Channel not found");
  return id;
}

// ---------------------------------------------------------------- public pages (no key needed)

const PAGE_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
  // skip the EU consent interstitial
  Cookie: "CONSENT=YES+cb; SOCS=CAI",
};
const lookupCache = new Map<string, { at: number; id: string | null }>();

async function fetchPage(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { headers: PAGE_HEADERS, redirect: "follow", signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

/** Channel id from a channel page (@handle, /c/, /user/). */
async function scrapeChannelId(url: string): Promise<string | null> {
  const c = lookupCache.get(url);
  if (c && now() - c.at < 3600) return c.id;
  const html = await fetchPage(url);
  const id =
    (html &&
      (/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/.exec(html)?.[1] ??
        /"externalId":"(UC[\w-]{22})"/.exec(html)?.[1] ??
        /<meta itemprop="identifier" content="(UC[\w-]{22})"/.exec(html)?.[1])) ||
    null;
  lookupCache.set(url, { at: now(), id });
  return id;
}

/**
 * Which channel uploaded a video, without an API key: oEmbed tells us whether
 * the video exists and is public; the watch page carries the channel id.
 */
async function videoChannelId(videoId: string): Promise<string | null> {
  const key = `v:${videoId}`;
  const c = lookupCache.get(key);
  if (c && now() - c.at < 3600) return c.id;
  const oembed = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`, {
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (oembed && (oembed.status === 404 || oembed.status === 401 || oembed.status === 403)) {
    lookupCache.set(key, { at: now(), id: null });
    return null;
  }
  const meta = oembed?.ok ? ((await oembed.json().catch(() => null)) as { author_url?: string } | null) : null;
  const html = await fetchPage(`https://www.youtube.com/watch?v=${videoId}`);
  let id =
    (html &&
      (/<meta itemprop="channelId" content="(UC[\w-]{22})"/.exec(html)?.[1] ??
        /"videoDetails":\{[^}]*?"channelId":"(UC[\w-]{22})"/.exec(html)?.[1] ??
        /"channelId":"(UC[\w-]{22})"/.exec(html)?.[1])) ||
    null;
  if (!id && meta?.author_url) {
    const m = /\/channel\/(UC[\w-]{22})/.exec(meta.author_url);
    id = m ? m[1] : await scrapeChannelId(meta.author_url);
  }
  if (id && !CHANNEL_ID.test(id)) id = null;
  lookupCache.set(key, { at: now(), id });
  return id;
}

const PARSE_MESSAGES: Record<YtParseError, string> = {
  empty: "Paste a YouTube link",
  not_youtube: "That is not a YouTube link",
  playlist: "Playlists are not supported. Paste a single video or a channel link",
  clip: "Clips are not supported. Open the clip and paste the full video link",
  post: "Community posts are not supported. Paste a video or channel link",
  unrecognized: "Could not read that YouTube link",
};

// ---------------------------------------------------------------- simulator

db.exec(`CREATE TABLE IF NOT EXISTS sim_injections (
  target_id TEXT NOT NULL, ts INTEGER NOT NULL, views INTEGER NOT NULL, subs INTEGER NOT NULL
)`);

interface SimProfile {
  id: string;
  kind: "video" | "channel";
  title: string;
  channel: string;
  channelId: string;
  hue: number;
  /** value at sim epoch */
  base: number;
  /** growth per day at sim epoch */
  perDay: number;
  likeRate: number;
  commentRate: number;
  subs: number;
  subsPerDay: number;
  ageDays: number;
}

const SIM_EPOCH = Date.UTC(2026, 11, 1) / 1000; // Dec 1 2026

export const SIM_PROFILES: SimProfile[] = [
  { id: "demo_v_orbit01", kind: "video", title: "I built a rocket from scrap in 30 days", channel: "Orbit Garage", channelId: "demo_c_orbit", hue: 14, base: 412_000, perDay: 95_000, likeRate: 0.046, commentRate: 0.0042, subs: 182_000, subsPerDay: 2100, ageDays: 3 },
  { id: "demo_v_lofi02", kind: "video", title: "Rainy Tokyo lofi · 3 hours to study and relax", channel: "Kumo Beats", channelId: "demo_c_kumo", hue: 210, base: 1_180_000, perDay: 64_000, likeRate: 0.031, commentRate: 0.0012, subs: 640_000, subsPerDay: 1800, ageDays: 12 },
  { id: "demo_v_chef03", kind: "video", title: "Michelin chef vs. $5 street food (blind test)", channel: "Salt & Flame", channelId: "demo_c_salt", hue: 32, base: 238_000, perDay: 71_000, likeRate: 0.052, commentRate: 0.0061, subs: 95_400, subsPerDay: 1300, ageDays: 2 },
  { id: "demo_v_speed04", kind: "video", title: "Speedrunning every Zeldalike in one night", channel: "Pixel Relay", channelId: "demo_c_pixel", hue: 280, base: 86_000, perDay: 22_000, likeRate: 0.067, commentRate: 0.0094, subs: 31_200, subsPerDay: 380, ageDays: 1.5 },
  { id: "demo_v_van05", kind: "video", title: "Living in a $900 van across Patagonia", channel: "Far South", channelId: "demo_c_far", hue: 160, base: 655_000, perDay: 48_000, likeRate: 0.041, commentRate: 0.0035, subs: 228_000, subsPerDay: 900, ageDays: 9 },
  { id: "demo_v_ai06", kind: "video", title: "I let an AI run my small business for a week", channel: "Ops Lab", channelId: "demo_c_ops", hue: 190, base: 128_000, perDay: 54_000, likeRate: 0.044, commentRate: 0.0073, subs: 48_900, subsPerDay: 650, ageDays: 1 },
  { id: "demo_c_kumo", kind: "channel", title: "Kumo Beats", channel: "Kumo Beats", channelId: "demo_c_kumo", hue: 210, base: 640_000, perDay: 1800, likeRate: 0, commentRate: 0, subs: 640_000, subsPerDay: 1800, ageDays: 900 },
  { id: "demo_c_pixel", kind: "channel", title: "Pixel Relay", channel: "Pixel Relay", channelId: "demo_c_pixel", hue: 280, base: 31_200, perDay: 380, likeRate: 0, commentRate: 0, subs: 31_200, subsPerDay: 380, ageDays: 210 },
  { id: "demo_c_salt", kind: "channel", title: "Salt & Flame", channel: "Salt & Flame", channelId: "demo_c_salt", hue: 32, base: 95_400, perDay: 1300, likeRate: 0, commentRate: 0, subs: 95_400, subsPerDay: 1300, ageDays: 330 },
  { id: "demo_v_hype07", kind: "video", title: "This $1 gadget changed my life (not clickbait)", channel: "Gadget Hype", channelId: "demo_c_hype", hue: 340, base: 54_000, perDay: 15_000, likeRate: 0.038, commentRate: 0.0031, subs: 12_600, subsPerDay: 140, ageDays: 2 },
];

const simById = new Map(SIM_PROFILES.map((p) => [p.id, p]));

/** Deterministic small noise in [-1, 1]. */
function noise(seed: string, t: number) {
  let h = 2166136261;
  const s = `${seed}:${Math.floor(t / 300)}`;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 2000) / 1000 - 1;
}

function simInjected(targetId: string, t: number) {
  const row = db
    .prepare("SELECT COALESCE(SUM(views),0) v, COALESCE(SUM(subs),0) s FROM sim_injections WHERE target_id = ? AND ts <= ?")
    .get(targetId, t) as { v: number; s: number };
  return row;
}

function simValue(p: SimProfile, t: number) {
  const days = Math.max((t - SIM_EPOCH) / 86_400, -p.ageDays + 0.01);
  const age = p.ageDays + days;
  // views follow a decaying velocity, subs grow ~linearly
  const k = 0.6;
  const gain = p.perDay * p.ageDays ** k * ((age ** (1 - k) - p.ageDays ** (1 - k)) / (1 - k));
  // noise is ±15% of half an hour of growth: realistic jitter that never looks like a spike
  const velNow = p.perDay * (p.ageDays / age) ** k;
  const views = Math.round(p.base + gain + 0.15 * (velNow / 48) * noise(p.id, t));
  const subs = Math.round(p.subs + p.subsPerDay * days + 0.15 * (p.subsPerDay / 48) * noise(`${p.id}s`, t));
  return { views: Math.max(views, 0), subs: Math.max(subs, 0) };
}

function simSnapshot(p: SimProfile, t: number) {
  const inj = simInjected(p.id, t);
  const { views, subs } = simValue(p, t);
  const organicViews = views;
  // injected (bought) views come with almost no likes or comments
  return {
    views: organicViews + inj.v,
    likes: Math.round(organicViews * p.likeRate + inj.v * 0.001),
    comments: Math.round(organicViews * p.commentRate),
    subs: subs + inj.s,
  };
}

export function simThumb(p: SimProfile) {
  return `/api/sim/thumb/${p.id}.svg?v=3`;
}
export function simAvatar(channelId: string) {
  return `/api/sim/avatar/${channelId}.svg`;
}

function simTarget(id: string, t = now()): YtTarget {
  const p = simById.get(id);
  if (!p) throw new YtError("not_found", "Simulation target not found");
  const s = simSnapshot(p, t);
  const channelProfile = simById.get(p.channelId);
  const channelSubs = channelProfile ? simSnapshot(channelProfile, t).subs : s.subs;
  if (p.kind === "video")
    return {
      kind: "video",
      id: p.id,
      title: p.title,
      channelId: p.channelId,
      channelTitle: p.channel,
      channelAvatar: simAvatar(p.channelId),
      thumbnail: simThumb(p),
      publishedAt: Math.round(SIM_EPOCH - p.ageDays * 86_400),
      views: s.views,
      likes: s.likes,
      comments: s.comments,
      channelSubs,
      available: true,
    };
  return {
    kind: "channel",
    id: p.id,
    title: p.title,
    handle: `@${p.title.replace(/[^A-Za-z]/g, "").toLowerCase()}`,
    avatar: simAvatar(p.channelId),
    thumbnail: simThumb(p),
    publishedAt: Math.round(SIM_EPOCH - p.ageDays * 86_400),
    subs: s.subs,
    views: s.views,
    videoCount: 120,
    available: true,
  };
}

/** Manipulation demo: add bought views/subs to a simulated target from now on. */
export function simInject(targetId: string, views: number, subs: number) {
  if (!simById.has(targetId)) throw new YtError("not_found", "Only simulation targets can be manipulated");
  db.prepare("INSERT INTO sim_injections (target_id, ts, views, subs) VALUES (?, ?, ?, ?)").run(targetId, now(), views, subs);
}

/** Manipulation demo: YouTube purges the bought views (audit drop). */
export function simPurge(targetId: string) {
  const inj = simInjected(targetId, now());
  db.prepare("INSERT INTO sim_injections (target_id, ts, views, subs) VALUES (?, ?, ?, ?)").run(targetId, now(), -inj.v, -inj.s);
}

export function simProfile(id: string) {
  return simById.get(id);
}

export const isSim = (id: string) => id.startsWith("demo_");

// ---------------------------------------------------------------- public API

const cache = new Map<string, { at: number; value: YtTarget }>();

/** Resolve a URL / id / handle into a target (video or channel). */
export async function resolveTarget(input: string, want?: "video" | "channel", hint?: { channelId?: string }): Promise<YtTarget> {
  const trimmed = input.trim();
  if (isSim(trimmed)) {
    const t = simTarget(trimmed);
    return want === "channel" && t.kind === "video" ? simTarget(t.channelId) : t;
  }
  const r = analyzeYouTube(trimmed);
  if (!r.ok) throw new YtError("bad_url", PARSE_MESSAGES[r.error]);
  const parsed = r.value;
  if (!env.youtubeKey) {
    // key-less mode: public channel RSS feeds (videos only; no subscriber counts)
    if (parsed.kind !== "video" || want === "channel")
      throw new YtError("bad_url", "Subscriber markets need a YOUTUBE_API_KEY on the server. Paste a video link instead");
    if (hint?.channelId) rememberChannel(parsed.id, hint.channelId);
    if (!channelOf(parsed.id)) {
      const ch = await videoChannelId(parsed.id);
      if (!ch) throw new YtError("not_found", "Video not found, private or age-restricted");
      rememberChannel(parsed.id, ch);
    }
    const v = (await fetchTargets([parsed.id], "video")).get(parsed.id);
    if (!v) throw new YtError("not_found", "Without an API key only a channel's 15 most recent uploads can be tracked. This video is older");
    return v;
  }
  if (parsed.kind === "video") {
    const v = (await fetchTargets([parsed.id], "video")).get(parsed.id);
    if (!v) throw new YtError("not_found", "Video not found or private");
    if (want === "channel") {
      const c = (await fetchTargets([(v as YtVideo).channelId], "channel")).get((v as YtVideo).channelId);
      if (!c) throw new YtError("not_found", "Channel not found");
      return c;
    }
    return v;
  }
  const id = parsed.kind === "channel" ? parsed.id : parsed.kind === "handle" ? await channelIdForHandle(parsed.handle) : await channelIdForLegacy(parsed.path);
  const c = (await fetchTargets([id], "channel")).get(id);
  if (!c) throw new YtError("not_found", "Channel not found");
  return c;
}

/** Batched fetch with a 60 s cache. Missing ids are simply absent from the map. */
export async function fetchTargets(ids: string[], kind: "video" | "channel"): Promise<Map<string, YtTarget>> {
  const out = new Map<string, YtTarget>();
  const t = now();
  const missing: string[] = [];
  for (const id of ids) {
    if (isSim(id)) {
      out.set(id, simTarget(id, t));
      continue;
    }
    const c = cache.get(id);
    if (c && t - c.at < 60) out.set(id, c.value);
    else missing.push(id);
  }
  if (missing.length && (env.youtubeKey || kind === "video")) {
    const got = env.youtubeKey ? (kind === "video" ? await fetchVideosReal(missing) : await fetchChannelsReal(missing)) : await fetchVideosRss(missing);
    for (const [id, v] of got) {
      cache.set(id, { at: t, value: v });
      out.set(id, v);
    }
  }
  return out;
}


// ---------------------------------------------------------------- key-less: channel RSS feeds

db.exec("CREATE TABLE IF NOT EXISTS yt_video_channel (video_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL)");

export function rememberChannel(videoId: string, channelId: string) {
  db.prepare("INSERT OR REPLACE INTO yt_video_channel (video_id, channel_id) VALUES (?, ?)").run(videoId, channelId);
}
function channelOf(videoId: string): string | null {
  const r = db.prepare("SELECT channel_id FROM yt_video_channel WHERE video_id = ?").get(videoId) as { channel_id: string } | undefined;
  if (r) return r.channel_id;
  const m = db.prepare("SELECT channel_id FROM markets WHERE target_id = ? LIMIT 1").get(videoId) as { channel_id: string } | undefined;
  return m?.channel_id ?? null;
}

const feedCache = new Map<string, { at: number; videos: Map<string, YtVideo> }>();
const unxml = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/** Latest ~15 uploads of a channel with views + ratings, from YouTube's public RSS feed. */
async function channelFeed(channelId: string): Promise<Map<string, YtVideo>> {
  const c = feedCache.get(channelId);
  if (c && now() - c.at < 120) return c.videos;
  const res = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`);
  if (!res.ok) throw new YtError("upstream", `YouTube feed ${res.status}`);
  const xml = await res.text();
  const channelTitle = unxml(/<author>\s*<name>([^<]*)<\/name>/.exec(xml)?.[1] ?? "");
  const videos = new Map<string, YtVideo>();
  for (const entry of xml.split("<entry>").slice(1)) {
    const id = /<yt:videoId>([^<]+)<\/yt:videoId>/.exec(entry)?.[1];
    if (!id) continue;
    videos.set(id, {
      kind: "video",
      id,
      title: unxml(/<title>([^<]*)<\/title>/.exec(entry)?.[1] ?? ""),
      channelId,
      channelTitle,
      channelAvatar: null,
      thumbnail: `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`,
      publishedAt: Math.floor(Date.parse(/<published>([^<]+)<\/published>/.exec(entry)?.[1] ?? "") / 1000) || now(),
      views: Number(/<media:statistics views="(\d+)"/.exec(entry)?.[1] ?? 0),
      likes: Number(/<media:starRating count="(\d+)"/.exec(entry)?.[1] ?? 0),
      comments: 0,
      channelSubs: 0,
      available: true,
    });
  }
  feedCache.set(channelId, { at: now(), videos });
  return videos;
}

async function fetchVideosRss(ids: string[]): Promise<Map<string, YtVideo>> {
  const out = new Map<string, YtVideo>();
  const byChannel = new Map<string, string[]>();
  for (const id of ids) {
    const ch = channelOf(id);
    if (ch) byChannel.set(ch, [...(byChannel.get(ch) ?? []), id]);
  }
  for (const [ch, vids] of byChannel) {
    try {
      const feed = await channelFeed(ch);
      for (const v of vids) {
        const hit = feed.get(v);
        if (hit) out.set(v, hit);
      }
    } catch (e) {
      console.warn("[youtube] feed failed", ch, (e as Error).message);
    }
  }
  return out;
}

/** In key-less mode a video missing from its feed is "unknown", not "deleted". */
export const authoritativeMissing = () => !!env.youtubeKey;

/** Simulation history so new simulated markets have a chart from day one. */
export function simBackfill(id: string, from: number, to: number, step: number) {
  const p = simById.get(id);
  if (!p) return [];
  const rows = [];
  for (let t = from; t <= to; t += step) rows.push({ ts: t, ...simSnapshot(p, t) });
  return rows;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Generated 16:9 cover for simulation targets (the card adds the "Simulation" label). */
export function simThumbSvg(id: string): string | null {
  const p = simById.get(id);
  if (!p) return null;
  const h = p.hue;
  const words = p.title.split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if ((cur + " " + w).trim().length > 20) {
      lines.push(cur.trim());
      cur = w;
    } else cur += " " + w;
  }
  if (cur.trim()) lines.push(cur.trim());
  const shown = lines.slice(0, 3);
  const y0 = 360 - ((shown.length - 1) * 74) / 2;
  const text = shown
    .map((l, i) => `<text x="640" y="${y0 + i * 74}" text-anchor="middle" font-size="64" font-weight="800" letter-spacing="-1" fill="#fff" font-family="Inter,system-ui,sans-serif" filter="url(#s)">${esc(l)}</text>`)
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">
<defs>
<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h},90%,60%)"/><stop offset="1" stop-color="hsl(${(h + 70) % 360},85%,28%)"/></linearGradient>
<radialGradient id="r" cx="0.2" cy="0.15" r="0.8"><stop offset="0" stop-color="#fff" stop-opacity=".45"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
<filter id="s" x="-10%" y="-30%" width="120%" height="160%"><feDropShadow dx="0" dy="6" stdDeviation="10" flood-opacity=".35"/></filter>
</defs>
<rect width="1280" height="720" fill="url(#g)"/>
<circle cx="1080" cy="140" r="260" fill="#fff" opacity=".08"/>
<circle cx="180" cy="640" r="320" fill="#000" opacity=".12"/>
<rect width="1280" height="720" fill="url(#r)"/>
${text}
</svg>`;
}

export function simAvatarSvg(channelId: string): string | null {
  const p = SIM_PROFILES.find((x) => x.channelId === channelId);
  if (!p) return null;
  const initials = p.channel.split(/\s|&/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" rx="48" fill="hsl(${p.hue},70%,45%)"/><text x="48" y="60" text-anchor="middle" font-size="36" font-weight="800" fill="#fff" font-family="Inter,system-ui,sans-serif">${esc(initials)}</text></svg>`;
}

/**
 * Proof of channel ownership: the code must appear in the channel description
 * (API key mode) or in the description of one of the channel's recent uploads
 * (public feed). Only the channel owner can edit those. Always fetched fresh.
 */
export async function findOwnershipCode(channelId: string, code: string): Promise<string | null> {
  if (env.youtubeKey) {
    try {
      const data = await api<{ items?: { snippet?: { description?: string } }[] }>("channels", { part: "snippet", id: channelId });
      if (data.items?.[0]?.snippet?.description?.includes(code)) return "channel_description";
    } catch {
      /* fall back to the feed */
    }
  }
  const res = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}&_=${Date.now()}`, {
    headers: { "cache-control": "no-cache" },
  });
  if (!res.ok) return null;
  const xml = await res.text();
  return xml.includes(code) ? "video_description" : null;
}
