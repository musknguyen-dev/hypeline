/**
 * X (Twitter) data source. No API key.
 *
 *  - Primary: FxTwitter's public API (api.fxtwitter.com, open source:
 *    github.com/FxEmbed/FxEmbed). One call gives a post's likes, reposts,
 *    replies, quotes, bookmarks, views, media and the author's followers.
 *  - Cross-check: X's own embed / syndication service
 *    (cdn.syndication.twimg.com/tweet-result, the source react-tweet uses).
 *    It returns the like and reply counts straight from X, so every snapshot
 *    carries a second, independent like count (`altLikes`) and a tampered or
 *    stale primary source shows up as a disagreement.
 *
 * Deletion is only believed when BOTH sources say the post is gone; a single
 * failing source makes the round "unknown" and the keeper simply retries.
 */
import { analyzeX, X_ACCOUNT_PREFIX, X_POST_PREFIX, type XAccount, type XMedia, type XParseError, type XPost } from "@hypeline/shared";
import { db, now } from "./db";
import { YtError } from "./youtube";

const FX = "https://api.fxtwitter.com";
const SYN = "https://cdn.syndication.twimg.com/tweet-result";
// no Accept header: FxTwitter answers 404 on accounts when one is sent
const HEADERS = { "User-Agent": "HypelineOracle/1.0" };
const TIMEOUT = 9_000;
const CACHE_SECS = 30;

db.exec("CREATE TABLE IF NOT EXISTS x_accounts (user_id TEXT PRIMARY KEY, handle TEXT NOT NULL, updated_ts INTEGER NOT NULL)");

const PARSE_MESSAGES: Record<XParseError, string> = {
  empty: "Paste an X post or account link",
  not_x: "That is not an X (Twitter) link",
  unrecognized: "Could not read that X link",
};

type Fetched<T> = { ok: true; value: T } | { ok: false; missing: boolean };

async function getJson(url: string): Promise<{ status: number; body: any } | null> {
  try {
    const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT) });
    const text = await res.text();
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: res.status, body };
  } catch {
    return null;
  }
}

/** Token X's embed widget sends with tweet-result (derived from the id, same formula as react-tweet). */
export function syndicationToken(id: string) {
  return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, "");
}

const verifiedOf = (v: any): XPost["verified"] => {
  if (!v?.verified) return null;
  return v.type === "government" ? "government" : v.type === "business" ? "business" : "blue";
};

function mediaOf(m: any): XMedia[] {
  const all = (m?.all ?? []) as any[];
  return all
    .map((x): XMedia | null => {
      const type = x.type === "photo" ? "photo" : x.type === "gif" ? "gif" : x.type === "video" ? "video" : null;
      const url = type === "photo" ? x.url : x.thumbnail_url ?? x.url;
      if (!type || typeof url !== "string") return null;
      return { type, url: url.replace(/\?name=orig$/, "?name=large"), width: Number(x.width) || 0, height: Number(x.height) || 0 };
    })
    .filter((x): x is XMedia => !!x)
    .slice(0, 4);
}

/** Larger avatar than the 48px "_normal" one the APIs hand out. */
const bigAvatar = (u: string | null | undefined) => (u ? u.replace(/_(normal|bigger|mini|200x200)\.(jpe?g|png|webp)$/i, "_400x400.$2") : null);

async function fxPost(id: string): Promise<Fetched<any>> {
  // FxTwitter's public instance answers a spurious 404 now and then: retry, and
  // report "missing" only when every attempt said so
  let missing = true;
  for (let i = 0; i < 3; i++) {
    if (i) await sleep(350 * i);
    const r = await getJson(`${FX}/status/${id}`);
    if (r?.status === 200 && r.body?.tweet) return { ok: true, value: r.body.tweet };
    missing &&= !!r && (r.status === 404 || r.body?.code === 404);
  }
  return { ok: false, missing };
}

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

async function synPost(id: string): Promise<Fetched<{ likes: number; replies: number }>> {
  const r = await getJson(`${SYN}?id=${id}&lang=en&token=${syndicationToken(id)}`);
  if (!r) return { ok: false, missing: false };
  if (r.status === 404 || r.body?.__typename === "TweetTombstone") return { ok: false, missing: true };
  if (r.status === 200 && typeof r.body?.favorite_count === "number")
    return { ok: true, value: { likes: r.body.favorite_count, replies: Number(r.body.conversation_count ?? 0) } };
  return { ok: false, missing: false };
}

function toPost(t: any, alt: { likes: number } | null): XPost {
  const a = t.author ?? {};
  const authorId = String(a.id ?? "");
  if (authorId && a.screen_name) rememberHandle(authorId, a.screen_name);
  return {
    kind: "x_post",
    id: `${X_POST_PREFIX}${t.id}`,
    postId: String(t.id),
    // `text` has the links expanded; the trailing t.co link of attached media is dropped
    text: String(t.text ?? t.raw_text?.text ?? "")
      .replace(/\s*https:\/\/t\.co\/\w+$/, "")
      .trim(),
    authorId: `${X_ACCOUNT_PREFIX}${authorId}`,
    authorName: String(a.name ?? a.screen_name ?? ""),
    handle: String(a.screen_name ?? ""),
    authorAvatar: bigAvatar(a.avatar_url),
    verified: verifiedOf(a.verification),
    media: mediaOf(t.media),
    quote: t.quote ? { handle: String(t.quote.author?.screen_name ?? ""), name: String(t.quote.author?.name ?? ""), text: String(t.quote.text ?? "").slice(0, 280) } : null,
    publishedAt: Number(t.created_timestamp) || now(),
    likes: Number(t.likes ?? 0),
    reposts: Number(t.reposts ?? t.retweets ?? 0),
    replies: Number(t.replies ?? 0),
    quotes: Number(t.quotes ?? 0),
    bookmarks: Number(t.bookmarks ?? 0),
    views: typeof t.views === "number" ? t.views : null,
    authorFollowers: Number(a.followers ?? 0),
    altLikes: alt?.likes ?? null,
    available: !a.protected,
  };
}

function toAccount(u: any): XAccount {
  rememberHandle(String(u.id), u.screen_name);
  return {
    kind: "x_account",
    id: `${X_ACCOUNT_PREFIX}${u.id}`,
    userId: String(u.id),
    name: String(u.name ?? u.screen_name),
    handle: String(u.screen_name),
    avatar: bigAvatar(u.avatar_url),
    banner: u.banner_url ? `${u.banner_url}/1500x500` : null,
    bio: String(u.description ?? "").slice(0, 300),
    verified: verifiedOf(u.verification),
    publishedAt: Math.floor(Date.parse(u.joined ?? "") / 1000) || now(),
    followers: Number(u.followers ?? 0),
    following: Number(u.following ?? 0),
    posts: Number(u.tweets ?? 0),
    available: !u.protected,
  };
}

function rememberHandle(userId: string, handle: string) {
  if (!userId || !handle) return;
  db.prepare("INSERT INTO x_accounts (user_id, handle, updated_ts) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET handle = excluded.handle, updated_ts = excluded.updated_ts").run(
    userId,
    handle,
    now(),
  );
}
const handleOf = (userId: string) => (db.prepare("SELECT handle FROM x_accounts WHERE user_id = ?").get(userId) as { handle: string } | undefined)?.handle ?? null;

// ---------------------------------------------------------------- fetch (used by the keeper)

const postCache = new Map<string, { at: number; value: XPost | null }>();
const accountCache = new Map<string, { at: number; value: XAccount | null }>();

/** Run `fn` over `xs`, a few at a time (both services are free: stay polite). */
async function pool<T>(xs: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => {
    while (i < xs.length) await fn(xs[i++]);
  }));
}

/**
 * Fetch posts by target id (`xt_…`). Result per id:
 *  - XPost (available)          both sources answered (or the cross-check alone failed)
 *  - XPost { available: false } both sources agree the post is gone
 *  - absent                     unknown this round (retry next tick)
 */
export async function fetchXPosts(targetIds: string[]): Promise<Map<string, XPost>> {
  const out = new Map<string, XPost>();
  const t = now();
  await pool(targetIds, 4, async (tid) => {
    const c = postCache.get(tid);
    if (c && t - c.at < CACHE_SECS) {
      if (c.value) out.set(tid, c.value);
      return;
    }
    const id = tid.slice(X_POST_PREFIX.length);
    const [fx, syn] = await Promise.all([fxPost(id), synPost(id)]);
    let value: XPost | null = null;
    if (fx.ok) value = toPost(fx.value, syn.ok ? syn.value : null);
    else if (fx.missing && !syn.ok && syn.missing) {
      // deleted (or made private): keep the last known shape, flagged unavailable
      const prev = postCache.get(tid)?.value;
      value = prev ? { ...prev, available: false } : ({ kind: "x_post", id: tid, postId: id, available: false } as XPost);
    }
    postCache.set(tid, { at: t, value });
    if (value) out.set(tid, value);
  });
  return out;
}

/**
 * An account, by handle. FxTwitter's account lookups 404 spuriously (≈ 1 in 3
 * calls), so three endpoints are tried in turn, with retries: the v2 profile,
 * the v1 profile, and the author block of the account's latest posts.
 */
async function fxAccount(handle: string): Promise<Fetched<any>> {
  const h = encodeURIComponent(handle);
  let missing = true;
  for (let i = 0; i < 6; i++) {
    if (i) await sleep(300 + 150 * i);
    const which = i % 3;
    const r = await getJson(which === 0 ? `${FX}/2/profile/${h}` : which === 1 ? `${FX}/${h}` : `${FX}/2/profile/${h}/statuses`);
    if (r?.status === 200) {
      const u = r.body?.user ?? r.body?.results?.find((p: any) => p?.author?.screen_name?.toLowerCase() === handle.toLowerCase())?.author;
      if (u?.id) return { ok: true, value: u };
    }
    missing &&= !!r && (r.status === 404 || r.body?.code === 404);
  }
  return { ok: false, missing };
}

/** Fetch accounts by target id (`xu_…`); absent = unknown this round. */
export async function fetchXAccounts(targetIds: string[]): Promise<Map<string, XAccount>> {
  const out = new Map<string, XAccount>();
  const t = now();
  await pool(targetIds, 4, async (tid) => {
    const c = accountCache.get(tid);
    if (c && t - c.at < CACHE_SECS) {
      if (c.value) out.set(tid, c.value);
      return;
    }
    const userId = tid.slice(X_ACCOUNT_PREFIX.length);
    const handle = handleOf(userId);
    if (!handle) return;
    const r = await fxAccount(handle);
    // a handle can be renamed (or re-registered by someone else): only trust the same numeric id
    const value = r.ok && String(r.value.id) === userId ? toAccount(r.value) : null;
    accountCache.set(tid, { at: t, value });
    if (value) out.set(tid, value);
  });
  return out;
}

// ---------------------------------------------------------------- resolve (create flow)

/** Resolve a pasted link / handle into a post or an account. */
export async function resolveX(input: string, want: "x_post" | "x_account"): Promise<XPost | XAccount> {
  const r = analyzeX(input);
  if (!r.ok) throw new YtError("bad_url", PARSE_MESSAGES[r.error]);
  const p = r.value;
  if (want === "x_post") {
    if (p.kind !== "post") throw new YtError("bad_url", "This market needs a link to a single X post");
    const fx = await fxPost(p.id);
    if (!fx.ok) throw new YtError(fx.missing ? "not_found" : "upstream", fx.missing ? "Post not found, deleted or from a private account" : "X is not answering right now, try again in a minute");
    const syn = await synPost(p.id);
    const post = toPost(fx.value, syn.ok ? syn.value : null);
    postCache.set(post.id, { at: now(), value: post });
    return post;
  }
  let handle: string | null = p.kind === "account" ? p.handle : p.handle;
  if (!handle && p.kind === "post") {
    const fx = await fxPost(p.id);
    handle = fx.ok ? fx.value.author?.screen_name ?? null : null;
  }
  if (!handle) throw new YtError("bad_url", "Paste the account link (x.com/name) or @name");
  const fx = await fxAccount(handle);
  if (!fx.ok) throw new YtError(fx.missing ? "not_found" : "upstream", fx.missing ? `No X account @${handle}` : "X is not answering right now, try again in a minute");
  const acc = toAccount(fx.value);
  accountCache.set(acc.id, { at: now(), value: acc });
  return acc;
}

/**
 * Proof that a wallet owns an X account: the code must appear in the
 * account's bio, which only its owner can edit. Always read fresh.
 */
export async function findXOwnershipCode(targetId: string, code: string): Promise<string | null> {
  const userId = targetId.slice(X_ACCOUNT_PREFIX.length);
  const handle = handleOf(userId);
  if (!handle) return null;
  const r = await fxAccount(handle);
  if (!r.ok || String(r.value.id) !== userId) return null;
  return String(r.value.description ?? "").includes(code) || String(r.value.raw_description?.text ?? "").includes(code) ? "x_bio" : null;
}
