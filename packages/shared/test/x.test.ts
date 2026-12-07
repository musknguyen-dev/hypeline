import { describe, expect, it } from "vitest";
import { analyzeIntegrity, analyzeX, expectedAt, metricOf, minThresholdFor, modelProbability, roundFollowers, suggestThresholds, targetKindOf, type Snapshot } from "../src";

describe("analyzeX", () => {
  it("reads post links from every X host", () => {
    for (const u of [
      "https://x.com/NASA/status/2129651839171780983",
      "https://twitter.com/NASA/status/2129651839171780983?s=20",
      "mobile.x.com/NASA/status/2129651839171780983/photo/1",
      "https://fxtwitter.com/NASA/status/2129651839171780983",
      "https://vxtwitter.com/NASA/status/2129651839171780983",
    ])
      expect(analyzeX(u)).toEqual({ ok: true, value: { kind: "post", id: "2129651839171780983", handle: "NASA" } });
    expect(analyzeX("https://x.com/i/web/status/2129651839171780983")).toEqual({ ok: true, value: { kind: "post", id: "2129651839171780983", handle: null } });
    expect(analyzeX("2129651839171780983")).toEqual({ ok: true, value: { kind: "post", id: "2129651839171780983", handle: null } });
  });
  it("reads accounts", () => {
    expect(analyzeX("@NASA")).toEqual({ ok: true, value: { kind: "account", handle: "NASA" } });
    expect(analyzeX("https://x.com/elonmusk")).toEqual({ ok: true, value: { kind: "account", handle: "elonmusk" } });
    expect(analyzeX("https://x.com/home").ok).toBe(false);
    expect(analyzeX("https://youtube.com/@mrbeast")).toEqual({ ok: false, error: "not_x" });
  });
});

describe("X market types", () => {
  it("map to the right target and counter", () => {
    expect(targetKindOf("x_post_likes")).toBe("x_post");
    expect(targetKindOf("x_followers")).toBe("x_account");
    expect(metricOf("x_post_reposts")).toBe("reposts");
    expect(metricOf("x_followers")).toBe("subs");
  });
  it("posts decay faster than videos", () => {
    const g = { current: 1000, perDay: 2000, ageDays: 0.25 };
    const post = expectedAt({ ...g, type: "x_post_likes" }, 3) - 1000;
    const video = expectedAt({ ...g, type: "video_views" }, 3) - 1000;
    expect(post).toBeLessThan(video);
    const p = modelProbability({ ...g, type: "x_post_likes" }, 1500, 1);
    expect(p).toBeGreaterThan(0.03);
    expect(p).toBeLessThan(0.97);
  });
});

// ---------------------------------------------------------------- integrity

const H = 3600;
/** An organic post: decaying growth with a steady mix of actions. */
function organic(n = 18, step = 600): Snapshot[] {
  const out: Snapshot[] = [];
  let likes = 500, views = 40_000, reposts = 60, replies = 25, quotes = 6, bookmarks = 20;
  for (let i = 0; i < n; i++) {
    const v = Math.round(9000 * Math.pow(0.9, i));
    views += v;
    likes += Math.round(v * 0.03);
    reposts += Math.round(v * 0.004);
    replies += Math.round(v * 0.0015);
    quotes += Math.round(v * 0.0004);
    bookmarks += Math.round(v * 0.001);
    out.push({ ts: i * step, views, likes, comments: replies, subs: 10_000, reposts, quotes, bookmarks, altLikes: likes });
  }
  return out;
}

describe("X integrity", () => {
  it("an organic post stays clean", () => {
    const r = analyzeIntegrity(organic(), "x_post_likes");
    expect(r.level).toBe("clean");
    expect(r.signals).toEqual([]);
  });

  it("flags a like farm: a burst of likes with no conversation and no reach", () => {
    const s = organic();
    const last = s[s.length - 1];
    // +4000 likes in 10 min, nothing else moves
    s.push({ ...last, ts: last.ts + 600, likes: last.likes + 4000, views: last.views + 300, altLikes: last.likes + 4000 });
    const r = analyzeIntegrity(s, "x_post_likes");
    const keys = r.signals.map((x) => x.key);
    expect(keys).toContain("x_mix");
    expect(keys).toContain("x_reach");
    expect(keys).toContain("velocity_spike");
    expect(r.level).toBe("flagged");
  });

  it("a real viral burst (everything grows together) is not flagged", () => {
    const s = organic();
    const last = s[s.length - 1];
    const v = 200_000;
    s.push({
      ...last,
      ts: last.ts + 600,
      views: last.views + v,
      likes: last.likes + v * 0.03,
      reposts: (last.reposts ?? 0) + v * 0.004,
      comments: last.comments + v * 0.0015,
      quotes: (last.quotes ?? 0) + v * 0.0004,
      bookmarks: (last.bookmarks ?? 0) + v * 0.001,
      altLikes: last.likes + v * 0.03,
    });
    const r = analyzeIntegrity(s, "x_post_likes");
    expect(r.signals.map((x) => x.key)).not.toContain("x_mix");
    expect(r.signals.map((x) => x.key)).not.toContain("x_reach");
    expect(r.level).not.toBe("flagged");
  });

  it("flags bought views that bring no engagement", () => {
    const s = organic();
    const last = s[s.length - 1];
    s.push({ ...last, ts: last.ts + 600, views: last.views + 400_000 });
    const r = analyzeIntegrity(s, "x_post_views");
    expect(r.signals.map((x) => x.key)).toContain("x_reach");
  });

  it("flags a purge (likes taken back) as an audit drop", () => {
    const s = organic();
    const last = s[s.length - 1];
    s.push({ ...last, ts: last.ts + 600, likes: Math.round(last.likes * 0.9), altLikes: Math.round(last.likes * 0.9) });
    expect(analyzeIntegrity(s, "x_post_likes").signals.map((x) => x.key)).toContain("audit_drop");
  });

  it("flags two data sources that keep disagreeing", () => {
    const s = organic().map((x) => ({ ...x, altLikes: Math.round(x.likes * 0.8) }));
    const r = analyzeIntegrity(s, "x_post_likes");
    expect(r.signals.map((x) => x.key)).toContain("source_mismatch");
  });

  it("flags bought followers, ignores steady growth", () => {
    const steady: Snapshot[] = Array.from({ length: 12 }, (_, i) => ({ ts: i * H, views: 5000, likes: 0, comments: 0, subs: 200_000 + i * 150 }));
    expect(analyzeIntegrity(steady, "x_followers").level).toBe("clean");
    const last = steady[steady.length - 1];
    const bought = [...steady, { ...last, ts: last.ts + H, subs: last.subs + 15_000 }];
    const r = analyzeIntegrity(bought, "x_followers");
    expect(r.signals.map((x) => x.key)).toContain("follower_spike");
    expect(r.level).toBe("flagged");
  });
});

describe("X follower targets", () => {
  it("rounds up to 4 significant figures", () => {
    expect(roundFollowers(4_208_734)).toBe(4_209_000);
    expect(roundFollowers(92_011_473)).toBe(92_020_000);
    expect(roundFollowers(9_876)).toBe(9_876);
  });
  it("needs only a real step up (≥ 0.1% and ≥ 100), not +10%", () => {
    expect(minThresholdFor("x_followers", 4_208_734)).toBe(4_213_000);
    expect(minThresholdFor("x_followers", 20_000)).toBe(20_100);
    expect(minThresholdFor("video_views", 1_000)).toBe(1_100);
  });
  it("suggests reachable targets for a slow-growing big account", () => {
    const s = suggestThresholds({ type: "x_followers", current: 4_208_734, perDay: 580, ageDays: 5000 }, 7);
    expect(s.length).toBeGreaterThan(1);
    expect(s[0].threshold).toBeGreaterThanOrEqual(4_213_000);
    expect(s[0].probability).toBeGreaterThan(0.2);
  });
});
