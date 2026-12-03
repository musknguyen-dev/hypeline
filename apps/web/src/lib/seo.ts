import { useEffect } from "react";

export const SITE_NAME = "Hypeline";
export const DEFAULT_TITLE = "Hypeline · Predict the next breakout creator";
export const DEFAULT_DESCRIPTION =
  "Prediction markets on YouTube creators. Will this video hit 1M views? Will this channel reach 100K subscribers? Trade it on Solana, settled by a transparent anti-fake-views oracle.";

function setMeta(attr: "name" | "property", key: string, content: string) {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.content = content;
}

function setLink(rel: string, href: string) {
  let el = document.head.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!el) {
    el = document.createElement("link");
    el.rel = rel;
    document.head.appendChild(el);
  }
  el.href = href;
}

/**
 * Per-page SEO for the SPA: <title>, description, canonical, Open Graph,
 * Twitter card and JSON-LD. The production server injects the same tags into
 * the first HTML response so crawlers that don't run JS see them too.
 */
export function useSeo(p: { title?: string; description?: string; image?: string; path?: string; jsonLd?: object | null; noindex?: boolean }) {
  const key = JSON.stringify(p);
  useEffect(() => {
    const title = p.title ?? DEFAULT_TITLE;
    const description = p.description ?? DEFAULT_DESCRIPTION;
    const url = new URL(p.path ?? window.location.pathname, window.location.origin).toString();
    const image = p.image ? new URL(p.image, window.location.origin).toString() : new URL("/og/default.png", window.location.origin).toString();
    document.title = title;
    setMeta("name", "description", description);
    setMeta("name", "robots", p.noindex ? "noindex, nofollow" : "index, follow, max-image-preview:large");
    setLink("canonical", url);
    setMeta("property", "og:site_name", SITE_NAME);
    setMeta("property", "og:type", "website");
    setMeta("property", "og:title", title);
    setMeta("property", "og:description", description);
    setMeta("property", "og:url", url);
    setMeta("property", "og:image", image);
    setMeta("name", "twitter:card", "summary_large_image");
    setMeta("name", "twitter:title", title);
    setMeta("name", "twitter:description", description);
    setMeta("name", "twitter:image", image);
    let ld = document.getElementById("ld-json") as HTMLScriptElement | null;
    if (p.jsonLd) {
      if (!ld) {
        ld = document.createElement("script");
        ld.type = "application/ld+json";
        ld.id = "ld-json";
        document.head.appendChild(ld);
      }
      ld.textContent = JSON.stringify(p.jsonLd);
    } else ld?.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}
