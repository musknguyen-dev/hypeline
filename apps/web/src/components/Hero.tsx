import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, Clock, Eye, Heart, Repeat2, ThumbsUp, TrendingUp, Users } from "lucide-react";
import { marketPath, reachedTarget } from "@hypeline/shared";
import type { MarketListItem } from "../lib/api";
import { fmtCompact, fmtCount, fmtTarget, fmtDuration, nowSecs } from "../lib/format";
import { ChannelLine, DuelBar, MarketThumb, ProgressBar, useQuestion } from "./market";
import { CountUp, cx } from "./ui";

/** 24 h change and total of the counter a market settles on. */
const d24Of = (m: MarketListItem) => {
  const s = m.stats!;
  return m.type === "channel_subs" || m.type === "x_followers" ? s.d24.subs : m.type === "x_post_likes" ? s.d24.likes : m.type === "x_post_reposts" ? (s.d24.reposts ?? 0) : s.d24.views;
};
const totalOf = (m: MarketListItem) => {
  const s = m.stats!;
  return m.type === "channel_subs" || m.type === "x_followers" ? s.subs : m.type === "x_post_likes" ? s.likes : m.type === "x_post_reposts" ? (s.reposts ?? 0) : s.views;
};

const AUTOPLAY_MS = 7000;

/** Most attractive live markets: featured first, then traded, then fast-growing. */
export function pickFeatured(markets: MarketListItem[], n = 5) {
  // a market that already hit its target is no longer a question: keep it off the banner
  const live = markets.filter((m) => m.status === "live" && !reachedTarget(m));
  const growth = (m: MarketListItem) => (m.stats ? d24Of(m) / Math.max(totalOf(m), 1) : 0);
  return [...live].sort((a, b) => b.volume - a.volume || b.traders - a.traders || growth(b) - growth(a) || b.current - a.current).slice(0, n);
}

export function HeroCarousel({ markets, onTrade }: { markets: MarketListItem[]; onTrade: (m: MarketListItem, side: "yes" | "no") => void }) {
  const { t } = useTranslation();
  const q = useQuestion();
  const slides = useMemo(() => pickFeatured(markets), [markets]);
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const [tick, setTick] = useState(0); // restarts the progress bar
  const touch = useRef<number | null>(null);
  const n = slides.length;
  const go = (k: number) => {
    setI(((k % n) + n) % n);
    setTick((x) => x + 1);
  };

  useEffect(() => {
    if (n < 2 || paused) return;
    const id = setTimeout(() => go(i + 1), AUTOPLAY_MS);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [i, n, paused, tick]);
  useEffect(() => {
    if (i >= n && n) setI(0);
  }, [i, n]);

  if (!n) return null;
  const m = slides[Math.min(i, n - 1)];
  const reached = m.current >= m.threshold;
  const growth = m.stats ? d24Of(m) : 0;
  const left = Math.max(0, m.timeline.closeTs - nowSecs());

  return (
    <section
      className="glass rise relative isolate overflow-hidden rounded-[32px]"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onTouchStart={(e) => (touch.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        if (touch.current === null) return;
        const dx = e.changedTouches[0].clientX - touch.current;
        if (Math.abs(dx) > 40) go(i + (dx < 0 ? 1 : -1));
        touch.current = null;
      }}
      aria-roledescription="carousel"
    >
      {/* ambient colour taken from the thumbnail */}
      {slides.map((s, k) => (
        <div
          key={`bg-${s.id}`}
          aria-hidden
          className="absolute inset-0 -z-10 transition-opacity duration-1000"
          style={{ opacity: k === i ? 1 : 0 }}
        >
          <img src={s.thumbnail} alt="" className="size-full scale-125 object-cover opacity-35 blur-3xl saturate-150 dark:opacity-30" />
        </div>
      ))}

      <div className="relative grid min-h-[300px] md:grid-cols-2">
        {/* image: fills the right side and slides a little under the data panel */}
        <div className="relative order-first h-52 md:absolute md:inset-y-0 md:right-0 md:order-none md:h-auto md:w-[62%]">
          {slides.map((s, k) => (
            <Link
              key={s.id}
              to={marketPath(s)}
              tabIndex={k === i ? 0 : -1}
              aria-hidden={k !== i}
              className="hero-img absolute inset-0 transition-[opacity,transform] duration-[900ms] ease-[cubic-bezier(.22,1,.36,1)]"
              style={{ opacity: k === i ? 1 : 0, transform: k === i ? "scale(1)" : "scale(1.06)", pointerEvents: k === i ? "auto" : "none" }}
            >
              <MarketThumb m={s} />
            </Link>
          ))}
          {/* soft shade so the carousel controls stay readable */}
          <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-black/35 to-transparent" />
        </div>

        {/* the seam: a frosted band whose blur fades out towards the image + a tint that melts into the panel */}
        <div aria-hidden className="hero-seam pointer-events-none absolute inset-y-0 left-[36%] hidden w-[26%] md:block" />
        <div aria-hidden className="hero-tint pointer-events-none absolute inset-0 hidden md:block" />
        <div aria-hidden className="pointer-events-none absolute inset-y-0 left-[38%] hidden w-[24%] md:block">
          <div className="hero-glow absolute inset-0" />
        </div>
        {/* data (left) */}
        <div key={m.id} className="relative z-10 flex flex-col justify-center gap-3 p-5 sm:p-6 md:pr-10">
          <div className="hero-in flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.14em] text-accent" style={{ animationDelay: "0ms" }}>
            <span className="relative flex size-2">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-no opacity-60" />
              <span className="relative inline-flex size-2 rounded-full bg-no" />
            </span>
            {t("home.featured")}
            <span className="text-fg-3">·</span>
            <span className="text-fg-3">{t(`type.${m.type}`)}</span>
          </div>
          <div className="hero-in" style={{ animationDelay: "60ms" }}>
            <ChannelLine m={m} size={20} showSubs={false} />
          </div>
          <Link to={marketPath(m)} className="hero-in group" style={{ animationDelay: "120ms" }}>
            <h1 className="line-clamp-2 max-w-md text-xl font-extrabold leading-tight tracking-tight sm:text-2xl group-hover:underline decoration-2 underline-offset-4">
              {q(m)}
            </h1>
            {m.type === "video_views" && <p className="mt-1 line-clamp-1 text-xs text-fg-2">“{m.title}”</p>}
          </Link>

          <div className="hero-in flex max-w-[340px] items-end gap-4" style={{ animationDelay: "180ms" }}>
            <div>
              <div className="text-4xl font-extrabold leading-none tracking-tight">
                <CountUp value={m.price * 100} format={(v) => `${Math.round(v)}%`} />
              </div>
              <div className="mt-1 text-xs font-semibold text-fg-3">{t("card.chance")}</div>
            </div>
            <div className="min-w-0 flex-1 pb-1">
              {m.type === "video_duel" ? (
                <DuelBar m={m} size="sm" />
              ) : (
                <>
                  <div className="mb-1.5 flex items-baseline justify-between text-xs">
                    <span className="font-semibold tabular">
                      {fmtCount(m.current, m.threshold)} <span className="font-normal text-fg-3">/ {fmtTarget(m.threshold)}</span>
                    </span>
                    <span className={cx("font-bold tabular", reached ? "text-yes" : "text-accent")}>{Math.round((m.current / m.threshold) * 100)}%</span>
                  </div>
                  <ProgressBar current={m.current} target={m.threshold} start={m.startValue} />
                </>
              )}
            </div>
          </div>

          <div className="hero-in flex flex-wrap items-center gap-1.5" style={{ animationDelay: "240ms" }}>
            {m.x?.kind === "x_post" ? (
              <>
                <HeroStat icon={<Heart className="size-3.5" />} label={t("x.stat.likes")} value={fmtCompact(m.stats?.likes ?? 0)} />
                <HeroStat icon={<Repeat2 className="size-3.5" />} label={t("x.stat.reposts")} value={fmtCompact(m.stats?.reposts ?? 0)} />
              </>
            ) : m.x ? (
              <HeroStat icon={<Users className="size-3.5" />} label={t("x.stat.followers")} value={fmtCompact(m.current)} />
            ) : m.type !== "channel_subs" ? (
              <>
                <HeroStat icon={<Eye className="size-3.5" />} label={t("stats.views")} value={fmtCompact(m.stats?.views ?? m.current)} />
                <HeroStat icon={<ThumbsUp className="size-3.5" />} label={t("stats.likes")} value={fmtCompact(m.stats?.likes ?? 0)} />
              </>
            ) : (
              <>
                <HeroStat icon={<Users className="size-3.5" />} label={t("stats.subs")} value={fmtCompact(m.current)} />
                <HeroStat icon={<Eye className="size-3.5" />} label={t("stats.views")} value={fmtCompact(m.stats?.views ?? 0)} />
              </>
            )}
            {growth > 0 ? (
              <HeroStat icon={<TrendingUp className="size-3.5" />} label="24h" value={`+${fmtCompact(growth)}`} tone="yes" />
            ) : (
              <HeroStat icon={<Clock className="size-3.5" />} label={t("home.closesIn")} value={fmtDuration(left)} />
            )}
          </div>

          <div className="hero-in flex flex-wrap items-center gap-2" style={{ animationDelay: "300ms" }}>
            <button onClick={() => onTrade(m, "yes")} className="lg lg-yes h-9 rounded-full px-4 text-[13px] font-bold">
              {t("trade.buy")} {t("card.yes")} {(m.price * 100).toFixed(0)}¢
            </button>
            <button onClick={() => onTrade(m, "no")} className="lg lg-no h-9 rounded-full px-4 text-[13px] font-bold">
              {t("trade.buy")} {t("card.no")} {((1 - m.price) * 100).toFixed(0)}¢
            </button>
          </div>
        </div>
      </div>

      {/* controls */}
      {n > 1 && (
        <div className="absolute right-3 top-3 z-20 flex items-center gap-2 md:bottom-5 md:right-5 md:top-auto">
          <div className="flex items-center gap-1.5 rounded-full bg-black/35 px-2.5 py-2 ring-1 ring-white/20 backdrop-blur-md">
            {slides.map((s, k) => (
              <button
                key={s.id}
                onClick={() => go(k)}
                aria-label={`${k + 1} / ${n}`}
                className={cx("relative h-1.5 overflow-hidden rounded-full bg-white/35 transition-all duration-500", k === i ? "w-8" : "w-1.5 hover:bg-white/60")}
              >
                {k === i && (
                  <span
                    key={tick}
                    className="absolute inset-y-0 left-0 rounded-full bg-white"
                    style={{ animation: paused ? "none" : `hero-progress ${AUTOPLAY_MS}ms linear forwards`, width: paused ? "100%" : undefined }}
                  />
                )}
              </button>
            ))}
          </div>
          <button onClick={() => go(i - 1)} aria-label="Previous" className="grid size-9 place-items-center rounded-full bg-black/35 text-white ring-1 ring-white/20 backdrop-blur-md transition hover:bg-black/55">
            <ChevronLeft className="size-4" />
          </button>
          <button onClick={() => go(i + 1)} aria-label="Next" className="grid size-9 place-items-center rounded-full bg-black/35 text-white ring-1 ring-white/20 backdrop-blur-md transition hover:bg-black/55">
            <ChevronRight className="size-4" />
          </button>
        </div>
      )}
    </section>
  );
}

/** Compact pill: icon · value, label on hover. */
function HeroStat({ icon, label, value, tone }: { icon: React.ReactNode; label: string; value: string; tone?: "yes" }) {
  return (
    <span
      title={label}
      className={cx(
        "inline-flex items-center gap-1.5 rounded-full bg-surface-2 px-2.5 py-1 text-xs ring-1 ring-inset ring-line backdrop-blur",
        tone === "yes" ? "text-yes" : "text-fg-3",
      )}
    >
      {icon}
      <span className={cx("font-bold tabular", tone === "yes" ? "text-yes" : "text-fg")}>{value}</span>
      <span className="hidden text-[11px] font-medium lg:inline">{label}</span>
    </span>
  );
}
