import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, ChevronUp, Layers, Plus, Sparkles } from "lucide-react";
import { marketPath, type MarketDTO } from "@hypeline/shared";
import { api, type MarketListItem } from "../lib/api";
import { fmtCompact, fmtDate, fmtMoney } from "../lib/format";
import { MarketThumb, StatusBadge, useMetricLabel, useQuestion } from "./market";
import { Card, cx, Skeleton } from "./ui";

/** Collapsed lists show this many; expanding reveals STEP more each time the end scrolls into view. */
const TOP = 3;
const STEP = 10;
/** Above this many, "show all" opens the search page instead of a long inline list. */
const INLINE_MAX = 20;

/** Reveal `items` STEP at a time while a sentinel at the end of the list is on screen. */
function useProgressive<T>(items: T[], open: boolean) {
  const [count, setCount] = useState(STEP);
  const sentinel = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) setCount(STEP);
  }, [open]);
  useEffect(() => {
    const el = sentinel.current;
    if (!open || !el || count >= items.length) return;
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) setCount((c) => Math.min(c + STEP, items.length));
      },
      { rootMargin: "120px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [open, count, items.length]);
  return { shown: open ? items.slice(0, count) : items.slice(0, TOP), sentinel, more: open && count < items.length };
}

const youtubeUrl = (m: MarketDTO) =>
  m.type === "video_views" || m.type === "video_duel" ? `https://www.youtube.com/watch?v=${m.targetId}` : `https://www.youtube.com/channel/${m.channelId}`;

function ListFooter({ total, open, setOpen, searchHref }: { total: number; open: boolean; setOpen: (v: boolean) => void; searchHref: string }) {
  const { t } = useTranslation();
  if (total <= TOP) return null;
  const cls = "mt-2 flex w-full items-center justify-center gap-1 rounded-xl py-2 text-sm font-semibold text-accent transition hover:bg-accent-soft";
  if (!open && total > INLINE_MAX)
    return (
      <Link to={searchHref} className={cls}>
        {t("groups.viewAll", { n: total })}
        <ChevronRight className="size-4" />
      </Link>
    );
  return (
    <button onClick={() => setOpen(!open)} className={cls}>
      {open ? t("groups.showLess") : t("groups.showAll", { n: total })}
      {open ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
    </button>
  );
}

// ---------------------------------------------------------------- outcomes

/**
 * Every milestone (or deadline) other traders listed on the same question, like
 * the options of a multi-choice market. Best (live, most traded) first.
 */
export function OutcomesCard({ m }: { m: MarketDTO }) {
  const { t } = useTranslation();
  const metricLabel = useMetricLabel();
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ["outcomes", m.id],
    queryFn: () => api<{ items: MarketListItem[]; total: number }>(`/markets/${m.id}/outcomes`),
    refetchInterval: () => (document.visibilityState === "visible" ? 30_000 : false),
  });
  const items = q.data?.items ?? [];
  const { shown, sentinel, more } = useProgressive(items, open);
  const duel = m.type === "video_duel";
  const createHref = `/create?type=${m.type}&u=${encodeURIComponent(youtubeUrl(m))}${m.versus ? `&v=${encodeURIComponent(`https://www.youtube.com/watch?v=${m.versus.targetId}`)}` : ""}`;
  const searchHref = `/search?q=${encodeURIComponent(m.targetId)}&label=${encodeURIComponent(duel ? `${m.channelTitle} vs ${m.versus?.channelTitle ?? ""}` : m.type === "video_views" ? m.title : m.channelTitle)}&tab=markets`;

  return (
    <Card className="rise p-4 sm:p-5">
      <div className="mb-3 flex items-center gap-2">
        <Layers className="size-4 text-accent" />
        <h2 className="text-sm font-bold">{duel ? t("groups.deadlinesTitle") : t("groups.outcomesTitle")}</h2>
        {q.data && <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-bold text-fg-3">{q.data.total}</span>}
        <Link to={createHref} className="ml-auto inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold text-fg-2 ring-1 ring-inset ring-line transition hover:bg-surface-2 hover:text-fg">
          <Plus className="size-3.5" />
          {duel ? t("groups.addDeadline") : t("groups.addMilestone")}
        </Link>
      </div>

      {q.isLoading ? (
        <div className="space-y-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-12" />
          ))}
        </div>
      ) : items.length <= 1 ? (
        <p className="rounded-xl bg-surface-2 px-3 py-2.5 text-xs text-fg-3">{duel ? t("groups.onlyDeadline") : t("groups.onlyOne")}</p>
      ) : (
        <>
          <div className="divide-y divide-line overflow-hidden rounded-2xl ring-1 ring-inset ring-line">
            {shown.map((o, i) => {
              const self = o.id === m.id;
              const label = duel ? t("groups.byDate", { date: fmtDate(o.timeline.deadlineTs, false) }) : `≥ ${fmtCompact(o.threshold)} ${metricLabel(o.type)}`;
              return (
                <Link
                  key={o.id}
                  to={marketPath(o)}
                  style={{ animationDelay: `${Math.min(i % STEP, 9) * 35}ms` }}
                  className={cx("rise flex items-center gap-3 px-3 py-2.5 transition hover:bg-surface-2", self && "bg-accent-soft/60")}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-bold tabular">{label}</span>
                      {self && <span className="shrink-0 rounded-full bg-accent px-1.5 py-px text-[10px] font-bold text-white">{t("groups.viewing")}</span>}
                    </div>
                    <div className="truncate text-[11px] text-fg-3">
                      {duel ? "" : `${t("groups.by", { date: fmtDate(o.timeline.deadlineTs, false) })} · `}
                      {t("card.vol", { v: fmtMoney(o.volume) })}
                    </div>
                  </div>
                  <div className="hidden w-24 sm:block">
                    <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
                      <div className="h-full rounded-full bg-gradient-to-r from-accent to-accent-2" style={{ width: `${Math.round(o.price * 100)}%` }} />
                    </div>
                  </div>
                  <span className="w-11 shrink-0 text-right text-base font-extrabold tabular">{Math.round(o.price * 100)}%</span>
                  {o.status === "live" ? (
                    <span className="flex shrink-0 gap-1">
                      <span className="lg lg-yes rounded-full px-2.5 py-1 text-xs font-bold">{t("card.yes")} {(o.price * 100).toFixed(0)}¢</span>
                      <span className="lg lg-no hidden rounded-full px-2.5 py-1 text-xs font-bold sm:inline">{t("card.no")} {((1 - o.price) * 100).toFixed(0)}¢</span>
                    </span>
                  ) : (
                    <span className="shrink-0">
                      <StatusBadge status={o.status} outcome={o.outcome} />
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
          {more && <div ref={sentinel} className="mt-2 h-10 animate-pulse rounded-xl bg-surface-2" />}
          <ListFooter total={items.length} open={open} setOpen={setOpen} searchHref={searchHref} />
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- related

/** Other markets on the same creator(s), best first. */
export function RelatedMarkets({ m }: { m: MarketDTO }) {
  const { t } = useTranslation();
  const question = useQuestion();
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ["related", m.id],
    queryFn: () => api<{ items: MarketListItem[]; total: number }>(`/markets/${m.id}/related`),
    staleTime: 30_000,
  });
  const items = q.data?.items ?? [];
  const { shown, sentinel, more } = useProgressive(items, open);
  if (!q.data || !items.length) return null;
  const searchHref = `/search?q=${encodeURIComponent(m.channelId)}&label=${encodeURIComponent(m.channelTitle)}&tab=markets`;
  return (
    <Card className="p-4 sm:p-5">
      <div className="mb-3 flex items-center gap-2">
        <Sparkles className="size-4 text-accent" />
        <h2 className="min-w-0 truncate text-sm font-bold">{m.versus ? t("groups.relatedDuel", { a: m.channelTitle.trim(), b: m.versus.channelTitle.trim() }) : t("groups.relatedTitle", { name: m.channelTitle.trim() })}</h2>
        <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-bold text-fg-3">{q.data.total}</span>
      </div>
      <div className="space-y-1.5">
        {shown.map((r, i) => (
          <Link
            key={r.id}
            to={marketPath(r)}
            style={{ animationDelay: `${Math.min(i % STEP, 9) * 35}ms` }}
            className="rise flex items-center gap-3 rounded-2xl p-1.5 transition hover:bg-surface-2"
          >
            <div className="relative aspect-video w-24 shrink-0 overflow-hidden rounded-xl bg-surface-2">
              <MarketThumb m={r} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="line-clamp-2 text-sm font-semibold leading-snug">{question(r)}</div>
              <div className="mt-0.5 truncate text-[11px] text-fg-3">
                {t(`type.${r.type}`)} · {t("card.vol", { v: fmtMoney(r.volume) })}
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div className="text-base font-extrabold tabular">{Math.round(r.price * 100)}%</div>
              {r.status !== "live" && <StatusBadge status={r.status} outcome={r.outcome} />}
            </div>
          </Link>
        ))}
      </div>
      {more && <div ref={sentinel} className="mt-2 h-10 animate-pulse rounded-xl bg-surface-2" />}
      <ListFooter total={items.length} open={open} setOpen={setOpen} searchHref={searchHref} />
    </Card>
  );
}
