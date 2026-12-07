/**
 * Open Graph images (1200×630 PNG), designed like the hero banner:
 * market data on the left, the YouTube thumbnail on the right, melted together
 * with a soft gradient seam. Rendered with satori (layout → SVG) + resvg (PNG).
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import satori from "satori";
import { Resvg } from "@resvg/resvg-js";
import type { MarketDTO } from "@hypeline/shared";
import { db } from "./db";
import { env } from "./env";
import { getMarket, listMarkets, toDTO } from "./markets";
import { simAvatarSvg, simThumbSvg } from "./youtube";

const require = createRequire(import.meta.url);
const fontDir = path.join(path.dirname(require.resolve("@fontsource/inter/package.json")), "files");
const font = (w: number) => fs.readFileSync(path.join(fontDir, `inter-latin-${w}-normal.woff`));
const FONTS = [
  { name: "Inter", data: font(400), weight: 400 as const, style: "normal" as const },
  { name: "Inter", data: font(600), weight: 600 as const, style: "normal" as const },
  { name: "Inter", data: font(800), weight: 800 as const, style: "normal" as const },
];
const LOGO = `data:image/svg+xml;base64,${Buffer.from(fs.readFileSync(path.resolve(env.webDist, "../public/favicon.svg"))).toString("base64")}`;

type Node = { type: string; props: Record<string, unknown> };
const h = (type: string, style: Record<string, unknown>, ...children: (Node | string | null | false)[]): Node => ({
  type,
  props: { style: { display: "flex", ...style }, children: children.filter((c) => c !== null && c !== false) },
});
const img = (src: string, style: Record<string, unknown>): Node => ({ type: "img", props: { src, style } });

const compact = (n: number) => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);

const imageCache = new Map<string, { at: number; data: string }>();
async function asDataUri(src: string): Promise<string | null> {
  const c = imageCache.get(src);
  if (c && Date.now() - c.at < 3600_000) return c.data;
  try {
    let data: string;
    const sim = /\/api\/sim\/thumb\/([\w-]+)\.svg/.exec(src);
    const simAv = /\/api\/sim\/avatar\/([\w-]+)\.svg/.exec(src);
    if (sim) data = `data:image/svg+xml;base64,${Buffer.from(simThumbSvg(sim[1]) ?? "").toString("base64")}`;
    else if (simAv) data = `data:image/svg+xml;base64,${Buffer.from(simAvatarSvg(simAv[1]) ?? "").toString("base64")}`;
    else {
      let res = await fetch(src);
      if (!res.ok && src.includes("maxresdefault")) res = await fetch(src.replace("maxresdefault", "hqdefault"));
      if (!res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      data = `data:${res.headers.get("content-type") ?? "image/jpeg"};base64,${buf.toString("base64")}`;
    }
    imageCache.set(src, { at: Date.now(), data });
    return data;
  } catch {
    return null;
  }
}

const BG = "#f4f7fc";
const INK = "#0b1220";
const MUTED = "#5b6474";
const ACCENT = "#1f6bff";
const YES = "#12a150";
const NO = "#e5484d";

function brand(): Node {
  return h(
    "div",
    { alignItems: "center", gap: 14 },
    img(LOGO, { width: 52, height: 52, borderRadius: 14 }),
    h("div", { fontSize: 30, fontWeight: 800, color: INK, letterSpacing: -0.5 }, "Hypeline"),
  );
}

function pill(text: string, color = MUTED, bg = "rgba(15,23,42,0.06)"): Node {
  return h("div", { fontSize: 20, fontWeight: 600, color, background: bg, padding: "8px 16px", borderRadius: 999, flexShrink: 0, whiteSpace: "nowrap" }, text);
}

/** Right-hand image with the seam that melts it into the panel. */
function imageSide(thumb: string | null): Node {
  return h(
    "div",
    { position: "absolute", top: 0, right: 0, width: 700, height: 630 },
    thumb ? img(thumb, { width: 700, height: 630, objectFit: "cover" }) : h("div", { width: 700, height: 630, background: "linear-gradient(135deg,#1f6bff,#00c2ff)" }),
    // the seam: solid panel colour → transparent
    h("div", {
      position: "absolute",
      top: 0,
      left: 0,
      width: 460,
      height: 630,
      backgroundImage: `linear-gradient(90deg, ${BG} 0%, rgba(244,247,252,0.95) 14%, rgba(244,247,252,0.78) 32%, rgba(244,247,252,0.45) 55%, rgba(244,247,252,0.15) 80%, rgba(244,247,252,0) 100%)`,
    }),
  );
}

async function render(root: Node) {
  const svg = await satori(root as never, { width: 1200, height: 630, fonts: FONTS });
  return new Resvg(svg, { fitTo: { mode: "width", value: 1200 } }).render().asPng();
}

export async function marketOg(m: MarketDTO): Promise<Buffer> {
  const thumb = await asDataUri(m.thumbnail.startsWith("http") ? m.thumbnail : `${env.webOrigin}${m.thumbnail}`);
  const avatar = m.channelAvatar ? await asDataUri(m.channelAvatar.startsWith("http") ? m.channelAvatar : `${env.webOrigin}${m.channelAvatar}`) : null;
  const date = new Date(m.timeline.deadlineTs * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const duel = m.type === "video_duel" && m.versus;
  const q = duel
    ? `${m.channelTitle.slice(0, 18)} vs ${m.versus!.channelTitle.slice(0, 18)}: more views by ${date}?`
    : m.type === "video_views"
      ? `Will this video reach ${compact(m.threshold)} views by ${date}?`
      : m.type === "channel_views"
        ? `Will ${m.channelTitle} reach ${compact(m.threshold)} total views by ${date}?`
        : m.type === "x_post_likes"
          ? `Will this post reach ${compact(m.threshold)} likes on X by ${date}?`
          : m.type === "x_post_reposts"
            ? `Will this post reach ${compact(m.threshold)} reposts on X by ${date}?`
            : m.type === "x_post_views"
              ? `Will this post reach ${compact(m.threshold)} views on X by ${date}?`
              : m.type === "x_followers"
                ? `Will @${m.x?.handle ?? m.channelTitle} reach ${compact(m.threshold)} followers by ${date}?`
                : `Will ${m.channelTitle} reach ${compact(m.threshold)} subscribers by ${date}?`;
  const pct = Math.round(m.price * 100);
  const aViews = m.stats?.views ?? 0;
  const bViews = m.versus?.stats?.views ?? 0;
  // head-to-head: the bar is A's share of the two videos' views
  const prog = duel ? Math.max(0.03, Math.min(0.97, aViews / Math.max(aViews + bViews, 1))) : Math.max(0.03, Math.min(1, m.current / m.threshold));
  const growth = m.stats ? (m.type === "channel_subs" ? m.stats.d24.subs : m.stats.d24.views) : 0;
  const label = {
    video_views: "VIDEO VIEWS",
    channel_subs: "SUBSCRIBERS",
    channel_views: "CHANNEL VIEWS",
    video_duel: "HEAD-TO-HEAD",
    x_post_likes: "X · LIKES",
    x_post_reposts: "X · REPOSTS",
    x_post_views: "X · VIEWS",
    x_followers: "X · FOLLOWERS",
  }[m.type];
  const status = m.status === "live" ? "LIVE" : m.status === "resolved" ? `RESOLVED ${(m.outcome ?? "").toUpperCase()}` : m.status.toUpperCase();

  const panel = h(
    "div",
    { position: "absolute", top: 0, left: 0, width: 640, height: 630, flexDirection: "column", justifyContent: "flex-start", gap: 58, padding: "52px 0 48px 60px" },
    brand(),
    h(
      "div",
      { flexDirection: "column", gap: 18 },
      h(
        "div",
        { alignItems: "center", gap: 12, fontSize: 20, fontWeight: 800, letterSpacing: 2 },
        h("div", { width: 12, height: 12, borderRadius: 99, background: m.status === "live" ? NO : MUTED }),
        h("div", { color: ACCENT }, status),
        h("div", { color: MUTED }, `· ${label}`),
      ),
      h(
        "div",
        { alignItems: "center", gap: 12 },
        avatar
          ? img(avatar, { width: 40, height: 40, borderRadius: 99 })
          : h("div", { width: 40, height: 40, borderRadius: 99, background: ACCENT, color: "#fff", fontSize: 20, fontWeight: 800, alignItems: "center", justifyContent: "center" }, m.channelTitle.slice(0, 1).toUpperCase()),
        h("div", { fontSize: 26, fontWeight: 600, color: INK }, m.channelTitle.slice(0, 32)),
      ),
      h("div", { fontSize: 50, fontWeight: 800, color: INK, lineHeight: 1.08, letterSpacing: -1.2, maxWidth: 560 }, q),
      h(
        "div",
        { alignItems: "flex-end", gap: 26, marginTop: 6 },
        h(
          "div",
          { flexDirection: "column" },
          h("div", { fontSize: 96, fontWeight: 800, color: INK, lineHeight: 1, letterSpacing: -3 }, `${pct}%`),
          h("div", { fontSize: 20, fontWeight: 600, color: MUTED }, "chance"),
        ),
        h(
          "div",
          { flexDirection: "column", gap: 10, width: 240, paddingBottom: 14 },
          h(
            "div",
            { justifyContent: "space-between", fontSize: 20, fontWeight: 600, color: INK },
            duel ? `${compact(aViews)} vs ${compact(bViews)}` : `${compact(m.current)} / ${compact(m.threshold)}`,
            h("div", { color: prog >= 1 ? YES : ACCENT }, `${Math.round(prog * 100)}%`),
          ),
          h(
            "div",
            { width: 240, height: 14, borderRadius: 99, background: "rgba(15,23,42,0.08)" },
            h("div", { width: Math.round(240 * prog), height: 14, borderRadius: 99, backgroundImage: `linear-gradient(90deg, ${ACCENT}, #00a8ff)` }),
          ),
        ),
      ),
    ),
    h(
      "div",
      { gap: 10, position: "absolute", left: 60, top: 548, width: 600 },
      pill(`${compact(m.stats?.views ?? m.current)} views`),
      growth > 0 ? pill(`+${compact(growth)} / 24h`, YES, "rgba(18,161,80,0.1)") : null,
      pill(`Yes ${pct}¢ · No ${100 - pct}¢`, INK),
    ),
  );

  return render(h("div", { width: 1200, height: 630, background: BG, position: "relative", fontFamily: "Inter" }, imageSide(thumb), panel));
}

/** Site-wide card: brand + tagline, the most traded live market as the image. */
export async function defaultOg(): Promise<Buffer> {
  const top = listMarkets(false).filter((m) => m.status === "live").sort((a, b) => b.volume - a.volume || b.current - a.current)[0];
  const thumb = top ? await asDataUri(top.thumbnail) : null;
  const live = listMarkets(false).filter((m) => m.status === "live").length;
  const panel = h(
    "div",
    { position: "absolute", top: 0, left: 0, width: 660, height: 630, flexDirection: "column", justifyContent: "flex-start", gap: 86, padding: "56px 0 52px 64px" },
    brand(),
    h(
      "div",
      { flexDirection: "column", gap: 20 },
      h("div", { fontSize: 22, fontWeight: 800, color: ACCENT, letterSpacing: 2 }, "PREDICTION MARKETS ON YOUTUBE"),
      h("div", { fontSize: 66, fontWeight: 800, color: INK, lineHeight: 1.02, letterSpacing: -2, maxWidth: 580 }, "Predict the next breakout creator."),
      h("div", { fontSize: 26, fontWeight: 400, color: MUTED, maxWidth: 540, lineHeight: 1.35 }, "Trade YES/NO on views and subscribers. Settled on Solana by an oracle that catches fake views."),
    ),
    h("div", { gap: 10, position: "absolute", left: 64, top: 544, width: 600 }, pill(`${live} live markets`, INK), pill("Built on Solana · pm-AMM", ACCENT, "rgba(31,107,255,0.1)")),
  );
  return render(h("div", { width: 1200, height: 630, background: BG, position: "relative", fontFamily: "Inter" }, imageSide(thumb), panel));
}

const pngCache = new Map<string, { at: number; png: Buffer }>();
export async function cachedOg(key: string, ttlMs: number, make: () => Promise<Buffer>) {
  const c = pngCache.get(key);
  if (c && Date.now() - c.at < ttlMs) return c.png;
  const png = await make();
  pngCache.set(key, { at: Date.now(), png });
  return png;
}

export async function marketOgById(id: number) {
  const r = getMarket(id);
  if (!r) return null;
  const dto = toDTO(r);
  // re-render when the price moves a point or every 10 minutes
  return cachedOg(`m${id}:${Math.round(dto.price * 100)}`, 10 * 60_000, () => marketOg(dto));
}

export const _db = db;
