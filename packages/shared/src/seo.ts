/** URL slug from a video / channel title: ASCII, lowercase, hyphenated, ≤ 70 chars. */
export function slugify(input: string): string {
  const s = input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!s) return "market";
  return s.length > 70 ? s.slice(0, 70).replace(/-[^-]*$/, "") || s.slice(0, 70) : s;
}

export function marketPath(m: { id: number; title: string; channelTitle?: string; type?: string }) {
  return `/market/${m.id}/${slugify(m.title || m.channelTitle || "market")}`;
}

const compact = (n: number) => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);

/** English SEO copy for a market (crawlers mostly index the default language). */
export function marketSeo(m: {
  type: string;
  title: string;
  channelTitle: string;
  threshold: number;
  current: number;
  price: number;
  timeline: { deadlineTs: number };
  versus?: { title: string; channelTitle: string } | null;
  x?: { handle: string } | null;
}) {
  const date = new Date(m.timeline.deadlineTs * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const pct = Math.round(m.price * 100);
  let title: string;
  let description: string;
  if (m.type === "video_duel" && m.versus) {
    title = `${m.channelTitle} vs ${m.versus.channelTitle} – Which video gets more views by ${date}? | Hypeline`;
    description = `Head-to-head prediction market: “${m.title}” vs “${m.versus.title}”. YES if the first video has more YouTube views on ${date}. Market chance ${pct}%. Live stats, anti-fake-view oracle, trade on Solana.`;
  } else if (m.type.startsWith("x_post_")) {
    const metric = m.type === "x_post_likes" ? "likes" : m.type === "x_post_reposts" ? "reposts" : "views";
    const who = m.x?.handle ? `@${m.x.handle}` : m.channelTitle;
    const text = m.title.replace(/\s+/g, " ").trim();
    const short = text.length > 60 ? `${text.slice(0, 57)}…` : text;
    title = `${who} post – ${compact(m.threshold)} ${metric} on X by ${date}? | Hypeline`;
    description = `Prediction market on an X post by ${who}: “${short}”. ${compact(m.current)} ${metric} now, target ${compact(m.threshold)} by ${date}. Market chance ${pct}%. Two-source X oracle (FxTwitter + syndication), anti-bot checks, trade on Solana.`;
  } else if (m.type === "x_followers") {
    const who = m.x?.handle ? `@${m.x.handle}` : m.channelTitle;
    title = `${m.channelTitle} (${who}) – ${compact(m.threshold)} followers on X by ${date}? | Hypeline`;
    description = `Prediction market on X account ${who}: ${compact(m.current)} followers now, target ${compact(m.threshold)} by ${date}. Market chance ${pct}%. Live X oracle with follower-spike and purge checks, trade on Solana.`;
  } else if (m.type === "channel_views") {
    title = `${m.channelTitle} – ${compact(m.threshold)} total views by ${date}? | Hypeline`;
    description = `Prediction market on YouTube channel ${m.channelTitle}: ${compact(m.current)} lifetime views now, target ${compact(m.threshold)} by ${date}. Market chance ${pct}%. Live stats, anti-fake-view oracle, trade on Solana.`;
  } else if (m.type === "video_views") {
    title = `${m.title} – Will it hit ${compact(m.threshold)} views by ${date}? | Hypeline`;
    description = `Prediction market on “${m.title}” by ${m.channelTitle}: ${compact(m.current)} views now, target ${compact(m.threshold)} views by ${date}. Market chance ${pct}%. Live YouTube stats, anti-fake-view oracle, trade YES/NO on Solana.`;
  } else {
    title = `${m.channelTitle} – ${compact(m.threshold)} subscribers by ${date}? | Hypeline`;
    description = `Prediction market on YouTube channel ${m.channelTitle}: ${compact(m.current)} subscribers now, target ${compact(m.threshold)} by ${date}. Market chance ${pct}%. Live stats, anti-fake-subscriber oracle, trade on Solana.`;
  }
  return { title: title.slice(0, 120), description: description.slice(0, 300) };
}

/** schema.org description of a market page (WebPage about a YouTube video / channel). */
export function marketJsonLd(
  m: { id: number; type: string; title: string; channelTitle: string; channelId: string; targetId: string; thumbnail: string; threshold: number; current: number; x?: { handle: string; url: string } | null },
  pageUrl: string,
  seo: { title: string; description: string },
) {
  const isVideo = m.type === "video_views" || m.type === "video_duel";
  const xProfile = m.x ? `https://x.com/${m.x.handle}` : "";
  const about = m.x
    ? m.type === "x_followers"
      ? { "@type": "ProfilePage", name: m.channelTitle, url: xProfile }
      : {
          "@type": "SocialMediaPosting",
          headline: m.title.slice(0, 110),
          url: m.x.url,
          image: m.thumbnail,
          author: { "@type": "Person", name: m.channelTitle, url: xProfile },
        }
    : isVideo
      ? {
          "@type": "CreativeWork",
          name: m.title,
          url: `https://www.youtube.com/watch?v=${m.targetId}`,
          image: m.thumbnail,
          author: { "@type": "Person", name: m.channelTitle, url: `https://www.youtube.com/channel/${m.channelId}` },
          interactionStatistic: { "@type": "InteractionCounter", interactionType: "https://schema.org/WatchAction", userInteractionCount: m.current },
        }
      : { "@type": "Organization", name: m.channelTitle, url: `https://www.youtube.com/channel/${m.channelId}` };
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebPage",
        "@id": pageUrl,
        url: pageUrl,
        name: seo.title,
        description: seo.description,
        primaryImageOfPage: m.thumbnail,
        isPartOf: { "@type": "WebSite", name: "Hypeline", url: new URL("/", pageUrl).toString() },
        about,
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Markets", item: new URL("/", pageUrl).toString() },
          { "@type": "ListItem", position: 2, name: isVideo ? m.title : m.channelTitle, item: pageUrl },
        ],
      },
    ],
  };
}
