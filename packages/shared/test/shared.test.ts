import { describe, expect, it } from "vitest";
import {
  analyzeIntegrity,
  analyzeYouTube,
  computeTimeline,
  expectedAt,
  modelProbability,
  niceCeil,
  normCdf,
  parseYouTube,
  phaseAt,
  roundSubs,
  suggestThresholds,
  type Snapshot,
  duelProbability,
  metricOf,
  normalizeThreshold,
  targetKindOf,
} from "../src";

describe("youtube url parsing", () => {
  const V = "dQw4w9WgXcQ";
  it.each([
    [`https://www.youtube.com/watch?v=${V}&t=10`, "watch"],
    [`youtu.be/${V}`, "watch"],
    [`https://youtu.be/${V}?si=Ab12Cd34&t=42`, "watch"],
    [`https://youtube.com/shorts/${V}?feature=share`, "short"],
    [`https://m.youtube.com/live/${V}?si=x`, "live"],
    [`https://m.youtube.com/watch?app=desktop&v=${V}`, "watch"],
    [`https://music.youtube.com/watch?v=${V}&list=RDAMVM${V}`, "watch"],
    [`https://www.youtube-nocookie.com/embed/${V}?start=5`, "embed"],
    [`<iframe width="560" src="https://www.youtube.com/embed/${V}" frameborder="0"></iframe>`, "embed"],
    [`https://www.youtube.com/attribution_link?a=x&u=/watch%3Fv%3D${V}%26feature%3Dshare`, "watch"],
    [`check this out https://youtu.be/${V} !!`, "watch"],
    [`  www.youtube.com/watch?v=${V}  `, "watch"],
    [`https://www.youtube.com/v/${V}`, "embed"],
    [V, "watch"],
  ])("video: %s", (input, format) => expect(parseYouTube(input)).toEqual({ kind: "video", id: V, format }));

  it.each([
    ["https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw", { kind: "channel", id: "UC_x5XG1OV2P6uZZ5FSM9Ttw" }],
    ["https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw/videos", { kind: "channel", id: "UC_x5XG1OV2P6uZZ5FSM9Ttw" }],
    ["UC_x5XG1OV2P6uZZ5FSM9Ttw", { kind: "channel", id: "UC_x5XG1OV2P6uZZ5FSM9Ttw" }],
    ["https://www.youtube.com/@GoogleDevelopers/videos", { kind: "handle", handle: "GoogleDevelopers" }],
    ["youtube.com/@mr.beast-6000?si=abc", { kind: "handle", handle: "mr.beast-6000" }],
    ["https://www.youtube.com/@%ED%95%9C%EA%B5%AD%EC%96%B4", { kind: "handle", handle: "한국어" }],
    ["@mkbhd", { kind: "handle", handle: "mkbhd" }],
    ["https://www.youtube.com/c/LinusTechTips", { kind: "legacy", path: "c/LinusTechTips" }],
    ["https://www.youtube.com/user/PewDiePie/featured", { kind: "legacy", path: "user/PewDiePie" }],
  ])("channel: %s", (input, expected) => expect(parseYouTube(input)).toEqual(expected));

  it.each([
    ["", "empty"],
    ["https://vimeo.com/123", "not_youtube"],
    ["https://notyoutube.com/watch?v=dQw4w9WgXcQ", "not_youtube"],
    ["hello world", "not_youtube"],
    ["https://www.youtube.com/playlist?list=PL590L5WQmH8fJ54F369BLDSqIwcs-TCfs", "playlist"],
    ["https://youtube.com/clip/UgkxS1Ue2Vtlh6Hp2V0a0cq0yIy3tGqFOGgE", "clip"],
    ["https://www.youtube.com/post/UgkxABCDEF", "post"],
    ["https://www.youtube.com/watch?v=short", "unrecognized"],
    ["https://www.youtube.com/results?search_query=cats", "unrecognized"],
    ["@a", "unrecognized"],
  ])("rejects %s", (input, error) => expect(analyzeYouTube(input)).toEqual({ ok: false, error }));
});

describe("timeline", () => {
  it("long markets get the full windows", () => {
    const t = computeTimeline(0, 30 * 86_400);
    expect(t.deadlineTs - t.closeTs).toBe(24 * 3600);
    expect(t.auditEndTs - t.deadlineTs).toBe(48 * 3600);
    expect(t.disputeEndTs - t.auditEndTs).toBe(24 * 3600);
  });
  it("short demo markets scale down but keep ≥2 min windows", () => {
    const t = computeTimeline(0, 3600);
    expect(t.deadlineTs - t.closeTs).toBe(360);
    expect(t.auditEndTs - t.deadlineTs).toBe(720);
    expect(t.closeTs).toBeGreaterThan(300); // pm-AMM needs ≥ 300 s
  });
  it("phases", () => {
    const t = computeTimeline(0, 1000 * 60);
    expect(phaseAt(t, 10)).toBe("open");
    expect(phaseAt(t, t.closeTs + 1)).toBe("closed");
    expect(phaseAt(t, t.deadlineTs + 1)).toBe("audit");
    expect(phaseAt(t, t.auditEndTs + 1)).toBe("dispute");
    expect(phaseAt(t, t.disputeEndTs)).toBe("final");
  });
});

describe("thresholds", () => {
  it("niceCeil", () => {
    expect(niceCeil(1_030_000)).toBe(1_200_000);
    expect(niceCeil(2_000_000)).toBe(2_000_000);
    expect(niceCeil(8_100)).toBe(10_000);
    expect(niceCeil(77)).toBe(80);
  });
  it("subs round to 3 significant figures (YouTube API precision)", () => {
    expect(roundSubs(123_456)).toBe(124_000);
    expect(roundSubs(100_000)).toBe(100_000);
    expect(roundSubs(1_234_567)).toBe(1_240_000);
    expect(roundSubs(950)).toBe(950);
  });
});

describe("model", () => {
  it("normCdf", () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 6);
    expect(normCdf(1.96)).toBeCloseTo(0.975, 3);
    expect(normCdf(-1.96)).toBeCloseTo(0.025, 3);
  });
  it("probability falls as the threshold rises, clamped to 3–97%", () => {
    const g = { type: "video_views" as const, current: 100_000, perDay: 20_000, ageDays: 2 };
    const p1 = modelProbability(g, 150_000, 7);
    const p2 = modelProbability(g, 400_000, 7);
    const p3 = modelProbability(g, 50_000_000, 7);
    expect(p1).toBeGreaterThan(p2);
    expect(p3).toBe(0.03);
    expect(modelProbability(g, 90_000, 7)).toBe(0.97);
  });
  it("a huge count does not make an unreachable target look likely", () => {
    // 1.84B views growing ~118K/day: +0.8M in a week, 3B is impossible
    const mega = { type: "video_views" as const, current: 1_843_000_000, perDay: 118_000, ageDays: 6248 };
    expect(modelProbability(mega, 2_500_000_000, 7)).toBe(0.03);
    // 21.5M subscribers at ~3.1K/day cannot reach 25M in a week
    const ch = { type: "channel_subs" as const, current: 21_500_000, perDay: 3100, ageDays: 6400 };
    expect(modelProbability(ch, 25_000_000, 7)).toBe(0.03);
    // but a target right at the expected growth is a coin flip
    const small = { type: "video_views" as const, current: 100_000, perDay: 20_000, ageDays: 2 };
    const exp = expectedAt(small, 7);
    expect(modelProbability(small, exp, 7)).toBeCloseTo(0.5, 1);
  });
  it("suggestions are sorted, unique and ≥ 1.1× current", () => {
    const g = { type: "channel_subs" as const, current: 48_300, perDay: 400, ageDays: 400 };
    const s = suggestThresholds(g, 30);
    expect(s.length).toBeGreaterThan(1);
    for (let i = 1; i < s.length; i++) expect(s[i].threshold).toBeGreaterThan(s[i - 1].threshold);
    expect(s[0].threshold).toBeGreaterThanOrEqual(48_300 * 1.1);
    for (const x of s) expect(roundSubs(x.threshold)).toBe(x.threshold);
  });
});

/** Organic series: smooth decaying growth with a steady like/comment ratio. */
function organic(n = 24, start = 100_000): Snapshot[] {
  const out: Snapshot[] = [];
  let views = start;
  for (let i = 0; i < n; i++) {
    const add = Math.round(4000 / Math.sqrt(i + 1));
    views += add;
    out.push({ ts: i * 900, views, likes: Math.round(views * 0.04), comments: Math.round(views * 0.004), subs: 50_000 });
  }
  return out;
}

describe("integrity", () => {
  it("organic growth is clean", () => {
    const r = analyzeIntegrity(organic(), "video_views");
    expect(r.level).toBe("clean");
    expect(r.score).toBeLessThan(30);
  });

  it("a bought-views burst (spike + no likes) is flagged", () => {
    const s = organic();
    const last = s[s.length - 1];
    s.push({ ts: last.ts + 900, views: last.views + 120_000, likes: last.likes + 150, comments: last.comments + 2, subs: 50_000 });
    const r = analyzeIntegrity(s, "video_views");
    expect(r.level).toBe("flagged");
    expect(r.signals.map((x) => x.key)).toEqual(expect.arrayContaining(["velocity_spike", "like_ratio"]));
  });

  it("steady growth whose like rate fades (broader audience) is not flagged", () => {
    // the aCookieGod case: fans like 4% early, later viewers ~1%, no burst
    const s: Snapshot[] = [];
    let views = 100_000;
    let likes = 4_000;
    for (let i = 0; i < 48; i++) {
      const add = 3_000 + (i % 3) * 300;
      views += add;
      likes += Math.round(add * Math.max(0.01, 0.04 - i * 0.002));
      s.push({ ts: i * 900, views, likes, comments: Math.round(views * 0.001), subs: 8_000_000 });
    }
    const r = analyzeIntegrity(s, "video_views");
    expect(r.signals.some((x) => x.key === "like_ratio")).toBe(false);
    expect(r.level).toBe("clean");
  });

  it("a burst with normal likes is not a like-ratio signal", () => {
    const s = organic();
    const last = s[s.length - 1];
    s.push({ ts: last.ts + 900, views: last.views + 40_000, likes: last.likes + 1_600, comments: last.comments + 160, subs: 50_000 });
    const r = analyzeIntegrity(s, "video_views");
    expect(r.signals.some((x) => x.key === "like_ratio")).toBe(false);
  });

  it("views purged during the audit window are flagged", () => {
    const s = organic();
    const last = s[s.length - 1];
    s.push({ ...last, ts: last.ts + 3600, views: Math.round(last.views * 0.93) });
    const r = analyzeIntegrity(s, "video_views");
    expect(r.signals.find((x) => x.key === "audit_drop")).toBeTruthy();
    expect(r.level).toBe("flagged");
  });

  it("a subscriber jump with flat views is suspicious on channel markets", () => {
    const s: Snapshot[] = [];
    for (let i = 0; i < 12; i++) s.push({ ts: i * 900, views: 1_000_000 + i * 2000, likes: 0, comments: 0, subs: 50_000 + i * 100 });
    const last = s[s.length - 1];
    s.push({ ts: last.ts + 900, views: last.views + 2000, likes: 0, comments: 0, subs: last.subs + 3000 });
    const r = analyzeIntegrity(s, "channel_subs");
    expect(r.signals.find((x) => x.key === "sub_spike")).toBeTruthy();
    expect(r.score).toBeGreaterThanOrEqual(30);
  });
});

describe("integrity for batch-updated sources (RSS)", () => {
  it("does not accuse on like ratios when engagement counts are unreliable", () => {
    // views grow steadily, ratings refresh late: no burst, so it is never an accusation
    const s: Snapshot[] = [];
    for (let i = 0; i < 24; i++) s.push({ ts: i * 3600, views: 100_000 + i * 5_000, likes: 4_000, comments: 0, subs: 0 });
    expect(analyzeIntegrity(s, "video_views").signals.some((x) => x.key === "like_ratio")).toBe(false);
    const r = analyzeIntegrity(s, "video_views", { engagement: false, resampleSecs: 3600 });
    expect(r.signals.some((x) => x.key === "like_ratio")).toBe(false);
    expect(r.level).toBe("clean");
  });

  it("still catches bought views and purges without engagement data", () => {
    const s: Snapshot[] = [];
    for (let i = 0; i < 12; i++) s.push({ ts: i * 3600, views: 100_000 + i * 2_000, likes: 0, comments: 0, subs: 0 });
    s.push({ ts: 12 * 3600, views: 100_000 + 11 * 2_000 + 90_000, likes: 0, comments: 0, subs: 0 });
    s.push({ ts: 20 * 3600, views: 100_000 + 11 * 2_000 + 1_000, likes: 0, comments: 0, subs: 0 });
    const r = analyzeIntegrity(s, "video_views", { engagement: false, resampleSecs: 3600 });
    expect(r.signals.map((x) => x.key)).toEqual(expect.arrayContaining(["velocity_spike", "audit_drop"]));
    expect(r.level).toBe("flagged");
  });

  it("velocity from age follows the power law for brand-new videos", async () => {
    const { estimatePerDay } = await import("../src");
    // 80K views at 8 hours old → ~0.4·80K/0.33 ≈ 96K/day, not 80K/day
    expect(estimatePerDay([], 80_000, 8 / 24)).toBeCloseTo(96_000, -3);
    expect(estimatePerDay([], 1_000_000, 100, "channel_subs")).toBe(10_000);
  });
});

describe("fees & creator tiers", () => {
  it("fee math matches the AMM (2% of the USDC leg)", async () => {
    const { feeOfTrade, FEE_OF_VOLUME } = await import("../src");
    expect(feeOfTrade("buy_yes", 10)).toBeCloseTo(0.2, 9); // fee off the input
    expect(feeOfTrade("sell_no", -9.8)).toBeCloseTo(0.2, 9); // net 9.8 = gross 10 − 2%
    expect(feeOfTrade("claim", -5)).toBe(0);
    const total = FEE_OF_VOLUME.protocol + FEE_OF_VOLUME.creator + FEE_OF_VOLUME.lister + FEE_OF_VOLUME.treasury;
    expect(total).toBeCloseTo(0.02, 12);
    expect(FEE_OF_VOLUME.creator).toBeCloseTo(0.004, 12);
  });

  it("tiers climb with hits, rate and streak", async () => {
    const { creatorTier } = await import("../src");
    expect(creatorTier([], 0).key).toBe("rookie");
    expect(creatorTier(["hit", "miss", "hit"], 1).key).toBe("rising");
    expect(creatorTier(["hit", "hit", "hit", "hit", "miss"], 4).key).toBe("star");
    expect(creatorTier(["hit", "hit", "hit", "hit", "hit", "hit", "miss", "hit"], 6).key).toBe("legend");
    // legend needs an active streak
    expect(creatorTier(["miss", "hit", "hit", "hit", "hit", "hit", "hit", "hit"], 0).key).toBe("star");
    // flagged missions count against the rate
    expect(creatorTier(["flagged", "flagged", "hit", "hit"], 0).key).toBe("rising");
  });
});

describe("community integrity vote", () => {
  it("√volume weights, quorum and majority", async () => {
    const { tally, voteWeight } = await import("../src");
    const eligible = [100, 400, 2500, 900].map((v) => ({ weight: voteWeight(v) })); // 10, 20, 50, 30
    // whale (2500 → 50) alone: participation 50/110 ≥ 25% but only 1 voter < 3 → no quorum → refund
    let t = tally([{ choice: "continue", weight: 50 }], eligible);
    expect(t.quorumMet).toBe(false);
    expect(t.result).toBe("refund");
    // three voters, continue outweighs refund
    t = tally(
      [
        { choice: "continue", weight: 50 },
        { choice: "refund", weight: 20 },
        { choice: "refund", weight: 10 },
      ],
      eligible,
    );
    expect(t.quorumMet).toBe(true);
    expect(t.result).toBe("continue");
    expect(t.basis).toBe("majority");
    // tie refunds
    t = tally(
      [
        { choice: "continue", weight: 30 },
        { choice: "refund", weight: 20 },
        { choice: "refund", weight: 10 },
      ],
      eligible,
    );
    expect(t.basis).toBe("tie");
    expect(t.result).toBe("refund");
  });

  it("small markets: quorum scales down to the number of eligible traders", async () => {
    const { tally } = await import("../src");
    const t = tally([{ choice: "continue", weight: 3 }], [{ weight: 3 }]);
    expect(t.quorumMet).toBe(true);
    expect(t.result).toBe("continue");
  });

  it("refund plan makes traders whole with the least windfall", async () => {
    const { refundPlan } = await import("../src");
    const plan = refundPlan([
      { wallet: "a", cost: 10, yes: 40, no: 0 }, // YES at 25¢
      { wallet: "b", cost: 30, yes: 0, no: 40 }, // NO at 75¢
    ]);
    // resolving NO: a gets 10 back, b claims 40 (windfall 10) → windfall 10
    // resolving YES: a claims 40 (windfall 30), b gets 30 back → windfall 30
    expect(plan.side).toBe("no");
    expect(plan.lines.find((l) => l.wallet === "a")!.refund).toBe(10);
    expect(plan.lines.find((l) => l.wallet === "b")!.refund).toBe(0);
    expect(plan.refunds).toBe(10);
  });
});

describe("market types", () => {
  it("maps each type to its target and counter", () => {
    expect(targetKindOf("video_views")).toBe("video");
    expect(targetKindOf("video_duel")).toBe("video");
    expect(targetKindOf("channel_subs")).toBe("channel");
    expect(targetKindOf("channel_views")).toBe("channel");
    expect(metricOf("channel_views")).toBe("views");
    expect(metricOf("channel_subs")).toBe("subs");
    expect(metricOf("video_duel")).toBe("views");
  });
  it("channel views are exact (never rounded like subscribers)", () => {
    expect(normalizeThreshold("channel_views", 1_234_567)).toBe(1_234_567);
    expect(normalizeThreshold("channel_subs", 1_234_567)).toBe(1_240_000);
  });
  it("channel views grow linearly, videos decay", () => {
    const g = { current: 1_000_000, perDay: 10_000, ageDays: 100 };
    expect(expectedAt({ ...g, type: "channel_views" }, 10)).toBeCloseTo(1_100_000, -2);
    expect(expectedAt({ ...g, type: "video_views" }, 10)).toBeLessThan(1_100_000);
  });
});

describe("head-to-head probability", () => {
  const h = 7;
  it("is a coin flip for identical videos", () => {
    const v = { current: 500_000, perDay: 20_000, ageDays: 3 };
    expect(duelProbability(v, v, h)).toBeCloseTo(0.5, 2);
  });
  it("favours the video that is ahead and growing faster", () => {
    const a = { current: 600_000, perDay: 40_000, ageDays: 3 };
    const b = { current: 500_000, perDay: 10_000, ageDays: 3 };
    expect(duelProbability(a, b, h)).toBeGreaterThan(0.85);
    expect(duelProbability(b, a, h)).toBeLessThan(0.15);
  });
  it("is symmetric: P(A>B) + P(B>A) = 1 inside the opening range", () => {
    const a = { current: 520_000, perDay: 25_000, ageDays: 2 };
    const b = { current: 500_000, perDay: 30_000, ageDays: 2 };
    expect(duelProbability(a, b, h) + duelProbability(b, a, h)).toBeCloseTo(1, 6);
  });
  it("a fast-growing underdog can still be favoured over a long horizon", () => {
    const leader = { current: 1_000_000, perDay: 5_000, ageDays: 60 };
    const rising = { current: 800_000, perDay: 150_000, ageDays: 1 };
    expect(duelProbability(rising, leader, 30)).toBeGreaterThan(0.5);
  });
});
