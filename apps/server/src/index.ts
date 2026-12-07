import fs from "node:fs";
import path from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { compress } from "hono/compress";
import { etag } from "hono/etag";
import { env, mockMode } from "./env";
import { api } from "./routes";
import { startClob } from "./clob/routes";
import { startKeeper } from "./keeper";
import { seedXShowcase } from "./x-showcase";
import { renderPage, robotsTxt, sitemapXml } from "./seo";
import { cachedOg, defaultOg, marketOgById } from "./og";

const app = new Hono();

app.use("/api/*", compress());
app.use("/api/markets*", etag({ weak: true }));
app.use("/api/*", cors({ origin: (o) => o ?? env.webOrigin, credentials: true }));
app.route("/api", api);

app.get("/sitemap.xml", (c) => {
  c.header("content-type", "application/xml; charset=utf-8");
  c.header("cache-control", "public, max-age=600");
  return c.body(sitemapXml());
});
app.get("/robots.txt", (c) => c.text(robotsTxt()));

// Open Graph images (link previews), styled like the hero banner
app.get("/og/default.png", async (c) => {
  const png = await cachedOg("default", 10 * 60_000, defaultOg);
  c.header("content-type", "image/png");
  c.header("cache-control", "public, max-age=600");
  return c.body(new Uint8Array(png));
});
app.get("/og/market/:file", async (c) => {
  const id = Number(c.req.param("file").replace(/\.png$/, ""));
  const png = Number.isFinite(id) ? await marketOgById(id) : null;
  if (!png) return c.notFound();
  c.header("content-type", "image/png");
  c.header("cache-control", "public, max-age=600");
  return c.body(new Uint8Array(png));
});

// production: serve the built web app; HTML pages get server-side SEO tags
if (fs.existsSync(env.webDist)) {
  const rel = path.relative(process.cwd(), env.webDist).replace(/\\/g, "/");
  app.use("/assets/*", serveStatic({ root: rel }));
  app.use("/*", async (c, next) => {
    if (path.extname(c.req.path)) return serveStatic({ root: rel })(c, next);
    return next();
  });
  app.get("*", (c) => c.html(renderPage(c.req.path)));
}

serve({ fetch: app.fetch, port: env.port }, (info) => {
  console.log(`[server] http://localhost:${info.port}  (${mockMode ? "YouTube public feeds (no API key) + simulation" : "YouTube Data API"})`);
  startKeeper();
  void startClob();
  // the live deployment (keeper on) lists the one-time X showcase markets
  if (env.keeperEnabled) void seedXShowcase().catch((e) => console.error("[x-showcase]", e));
});
