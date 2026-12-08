import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Bookmark, Eye, Gauge, Heart, MessageCircle, Repeat2, ThumbsUp, TrendingDown, TrendingUp, Users, Zap } from "lucide-react";
import type { MarketType, Snapshot, TargetStats } from "@hypeline/shared";
import { fmtCompact, fmtTarget, fmtDuration, fmtInt, nowSecs } from "../lib/format";
import { PolyChart } from "./PolyChart";
import { CountUp, cx } from "./ui";

type Range = "1h" | "6h" | "1d" | "1w" | "all";
const RANGE_SECS: Record<Range, number> = { "1h": 3600, "6h": 6 * 3600, "1d": 86_400, "1w": 7 * 86_400, all: Infinity };

/** Pill tabs with a sliding highlight. */
export function SlideTabs<T extends string>({ value, onChange, items, size = "sm" }: { value: T; onChange: (v: T) => void; items: { value: T; label: ReactNode }[]; size?: "sm" | "md" }) {
  const idx = Math.max(0, items.findIndex((i) => i.value === value));
  return (
    <div role="tablist" className="relative inline-grid rounded-full bg-surface-2 p-1 ring-1 ring-inset ring-line" style={{ gridTemplateColumns: `repeat(${items.length}, 1fr)` }}>
      <span
        aria-hidden
        className="absolute inset-y-1 rounded-full bg-surface-solid shadow-[0_2px_10px_-2px_rgba(15,23,42,.25)] ring-1 ring-line transition-transform duration-300 ease-[cubic-bezier(.22,1,.36,1)]"
        style={{ width: `calc((100% - 8px) / ${items.length})`, left: 4, transform: `translateX(${idx * 100}%)` }}
      />
      {items.map((i) => (
        <button
          key={i.value}
          role="tab"
          aria-selected={value === i.value}
          onClick={() => onChange(i.value)}
          className={cx(
            "relative z-10 whitespace-nowrap rounded-full font-semibold transition-colors",
            size === "sm" ? "px-2.5 py-1 text-xs" : "px-3.5 py-1.5 text-sm",
            value === i.value ? "text-fg" : "text-fg-3 hover:text-fg",
          )}
        >
          {i.label}
        </button>
      ))}
    </div>
  );
}

function useRange() {
  const { t } = useTranslation();
  const [range, setRange] = useState<Range>("all");
  const tabs = (Object.keys(RANGE_SECS) as Range[]).map((r) => ({ value: r, label: t(`detail.range.${r}`) }));
  return { range, setRange, tabs };
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** YES / NO probability over time, Polymarket style. */
export function ChanceChart({ history, current, createdTs }: { history: { ts: number; price: number }[]; current: number; createdTs: number }) {
  const { t } = useTranslation();
  const { range, setRange, tabs } = useRange();
  const now = nowSecs();
  const { yes, no, from } = useMemo(() => {
    const pts = [...history.map((h) => ({ ts: h.ts, v: h.price })), { ts: now, v: current }];
    const from = range === "all" ? Math.min(createdTs, pts[0].ts) : now - RANGE_SECS[range];
    const inRange = pts.filter((p) => p.ts >= from);
    const before = pts.filter((p) => p.ts < from).pop();
    const yes = before ? [{ ts: from, v: before.v }, ...inRange] : inRange;
    return { yes, no: yes.map((p) => ({ ts: p.ts, v: 1 - p.v })), from };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [history, current, range, createdTs, Math.floor(now / 30)]);
  const first = yes[0]?.v ?? current;
  const delta = current - first;
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2">
        <Legend color="var(--yes)" label={t("trade.yes")} value={<CountUp value={current * 100} format={(n) => `${n.toFixed(1)}%`} />} />
        <Legend color="var(--no)" label={t("trade.no")} value={<CountUp value={(1 - current) * 100} format={(n) => `${n.toFixed(1)}%`} />} />
        {Math.abs(delta) >= 0.001 && (
          <span className={cx("inline-flex items-center gap-1 text-xs font-bold", delta > 0 ? "text-yes" : "text-no")}>
            {delta > 0 ? <TrendingUp className="size-3.5" /> : <TrendingDown className="size-3.5" />}
            {(Math.abs(delta) * 100).toFixed(1)} pts · {t(`detail.range.${range}`)}
          </span>
        )}
      </div>
      <PolyChart
        step
        animateKey={range}
        yDomain={[0, 1]}
        yTicks={[0, 0.25, 0.5, 0.75, 1]}
        yFormat={pct}
        xDomain={[from, now]}
        series={[
          { key: "yes", label: t("trade.yes"), color: "var(--yes)", points: yes, area: true },
          { key: "no", label: t("trade.no"), color: "var(--no)", points: no },
        ]}
      />
      <div className="mt-2 flex justify-end">
        <SlideTabs value={range} onChange={setRange} items={tabs} />
      </div>
    </div>
  );
}

function Legend({ color, label, value }: { color: string; label: string; value: ReactNode }) {
  return (
    <span className="flex items-center gap-2 text-sm">
      <span className="size-2.5 rounded-full" style={{ background: color, boxShadow: `0 0 8px ${color}` }} />
      <span className="font-semibold text-fg-2">{label}</span>
      <span className="text-lg font-extrabold">{value}</span>
    </span>
  );
}

type Metric = "views" | "likes" | "comments" | "subs" | "reposts" | "bookmarks";
const METRIC_COLOR: Record<Metric, string> = { views: "var(--accent)", likes: "#f43f5e", comments: "#f59e0b", subs: "#22c1a5", reposts: "#00ba7c", bookmarks: "#1d9bf0" };
const pickMetric = (s: Snapshot, k: Metric) => (k === "reposts" ? (s.reposts ?? 0) : k === "bookmarks" ? (s.bookmarks ?? 0) : s[k]);
const isXPostType = (t: MarketType) => t === "x_post_likes" || t === "x_post_reposts" || t === "x_post_views";
/** Chart / tile label of a counter: X calls comments "replies" and subscribers "followers". */
const metricKey = (type: MarketType, k: Metric) =>
  type.startsWith("x_") ? (k === "comments" ? "x.stat.comments" : k === "subs" ? "x.stat.followers" : `x.stat.${k}`) : `stats.${k}`;

/** The target's YouTube counts over time, with the market target + deadline. A head-to-head plots both videos. */
export function MetricsChart({
  series,
  versusSeries,
  type,
  threshold,
  deadlineTs,
  createdTs,
}: {
  series: Snapshot[];
  versusSeries?: Snapshot[];
  type: MarketType;
  threshold: number;
  deadlineTs: number;
  createdTs: number;
}) {
  const { t } = useTranslation();
  const { range, setRange, tabs } = useRange();
  const duel = type === "video_duel";
  const main: Metric =
    type === "channel_subs" || type === "x_followers" ? "subs" : type === "x_post_likes" ? "likes" : type === "x_post_reposts" ? "reposts" : "views";
  const candidates: Metric[] = isXPostType(type)
    ? ["likes", "reposts", "views", "comments", "bookmarks"]
    : type === "x_followers"
      ? ["subs"]
      : type === "video_views" || duel
        ? ["views", "likes", "comments"]
        : type === "channel_views"
          ? ["views", "subs"]
          : ["subs", "views"];
  const metrics = candidates.filter((k) => k === main || series.some((s) => pickMetric(s, k) > 0));
  const [metric, setMetric] = useState<Metric>(main);
  const now = nowSecs();
  const from = range === "all" ? (series[0]?.ts ?? createdTs) : now - RANGE_SECS[range];
  const pts = series.filter((s) => s.ts >= from).map((s) => ({ ts: s.ts, v: pickMetric(s, metric) }));
  const ptsB = duel ? (versusSeries ?? []).filter((s) => s.ts >= from).map((s) => ({ ts: s.ts, v: pickMetric(s, metric) })) : [];
  const isMain = metric === main;
  const toDeadline = isMain && range === "all";
  const lastA = pts[pts.length - 1]?.v;
  const lastB = ptsB[ptsB.length - 1]?.v;
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <SlideTabs value={metric} onChange={setMetric} items={metrics.map((m) => ({ value: m, label: t(metricKey(type, m)) }))} />
        {pts.length > 0 &&
          (duel ? (
            <span className="text-sm tabular">
              <span className="font-extrabold text-accent">A {fmtCompact(lastA ?? 0)}</span>
              <span className="px-1.5 text-fg-3">vs</span>
              <span className="font-extrabold text-[#f97316]">B {fmtCompact(lastB ?? 0)}</span>
            </span>
          ) : (
            <span className="text-sm text-fg-2">
              <span className="text-lg font-extrabold text-fg">
                <CountUp value={pts[pts.length - 1].v} format={(n) => fmtInt(n)} />
              </span>{" "}
              {isMain && <span className="text-fg-3">/ {fmtInt(threshold)}</span>}
            </span>
          ))}
      </div>
      {pts.length < 2 ? (
        <div className="grid h-[300px] place-items-center text-sm text-fg-3">{t("stats.collecting")}</div>
      ) : (
        <PolyChart
          animateKey={`${metric}-${range}`}
          yFormat={(v) => fmtCompact(v)}
          xDomain={[from, toDeadline ? Math.max(deadlineTs, now) : now]}
          series={
            duel
              ? [
                  { key: "a", label: `A · ${t(`stats.${metric}`)}`, color: "var(--accent)", points: pts, area: false },
                  { key: "b", label: `B · ${t(`stats.${metric}`)}`, color: "#f97316", points: ptsB, area: false },
                ]
              : [{ key: metric, label: t(metricKey(type, metric)), color: METRIC_COLOR[metric], points: pts, area: true }]
          }
          refY={isMain && !duel ? [{ v: threshold, label: `${t("detail.target")} ${fmtTarget(threshold)}`, color: "var(--yes)" }] : []}
          refX={toDeadline ? [{ ts: deadlineTs, label: t("detail.deadline"), color: "var(--accent-2)" }] : []}
        />
      )}
      <div className="mt-2 flex justify-end">
        <SlideTabs value={range} onChange={setRange} items={tabs} />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ stats panel

function MiniSpark({ values, color }: { values: number[]; color: string }) {
  if (values.length < 2) return <div className="h-5" />;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 100},${30 - ((v - min) / (max - min || 1)) * 28}`).join(" ");
  return (
    <svg viewBox="0 0 100 32" preserveAspectRatio="none" className="h-5 w-full" aria-hidden>
      <polyline points={pts} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" pathLength={1} style={{ strokeDasharray: 1, animation: "draw 1.2s ease both" }} />
    </svg>
  );
}

/** One compact metric cell: label, value with its 24 h change, and a slim sparkline. */
function StatTile({ icon, label, value, delta, hours, color, spark }: { icon: ReactNode; label: string; value: number; delta: number; hours: number; color: string; spark: number[] }) {
  const { t } = useTranslation();
  const rel = value - delta > 0 ? delta / (value - delta) : 0;
  return (
    <div className="min-w-0 px-3 py-2.5" title={delta !== 0 ? t("stats.change", { pct: `${rel >= 0 ? "+" : ""}${(rel * 100).toFixed(1)}%`, h: hours }) : undefined}>
      <div className="flex items-center gap-1.5 text-xs font-semibold text-fg-3">
        <span className="grid size-5 shrink-0 place-items-center rounded-md text-white" style={{ background: color }}>
          {icon}
        </span>
        <span className="truncate">{label}</span>
      </div>
      <div className="mt-1 flex min-w-0 items-baseline gap-1.5">
        <span className="truncate text-lg font-extrabold tracking-tight tabular">
          <CountUp value={value} format={(n) => fmtCompact(n)} />
        </span>
        {delta !== 0 && (
          <span className={cx("inline-flex shrink-0 items-center gap-0.5 text-[11px] font-bold", delta > 0 ? "text-yes" : "text-no")}>
            {delta > 0 ? <TrendingUp className="size-3" /> : <TrendingDown className="size-3" />}
            {delta > 0 ? "+" : "−"}
            {fmtCompact(Math.abs(delta))}
          </span>
        )}
      </div>
      <MiniSpark values={spark} color={color} />
    </div>
  );
}

export function StatsPanel({ stats, series, type, versus, versusSeries }: { stats: TargetStats | null; series: Snapshot[]; type: MarketType; versus?: TargetStats | null; versusSeries?: Snapshot[] }) {
  const { t } = useTranslation();
  if (!stats) return null;
  const tail = series.slice(-30);
  const h = stats.d24.hours || 24;
  const likeRate = stats.views > 0 ? stats.likes / stats.views : 0;
  const commentRate = stats.views > 0 ? stats.comments / stats.views : 0;
  const d24main =
    type === "channel_subs" || type === "x_followers"
      ? stats.d24.subs
      : type === "x_post_likes"
        ? stats.d24.likes
        : type === "x_post_reposts"
          ? (stats.d24.reposts ?? 0)
          : stats.d24.views;
  const perHour = stats.d24.hours > 0 ? d24main / stats.d24.hours : 0;
  const perHourB = versus && versus.d24.hours > 0 ? versus.d24.views / versus.d24.hours : 0;
  const age = nowSecs() - stats.ts;
  const tailB = (versusSeries ?? []).slice(-30);
  type Tile = { k: string; label?: string; icon: ReactNode; value: number; delta: number; color: string; spark?: number[] };
  const tiles: Tile[] = isXPostType(type)
    ? [
        { k: "likes", label: t("x.stat.likes"), icon: <Heart className="size-3" />, value: stats.likes, delta: stats.d24.likes, color: "#f91880" },
        { k: "reposts", label: t("x.stat.reposts"), icon: <Repeat2 className="size-3" />, value: stats.reposts ?? 0, delta: stats.d24.reposts ?? 0, color: "#00ba7c" },
        { k: "views", label: t("x.stat.views"), icon: <Eye className="size-3" />, value: stats.views, delta: stats.d24.views, color: "#3d5afe" },
        { k: "comments", label: t("x.stat.comments"), icon: <MessageCircle className="size-3" />, value: stats.comments, delta: stats.d24.comments, color: "#1d9bf0" },
        { k: "bookmarks", label: t("x.stat.bookmarks"), icon: <Bookmark className="size-3" />, value: stats.bookmarks ?? 0, delta: 0, color: "#7c3aed" },
        { k: "subs", label: t("x.stat.followers"), icon: <Users className="size-3" />, value: stats.subs, delta: stats.d24.subs, color: "#14b8a6" },
      ]
    : type === "x_followers"
    ? [
        { k: "subs", label: t("x.stat.followers"), icon: <Users className="size-3" />, value: stats.subs, delta: stats.d24.subs, color: "#14b8a6" },
        { k: "views", label: t("x.posts"), icon: <MessageCircle className="size-3" />, value: stats.views, delta: stats.d24.views, color: "#1d9bf0" },
      ]
    : type === "video_duel" && versus
      ? [
          { k: "views", label: `A · ${t("stats.views")}`, icon: <Eye className="size-3" />, value: stats.views, delta: stats.d24.views, color: "#3d5afe" },
          { k: "views", label: `B · ${t("stats.views")}`, icon: <Eye className="size-3" />, value: versus.views, delta: versus.d24.views, color: "#f97316", spark: tailB.map((s) => s.views) },
          { k: "likes", label: `A · ${t("stats.likes")}`, icon: <ThumbsUp className="size-3" />, value: stats.likes, delta: stats.d24.likes, color: "#6366f1" },
          { k: "likes", label: `B · ${t("stats.likes")}`, icon: <ThumbsUp className="size-3" />, value: versus.likes, delta: versus.d24.likes, color: "#fb923c", spark: tailB.map((s) => s.likes) },
        ]
      : type === "video_views"
      ? [
          { k: "views", icon: <Eye className="size-3" />, value: stats.views, delta: stats.d24.views, color: "#3d5afe" },
          { k: "likes", icon: <ThumbsUp className="size-3" />, value: stats.likes, delta: stats.d24.likes, color: "#f43f5e" },
          { k: "comments", icon: <MessageCircle className="size-3" />, value: stats.comments, delta: stats.d24.comments, color: "#f59e0b" },
          { k: "subs", icon: <Users className="size-3" />, value: stats.subs, delta: stats.d24.subs, color: "#14b8a6" },
        ]
      : type === "channel_views"
      ? [
          { k: "views", icon: <Eye className="size-3" />, value: stats.views, delta: stats.d24.views, color: "#3d5afe" },
          { k: "subs", icon: <Users className="size-3" />, value: stats.subs, delta: stats.d24.subs, color: "#14b8a6" },
        ]
      : [
          { k: "subs", icon: <Users className="size-3" />, value: stats.subs, delta: stats.d24.subs, color: "#14b8a6" },
          { k: "views", icon: <Eye className="size-3" />, value: stats.views, delta: stats.d24.views, color: "#3d5afe" },
        ];
  // hide counts the data source does not provide (e.g. comments / subs from RSS)
  const shown = tiles.filter((x) => x.value > 0 || x.delta !== 0);
  return (
    <div className="glass rise overflow-hidden rounded-[22px]">
      <div
        className={cx(
          "grid grid-cols-2 divide-line [&>*]:border-line max-sm:[&>*:nth-child(odd)]:border-r max-sm:[&>*:not(:nth-last-child(-n+2))]:border-b",
          // six tiles (X posts) are too narrow in one row of the left column: two rows of three
          shown.length >= 6
            ? "sm:grid-cols-3 sm:[&>*:not(:nth-child(3n))]:border-r sm:[&>*:nth-child(-n+3)]:border-b"
            : "sm:divide-x",
          shown.length >= 6 ? "" : shown.length === 5 ? "sm:grid-cols-5" : shown.length >= 4 ? "sm:grid-cols-4" : shown.length === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2",
        )}
      >
        {shown.map((x, i) => (
          <StatTile key={`${x.k}-${i}`} icon={x.icon} label={x.label ?? t(`stats.${x.k}`)} value={x.value} delta={x.delta} hours={h} color={x.color} spark={x.spark ?? tail.map((s) => pickMetric(s, x.k as Metric))} />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-3 py-2 text-xs">
        {isXPostType(type) && stats.views > 0 && (
          <>
            <Rate icon={<Heart className="size-3" />} label={t("x.engagementRate")} value={`${(((stats.likes + (stats.reposts ?? 0) + stats.comments) / stats.views) * 100).toFixed(2)}%`} />
            <Rate icon={<MessageCircle className="size-3" />} label={t("x.talkRate")} value={`${((stats.comments / Math.max(stats.likes, 1)) * 100).toFixed(1)}%`} />
          </>
        )}
        {(type === "video_views" || type === "video_duel") && stats.comments > 0 && (
          <>
            <Rate icon={<ThumbsUp className="size-3" />} label={t("stats.likeRate")} value={`${(likeRate * 100).toFixed(2)}%`} />
            <Rate icon={<MessageCircle className="size-3" />} label={t("stats.commentRate")} value={`${(commentRate * 100).toFixed(2)}%`} />
          </>
        )}
        <Rate icon={<Zap className="size-3" />} label={type === "video_duel" ? `A ${t("stats.velocity")}` : t("stats.velocity")} value={`${fmtCompact(perHour)}/h`} />
        {type === "video_duel" && versus && <Rate icon={<Zap className="size-3" />} label={`B ${t("stats.velocity")}`} value={`${fmtCompact(perHourB)}/h`} />}
        <Rate icon={<Gauge className="size-3" />} label={t("stats.updated")} value={t("stats.ago", { t: fmtDuration(age) })} />
      </div>
    </div>
  );
}

const Rate = ({ icon, label, value }: { icon: ReactNode; label: string; value: string }) => (
  <span className="flex items-center gap-1.5 text-fg-3">
    {icon}
    {label}
    <span className="font-bold tabular text-fg">{value}</span>
  </span>
);
