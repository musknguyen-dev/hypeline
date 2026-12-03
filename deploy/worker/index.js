/**
 * hypeline.stevenguyenbt.dev: Cloudflare in front of the Hypeline backend on
 * Railway. Every request is proxied to BACKEND_URL (the Node server serves the
 * API, the SEO-rendered pages, OG images and the web build). Hashed build
 * assets are immutable, so the edge caches them; everything else passes
 * through untouched (cookies, auth, live data).
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const backend = new URL(env.BACKEND_URL);
    const target = new URL(url.pathname + url.search, backend);

    const headers = new Headers(request.headers);
    headers.set("x-forwarded-host", url.host);
    headers.set("x-forwarded-proto", url.protocol.replace(":", ""));
    const ip = request.headers.get("cf-connecting-ip");
    if (ip) headers.set("x-forwarded-for", ip);

    const immutable = request.method === "GET" && url.pathname.startsWith("/assets/");
    const res = await fetch(target, {
      method: request.method,
      headers,
      body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body,
      redirect: "manual",
      cf: immutable ? { cacheEverything: true, cacheTtl: 31_536_000 } : { cacheTtl: 0 },
    });

    const out = new Response(res.body, res);
    if (immutable && res.ok) out.headers.set("cache-control", "public, max-age=31536000, immutable");
    // pages must never be kept by the browser: after a deploy they point at new hashed assets
    else if ((out.headers.get("content-type") ?? "").includes("text/html")) out.headers.set("cache-control", "no-cache");
    else {
      // the zone's "Browser Cache TTL" would stretch a short public max-age (live market data) to hours;
      // Cloudflare leaves private / no-store responses alone, so keep the backend's TTL but mark it private
      const cc = res.headers.get("cache-control");
      out.headers.set("cache-control", cc ? (cc.includes("public") ? cc.replace("public", "private") : cc.includes("private") || cc.includes("no-") ? cc : `private, ${cc}`) : "no-store");
    }
    // redirects from the backend must point back at this domain
    const loc = out.headers.get("location");
    if (loc && loc.startsWith(backend.origin)) out.headers.set("location", loc.replace(backend.origin, url.origin));
    return out;
  },
};
