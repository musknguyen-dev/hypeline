/**
 * Seed markets. Usage:
 *   npx tsx src/seed.ts            → simulation markets (always available)
 *   npx tsx src/seed.ts <url> ...  → real YouTube videos/channels (needs YOUTUBE_API_KEY)
 * The running server's keeper creates them on-chain on its next tick.
 */
import { estimatePerDay, niceCeil, normalizeThreshold, roundSubs, targetKindOf, type MarketType } from "@hypeline/shared";
import { db, now } from "./db";
import { env } from "./env";
import { createListing, startValue } from "./keeper";
import { resolveTarget, SIM_PROFILES } from "./youtube";
import { resolveX } from "./x";

const DAY = 86_400;

async function seedOne(input: string, type: MarketType, horizonSecs: number, mult: number, featured = false, channelId?: string, seedUsdc?: number) {
  const kind = targetKindOf(type);
  const target = kind === "x_post" || kind === "x_account" ? await resolveX(input, kind) : await resolveTarget(input, kind, { channelId });
  const current = startValue(type, target);
  const raw = current * mult;
  // follower counts are huge and move slowly: a 4-significant-figure target, not the next "nice" number
  const threshold = type === "channel_subs" ? roundSubs(niceCeil(raw)) : type === "x_followers" ? normalizeThreshold(type, raw) : niceCeil(raw);
  const exists = db
    .prepare("SELECT id FROM markets WHERE target_id = ? AND type = ? AND threshold = ? AND status NOT IN ('rejected','resolved')")
    .get(target.id, type, threshold);
  if (exists) return console.log(`skip ${target.id} ${type} ${threshold} (exists)`);
  const ageDays = Math.max((now() - target.publishedAt) / DAY, 0.1);
  const sim = SIM_PROFILES.find((p) => p.id === target.id);
  const perDay = sim ? (type === "channel_subs" ? sim.subsPerDay : sim.perDay) : estimatePerDay([], current, ageDays, type);
  const id = createListing({ target, type, threshold, deadlineTs: now() + horizonSecs, proposer: null, bondTx: null, perDay, ageDays, featured, seedUsdc });
  console.log(`#${id} ${type} ${("title" in target ? target.title : target.kind === "x_post" ? target.text : target.name).slice(0, 40)} → ${threshold.toLocaleString("en")} in ${(horizonSecs / DAY).toFixed(2)}d`);
}

/** Head-to-head between two videos (A must out-view B). */
async function seedDuel(a: string, b: string, horizonSecs: number, seedUsdc?: number) {
  const [ta, tb] = await Promise.all([resolveTarget(a, "video"), resolveTarget(b, "video")]);
  if (ta.kind !== "video" || tb.kind !== "video") throw new Error("duel needs two videos");
  const growth = (t: typeof ta) => {
    const ageDays = Math.max((now() - t.publishedAt) / DAY, 0.1);
    return { perDay: estimatePerDay([], t.views, ageDays, "video_duel"), ageDays };
  };
  const ga = growth(ta);
  const id = createListing({
    target: ta,
    type: "video_duel",
    threshold: 1,
    deadlineTs: now() + horizonSecs,
    proposer: null,
    bondTx: null,
    ...ga,
    versus: { target: tb, ...growth(tb) },
    seedUsdc,
  });
  console.log(`#${id} duel ${ta.title.slice(0, 30)} vs ${tb.title.slice(0, 30)}`);
}

const args = process.argv.slice(2);
if (args[0] === "--duel-test") {
  // throwaway ~16-minute simulated head-to-head: resolves end to end in ~22 minutes
  await seedDuel(args[1] ?? "demo_v_chef03", args[2] ?? "demo_v_orbit01", 16 * 60, Number(args[3] ?? 5));
  process.exit(0);
}
if (args[0] === "--x") {
  // X markets on the latest posts of a few big accounts (small 20 mUSDC pools).
  // Usage: --x [handle ...]   (default: NASA SpaceX)
  const handles = args.slice(1).length ? args.slice(1) : ["NASA", "SpaceX"];
  const latest = async (h: string) => {
    const r = await fetch(`https://api.fxtwitter.com/2/profile/${h}/statuses`, { headers: { "User-Agent": "HypelineOracle/1.0" } });
    const j = (await r.json().catch(() => null)) as { results?: { id: string; replying_to: unknown; created_timestamp: number; reposted_by?: unknown }[] } | null;
    return (j?.results ?? []).filter((p) => !p.replying_to && !p.reposted_by && now() - p.created_timestamp < 5 * DAY).map((p) => p.id);
  };
  for (const h of handles) {
    const ids = await latest(h);
    if (!ids.length) {
      console.log(`skip @${h}: no recent post found`);
      continue;
    }
    const [a, b] = ids;
    await seedOne(`https://x.com/${h}/status/${a}`, "x_post_likes", 3 * DAY, 1.5, true, undefined, 20).catch((e) => console.error(h, e.message));
    await seedOne(`https://x.com/${h}/status/${a}`, "x_post_likes", 3 * DAY, 3, false, undefined, 20).catch((e) => console.error(h, e.message));
    await seedOne(`https://x.com/${h}/status/${b ?? a}`, "x_post_reposts", 2 * DAY, 1.6, false, undefined, 20).catch((e) => console.error(h, e.message));
    await seedOne(`https://x.com/${h}/status/${a}`, "x_post_views", 2 * DAY, 1.4, false, undefined, 20).catch((e) => console.error(h, e.message));
    await seedOne(`@${h}`, "x_followers", 14 * DAY, 1.002, false, undefined, 20).catch((e) => console.error(h, e.message));
  }
  process.exit(0);
}
if (args[0] === "--new-types") {
  // channel total views, a head-to-head, and extra milestones (small 20 mUSDC pools)
  await seedOne("https://www.youtube.com/channel/UCB2ymZNDRo4sm-SXVPykMbA", "channel_views", 30 * DAY, 1.05, false, undefined, 20);
  await seedDuel("https://www.youtube.com/watch?v=-Ox17Va_Iao", "https://www.youtube.com/watch?v=SQKBxabSZEs", 7 * DAY, 20);
  await seedOne("https://www.youtube.com/watch?v=SQKBxabSZEs", "video_views", 14 * DAY, 2, false, undefined, 20);
  await seedOne("https://www.youtube.com/watch?v=SQKBxabSZEs", "video_views", 14 * DAY, 8, false, undefined, 20);
  process.exit(0);
}
if (args[0] === "--pause-test") {
  // throwaway 12-minute simulation market for scripts/e2e-pause.ts (the book halts at trading close)
  await seedOne("demo_v_ai06", "video_views", 12 * 60, 1.37 + Math.round(Math.random() * 20) / 100);
} else if (args[0] === "--demo-vote") {
  // short simulation market to demo: trade → bought views → community vote → refund
  await seedOne("demo_v_hype07", "video_views", 35 * 60, 1.15, true);
} else if (args[0] === "--real") {
  const { REAL_TARGETS } = await import("./real-targets");
  for (const r of REAL_TARGETS) {
    if (r.type === "channel_subs" && !env.youtubeKey) {
      console.log(`skip ${r.note} (subscriber markets need YOUTUBE_API_KEY)`);
      continue;
    }
    await seedOne(r.url, r.type, r.horizonDays * DAY, r.mult, r.type === "video_views", r.channelId).catch((e) => console.error(r.note, e.message));
  }
} else if (args.length) {
  for (const url of args) {
    await seedOne(url, "video_views", 7 * DAY, 1.6, true).catch((e) => console.error(url, e.message));
  }
} else {
  // long-running markets
  await seedOne("demo_v_orbit01", "video_views", 7 * DAY, 2.2, true);
  await seedOne("demo_v_lofi02", "video_views", 14 * DAY, 1.6);
  await seedOne("demo_v_chef03", "video_views", 5 * DAY, 2.5, true);
  await seedOne("demo_v_van05", "video_views", 21 * DAY, 1.8);
  await seedOne("demo_v_ai06", "video_views", 3 * DAY, 2.4);
  await seedOne("demo_c_kumo", "channel_subs", 30 * DAY, 1.1);
  await seedOne("demo_c_salt", "channel_subs", 45 * DAY, 1.5);
  await seedOne("demo_c_pixel", "channel_subs", 60 * DAY, 2);
  // fast demo markets that resolve during judging
  await seedOne("demo_v_speed04", "video_views", 2 * 3600, 1.15, true);
  await seedOne("demo_v_hype07", "video_views", 45 * 60, 1.2, true); // manipulation demo target
}
process.exit(0);
