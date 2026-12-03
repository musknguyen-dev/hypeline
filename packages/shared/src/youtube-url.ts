/**
 * YouTube link parsing, shared by the Create form (instant feedback) and the
 * server (authoritative). Video ids come from the `get-video-id` library, which
 * knows every URL shape YouTube has shipped (watch, youtu.be, shorts, live,
 * embed, nocookie, m./music., /v/, /e/, attribution links, iframe snippets…).
 * Channel links (@handle, /channel/UC…, legacy /c/ and /user/) are handled
 * here because no maintained library covers handles.
 */
import getVideoId from "get-video-id";

export type ParsedYt =
  | { kind: "video"; id: string; format: "watch" | "short" | "live" | "embed" }
  | { kind: "channel"; id: string }
  | { kind: "handle"; handle: string }
  | { kind: "legacy"; path: string } // /c/Name or /user/Name, resolved by the server
  | null;

export type YtParseError = "empty" | "not_youtube" | "playlist" | "clip" | "post" | "unrecognized";
export type YtParseResult = { ok: true; value: Exclude<ParsedYt, null> } | { ok: false; error: YtParseError };

export const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
export const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
/** YouTube handles: 3–30 chars, letters (any script), digits, "_", "-", "." */
const HANDLE = /^[\p{L}\p{N}_.-]{3,30}$/u;

const YT_HOSTS = /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be|youtube\.googleapis\.com)$/i;

/** Pull the first URL-ish token out of pasted text ("check this https://youtu.be/…"). */
function extractCandidate(raw: string): string {
  const src = /\bsrc=["']([^"']+)["']/i.exec(raw);
  if (src) return src[1];
  const url = /(?<![\w.-])(?:https?:\/\/)?(?:[\w-]+\.)*(?:youtube\.com|youtu\.be|youtube-nocookie\.com)\/[^\s"'<>]*/i.exec(raw);
  if (url) return url[0];
  return raw;
}

function toUrl(s: string): URL | null {
  try {
    return new URL(/^https?:\/\//i.test(s) ? s : `https://${s.replace(/^\/\//, "")}`);
  } catch {
    return null;
  }
}

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

function videoFormat(url: URL | null): "watch" | "short" | "live" | "embed" {
  const p = url?.pathname.toLowerCase() ?? "";
  if (p.startsWith("/shorts/")) return "short";
  if (p.startsWith("/live/")) return "live";
  if (/^\/(embed|v|e)\//.test(p)) return "embed";
  return "watch";
}

/** Parse with a reason on failure, for helpful form errors. */
export function analyzeYouTube(input: string): YtParseResult {
  const raw = (input ?? "").trim();
  if (!raw) return { ok: false, error: "empty" };

  // bare ids and handles
  if (VIDEO_ID.test(raw) && !/^@/.test(raw)) return { ok: true, value: { kind: "video", id: raw, format: "watch" } };
  if (CHANNEL_ID.test(raw)) return { ok: true, value: { kind: "channel", id: raw } };
  if (raw.startsWith("@")) {
    const h = raw.slice(1);
    return HANDLE.test(h) ? { ok: true, value: { kind: "handle", handle: h } } : { ok: false, error: "unrecognized" };
  }

  const candidate = extractCandidate(raw);
  const url = toUrl(candidate);
  if (!url || !YT_HOSTS.test(url.hostname)) return { ok: false, error: "not_youtube" };

  // videos: delegate to get-video-id, then validate the id shape
  const vid = getVideoId(candidate);
  if (vid.service === "youtube" && vid.id && VIDEO_ID.test(vid.id)) return { ok: true, value: { kind: "video", id: vid.id, format: videoFormat(url) } };

  const parts = url.pathname.split("/").filter(Boolean).map(safeDecode);
  const first = (parts[0] ?? "").toLowerCase();

  if (first.startsWith("@")) {
    const h = parts[0].slice(1);
    return HANDLE.test(h) ? { ok: true, value: { kind: "handle", handle: h } } : { ok: false, error: "unrecognized" };
  }
  if (first === "channel" && parts[1] && CHANNEL_ID.test(parts[1])) return { ok: true, value: { kind: "channel", id: parts[1] } };
  if ((first === "c" || first === "user") && parts[1]) return { ok: true, value: { kind: "legacy", path: `${first}/${parts[1]}` } };
  if (first === "clip") return { ok: false, error: "clip" };
  if (first === "post" || first === "community") return { ok: false, error: "post" };
  if (first === "playlist" || url.searchParams.has("list")) return { ok: false, error: "playlist" };
  // youtube.com/SomeName (very old vanity URLs) – let the server try it as a legacy path
  if (parts.length === 1 && /^[A-Za-z0-9_-]{3,}$/.test(parts[0]) && !RESERVED.has(first))
    return { ok: true, value: { kind: "legacy", path: parts[0] } };
  return { ok: false, error: "unrecognized" };
}

const RESERVED = new Set(["watch", "results", "feed", "shorts", "live", "embed", "account", "premium", "gaming", "music", "kids", "about", "t", "hashtag", "redirect"]);

/** Parsed target or null (kept for existing callers). */
export function parseYouTube(input: string): ParsedYt {
  const r = analyzeYouTube(input);
  return r.ok ? r.value : null;
}

/** Canonical link for a parsed target. */
export function canonicalYouTubeUrl(p: Exclude<ParsedYt, null>): string {
  switch (p.kind) {
    case "video":
      return p.format === "short" ? `https://www.youtube.com/shorts/${p.id}` : `https://www.youtube.com/watch?v=${p.id}`;
    case "channel":
      return `https://www.youtube.com/channel/${p.id}`;
    case "handle":
      return `https://www.youtube.com/@${p.handle}`;
    case "legacy":
      return `https://www.youtube.com/${p.path}`;
  }
}
