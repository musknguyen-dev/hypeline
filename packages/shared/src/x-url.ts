/**
 * Parse anything a user may paste for an X (Twitter) post or account:
 *   https://x.com/user/status/123…           https://twitter.com/user/status/123…
 *   https://mobile.x.com/…, fxtwitter.com, fixupx.com, vxtwitter.com, nitter mirrors
 *   https://x.com/i/web/status/123…          x.com/user/status/123/photo/1
 *   https://x.com/user                       @user · user
 */
export type XParsed = { kind: "post"; id: string; handle: string | null } | { kind: "account"; handle: string };
export type XParseError = "empty" | "not_x" | "unrecognized";
export type XParseResult = { ok: true; value: XParsed } | { ok: false; error: XParseError };

const HOSTS = /^(?:www\.|mobile\.|m\.)?(?:x\.com|twitter\.com|fxtwitter\.com|fixupx\.com|fixvx\.com|vxtwitter\.com|twittpr\.com|nitter\.[\w.]+|xcancel\.com)$/i;
const HANDLE = /^[A-Za-z0-9_]{1,15}$/;
/** Paths on x.com that are not accounts. */
const RESERVED = new Set([
  "home", "explore", "search", "notifications", "messages", "settings", "i", "compose", "login", "signup", "tos", "privacy",
  "hashtag", "intent", "share", "jobs", "premium", "lists", "communities", "bookmarks",
]);

export const isXHandle = (s: string) => HANDLE.test(s) && !RESERVED.has(s.toLowerCase());

export function analyzeX(raw: string): XParseResult {
  const input = raw.trim();
  if (!input) return { ok: false, error: "empty" };
  // bare handle
  const bare = input.replace(/^@/, "");
  if (/^@?[A-Za-z0-9_]{1,15}$/.test(input) && isXHandle(bare) && !/^\d{10,}$/.test(bare)) return { ok: true, value: { kind: "account", handle: bare } };
  // bare post id
  if (/^\d{10,20}$/.test(input)) return { ok: true, value: { kind: "post", id: input, handle: null } };
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    return { ok: false, error: "unrecognized" };
  }
  if (!HOSTS.test(url.hostname)) return { ok: false, error: "not_x" };
  const parts = url.pathname.split("/").filter(Boolean);
  const s = parts.findIndex((p) => p === "status" || p === "statuses");
  if (s >= 0) {
    const id = /^\d{5,20}/.exec(parts[s + 1] ?? "")?.[0];
    if (!id) return { ok: false, error: "unrecognized" };
    const owner = parts[s - 1];
    return { ok: true, value: { kind: "post", id, handle: owner && owner !== "web" && owner !== "i" && isXHandle(owner) ? owner : null } };
  }
  if (parts.length >= 1 && isXHandle(parts[0])) return { ok: true, value: { kind: "account", handle: parts[0] } };
  return { ok: false, error: "unrecognized" };
}

export const xPostUrl = (handle: string, postId: string) => `https://x.com/${handle}/status/${postId}`;
export const xAccountUrl = (handle: string) => `https://x.com/${handle}`;
