/**
 * Server-side SEO for the SPA: crawlers and link unfurlers (Google, X, Discord,
 * Telegram…) get the market's title, description, image, canonical URL and
 * JSON-LD in the first HTML response, plus a sitemap and robots.txt.
 */
import fs from "node:fs";
import path from "node:path";
import { marketJsonLd, marketPath, marketSeo } from "@hypeline/shared";
import { db } from "./db";
import { env } from "./env";
import { getMarket, sourceOf, toDTO } from "./markets";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export const siteOrigin = () => process.env.PUBLIC_URL ?? env.webOrigin;

let template: string | null = null;
function indexHtml() {
  if (!template || process.env.NODE_ENV !== "production") template = fs.readFileSync(path.join(env.webDist, "index.html"), "utf8");
  return template;
}

function tags(p: { title: string; description: string; url: string; image: string; jsonLd?: object; noindex?: boolean }) {
  return [
    `<title>${esc(p.title)}</title>`,
    `<meta name="description" content="${esc(p.description)}" />`,
    `<meta name="robots" content="${p.noindex ? "noindex, nofollow" : "index, follow, max-image-preview:large"}" />`,
    `<link rel="canonical" href="${esc(p.url)}" />`,
    `<meta property="og:site_name" content="Hypeline" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${esc(p.title)}" />`,
    `<meta property="og:description" content="${esc(p.description)}" />`,
    `<meta property="og:url" content="${esc(p.url)}" />`,
    `<meta property="og:image" content="${esc(p.image)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${esc(p.title)}" />`,
    `<meta name="twitter:description" content="${esc(p.description)}" />`,
    `<meta name="twitter:image" content="${esc(p.image)}" />`,
    p.jsonLd ? `<script type="application/ld+json" id="ld-json">${JSON.stringify(p.jsonLd).replace(/</g, "\\u003c")}</script>` : "",
  ].join("\n    ");
}

/** index.html with page-specific tags (replaces the default <title> + description). */
export function renderPage(urlPath: string): string {
  let html = indexHtml();
  const origin = siteOrigin();
  const m = /^\/market\/(\d+)(?:\/|$)/.exec(urlPath);
  if (!m) return html;
  const row = getMarket(Number(m[1]));
  if (!row || row.status === "rejected") return html;
  const dto = toDTO(row);
  const seo = marketSeo(dto);
  const url = origin + marketPath(dto);
  // branded 1200×630 card (hero-banner style) instead of the raw thumbnail
  const image = `${origin}/og/market/${dto.id}.png`;
  html = html
    .replace(/<title>[\s\S]*?<\/title>/, "")
    .replace(/<meta name="description"[^>]*>/, "")
    .replace(
      "</head>",
      `    ${tags({ ...seo, url, image, jsonLd: marketJsonLd(dto, url, seo), noindex: sourceOf(row.target_id) === "simulation" })}\n  </head>`,
    );
  return html;
}

export function sitemapXml(): string {
  const origin = siteOrigin();
  const rows = db
    .prepare("SELECT * FROM markets WHERE status != 'rejected' AND substr(target_id, 1, 5) != 'demo_' ORDER BY id DESC LIMIT 5000")
    .all() as unknown as Parameters<typeof toDTO>[0][];
  const urls = [
    { loc: `${origin}/`, changefreq: "hourly", priority: "1.0", lastmod: null as string | null },
    { loc: `${origin}/how-it-works`, changefreq: "weekly", priority: "0.6", lastmod: null },
    { loc: `${origin}/leaderboard`, changefreq: "daily", priority: "0.5", lastmod: null },
    ...rows.map((r) => {
      const dto = toDTO(r);
      return {
        loc: origin + marketPath(dto),
        changefreq: r.status === "resolved" ? "monthly" : "hourly",
        priority: r.status === "live" ? "0.9" : "0.6",
        lastmod: new Date((dto.stats?.ts ?? r.created_ts) * 1000).toISOString(),
      };
    }),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls
  .map(
    (u) =>
      `  <url><loc>${esc(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ""}<changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority></url>`,
  )
  .join("\n")}
</urlset>
`;
}

export function robotsTxt(): string {
  return `User-agent: *
Allow: /
Disallow: /api/
Disallow: /search
Disallow: /portfolio
Disallow: /create

Sitemap: ${siteOrigin()}/sitemap.xml
`;
}
