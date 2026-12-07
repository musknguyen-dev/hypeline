/**
 * One-time X showcase: on first boot after the X release, list a curated set of
 * X markets (posts with media, a text post, follower races) so the "X posts"
 * shelf is not empty. Runs once per database (recorded in `bootstraps`); the
 * keeper then creates each market on-chain on its next tick.
 *
 * Targets are picked from the model's own suggestions: the one whose opening
 * chance is closest to 50%, so every showcase market is a real coin flip.
 */
import { estimatePerDay, suggestThresholds, type MarketType } from "@hypeline/shared";
import { db, now } from "./db";
import { createListing, startValue } from "./keeper";
import { resolveX } from "./x";

const DAY = 86_400;
const NAME = "x-showcase-2026-12";

type Pick = { input: string; type: MarketType; days: number; featured?: boolean };

const PICKS: Pick[] = [
  // SpaceX: Starship static fire (media) + a fresh Falcon 9 liftoff
  { input: "https://x.com/SpaceX/status/2129625872361525345", type: "x_post_likes", days: 3, featured: true },
  { input: "https://x.com/SpaceX/status/2129625872361525345", type: "x_post_views", days: 2 },
  { input: "https://x.com/SpaceX/status/2129967133912342687", type: "x_post_reposts", days: 2 },
  // NASA: Roman Space Telescope (just posted) + the reveal teaser
  { input: "https://x.com/NASA/status/2129970197230489816", type: "x_post_likes", days: 3, featured: true },
  { input: "https://x.com/NASA/status/2129651839171780983", type: "x_post_views", days: 2 },
  // Elon Musk: a text-only post (rendered as a post card)
  { input: "https://x.com/elonmusk/status/2129840845641932826", type: "x_post_likes", days: 2 },
  // Champions League goals
  { input: "https://x.com/ChampionsLeague/status/2129899243129147749", type: "x_post_likes", days: 3 },
  { input: "https://x.com/ChampionsLeague/status/2129923127149002882", type: "x_post_reposts", days: 3 },
  // follower races
  { input: "@SpaceX", type: "x_followers", days: 14 },
  { input: "@elonmusk", type: "x_followers", days: 14 },
  { input: "@NASA", type: "x_followers", days: 14 },
];

db.exec("CREATE TABLE IF NOT EXISTS bootstraps (name TEXT PRIMARY KEY, ts INTEGER NOT NULL, note TEXT)");

async function listOne(p: Pick) {
  const kind = p.type === "x_followers" ? "x_account" : "x_post";
  const target = await resolveX(p.input, kind);
  const current = startValue(p.type, target);
  const ageDays = Math.max((now() - target.publishedAt) / DAY, 0.02);
  const perDay = estimatePerDay([], current, ageDays, p.type);
  const options = suggestThresholds({ type: p.type, current, perDay, ageDays }, p.days);
  if (!options.length) throw new Error("no target suggestion");
  const best = options.reduce((a, b) => (Math.abs(b.probability - 0.5) < Math.abs(a.probability - 0.5) ? b : a));
  const dup = db
    .prepare("SELECT id FROM markets WHERE target_id = ? AND type = ? AND status NOT IN ('rejected','resolved','voided')")
    .get(target.id, p.type);
  if (dup) return `skip ${target.id} ${p.type} (exists)`;
  const id = createListing({
    target,
    type: p.type,
    threshold: best.threshold,
    deadlineTs: now() + p.days * DAY,
    proposer: null,
    bondTx: null,
    perDay,
    ageDays,
    featured: p.featured ?? false,
    seedUsdc: 20,
  });
  return `#${id} ${p.type} ${target.id} → ${best.threshold.toLocaleString("en")} (${Math.round(best.probability * 100)}%)`;
}

export async function seedXShowcase() {
  if (db.prepare("SELECT 1 FROM bootstraps WHERE name = ?").get(NAME)) return;
  // claim first so a crash mid-way never lists the set twice
  db.prepare("INSERT INTO bootstraps (name, ts) VALUES (?, ?)").run(NAME, now());
  const log: string[] = [];
  for (const p of PICKS) {
    try {
      log.push(await listOne(p));
    } catch (e) {
      log.push(`fail ${p.input} ${p.type}: ${(e as Error).message}`);
    }
  }
  db.prepare("UPDATE bootstraps SET note = ? WHERE name = ?").run(log.join("\n"), NAME);
  console.log(`[x-showcase]\n${log.join("\n")}`);
}
