import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Ban, CheckCircle2, Clock, Eye, FlaskConical, Gavel, Layers, Loader2, Lock, RotateCcw, ScanSearch, ShieldAlert, ShieldCheck, Users } from "lucide-react";
import { marketPath, type IntegrityLevel, type MarketDTO, type MarketStatus } from "@hypeline/shared";
import { Avatar, Badge, cx, Thumb, useNow, VerifiedSeal, WalletAvatar } from "./ui";
import { fmtCompact, fmtCount, fmtTarget, fmtDate, fmtDuration, fmtMoney, fmtPct, shortAddr } from "../lib/format";
import { useConfig, type MarketListItem } from "../lib/api";
import { XLogo, XThumb, XVerified } from "./x";

export function useQuestion() {
  const { t } = useTranslation();
  return (m: Pick<MarketDTO, "type" | "threshold" | "timeline" | "channelTitle"> & { versus?: { channelTitle: string } | null }) =>
    t(`question.${m.type}`, {
      target: fmtTarget(m.threshold),
      date: fmtDate(m.timeline.deadlineTs, false),
      channel: m.channelTitle.trim(),
      versus: (m.versus?.channelTitle ?? "").trim(),
    });
}

/** Counter label for a market type ("views", "subscribers"). */
export function useMetricLabel() {
  const { t } = useTranslation();
  return (type: MarketDTO["type"]) =>
    type === "channel_subs"
      ? t("card.subs")
      : type === "x_post_likes"
        ? t("x.stat.likes").toLowerCase()
        : type === "x_post_reposts"
          ? t("x.stat.reposts").toLowerCase()
          : type === "x_followers"
            ? t("x.followers")
            : t("card.views");
}

/** Head-to-head: video A's and video B's current views. */
export const duelViews = (m: Pick<MarketDTO, "stats" | "versus" | "current">) => {
  const a = m.stats?.views ?? 0;
  const b = m.versus?.stats?.views ?? Math.max(a - m.current, 0);
  return { a, b };
};

/** Two-sided bar: A's share of the two videos' views, with both counts. */
export function DuelBar({ m, size = "md" }: { m: Pick<MarketDTO, "stats" | "versus" | "current" | "channelTitle">; size?: "sm" | "md" }) {
  const { t } = useTranslation();
  const { a, b } = duelViews(m);
  const share = a + b > 0 ? a / (a + b) : 0.5;
  const lead = a - b;
  return (
    <div>
      <div className={cx("mb-1.5 flex items-baseline justify-between gap-2", size === "sm" ? "text-xs" : "text-sm")}>
        <span className="min-w-0 truncate">
          <span className="font-bold tabular text-accent">{fmtCompact(a)}</span> <span className="text-fg-3">A</span>
        </span>
        <span className={cx("shrink-0 rounded-full px-2 py-px text-[11px] font-bold", lead >= 1 ? "bg-yes/10 text-yes" : "bg-no/10 text-no")}>
          {lead >= 1 ? t("duel.aLeads", { v: fmtCompact(lead) }) : lead === 0 ? t("duel.tied") : t("duel.bLeads", { v: fmtCompact(-lead) })}
        </span>
        <span className="min-w-0 truncate text-right">
          <span className="text-fg-3">B</span> <span className="font-bold tabular text-[#f97316]">{fmtCompact(b)}</span>
        </span>
      </div>
      <div className={cx("flex overflow-hidden rounded-full bg-surface-2", size === "sm" ? "h-2" : "h-2.5")}>
        <div className="h-full bg-gradient-to-r from-accent to-accent-2 transition-[width] duration-700" style={{ width: `${share * 100}%` }} />
        <div className="h-full w-[2px] shrink-0 bg-surface-solid" />
        <div className="h-full flex-1 bg-gradient-to-r from-[#fb923c] to-[#f97316]" />
      </div>
    </div>
  );
}

/** Thumbnail of a market: one image, or A | VS | B for a head-to-head. */
export function MarketThumb({ m, className }: { m: Pick<MarketDTO, "thumbnail" | "versus"> & Partial<Pick<MarketDTO, "x" | "title" | "type">>; className?: string }) {
  if (m.x) return <XThumb m={{ x: m.x, thumbnail: m.thumbnail, title: m.title ?? "", type: m.type ?? "x_post_likes" }} className={className} />;
  if (!m.versus) return <Thumb src={m.thumbnail} className={cx("size-full object-cover", className)} />;
  return (
    <div className="relative grid size-full grid-cols-2">
      <Thumb src={m.thumbnail} className={cx("size-full object-cover", className)} />
      <Thumb src={m.versus.thumbnail} className={cx("size-full object-cover", className)} />
      <span className="pointer-events-none absolute left-1/2 top-1/2 grid size-9 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-fg text-[11px] font-black italic tracking-tight text-bg shadow-lg ring-2 ring-white/70">
        VS
      </span>
      <span className="pointer-events-none absolute left-2 top-2 rounded-md bg-accent px-1.5 text-[10px] font-black text-white">A</span>
      <span className="pointer-events-none absolute right-2 top-2 rounded-md bg-[#f97316] px-1.5 text-[10px] font-black text-white">B</span>
    </div>
  );
}

/** Progress toward the target (threshold markets) or the A-vs-B bar (head-to-head). */
export function MarketProgress({ m }: { m: MarketDTO }) {
  const { t } = useTranslation();
  const metricLabel = useMetricLabel();
  if (m.type === "video_duel") return <DuelBar m={m} size="sm" />;
  const reached = m.current >= m.threshold;
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between text-xs">
        <span className="font-semibold tabular">
          {fmtCount(m.current, m.threshold)} <span className="font-normal text-fg-3">/ {fmtTarget(m.threshold)} {metricLabel(m.type)}</span>
        </span>
        <span className={cx("font-bold tabular", reached ? "text-yes" : "text-accent")}>
          {reached ? t("card.reached") : progressPct(m.current / m.threshold)}
        </span>
      </div>
      <ProgressBar current={m.current} target={m.threshold} start={m.startValue} />
    </div>
  );
}

export const isSimTarget = (id: string) => id.startsWith("demo_");

export function IntegrityBadge({ level, score, compact }: { level: IntegrityLevel; score?: number; compact?: boolean }) {
  const { t } = useTranslation();
  const Icon = level === "clean" ? ShieldCheck : level === "watch" ? AlertTriangle : ShieldAlert;
  return (
    <Badge tone={level === "clean" ? "yes" : level === "watch" ? "warn" : "no"}>
      <Icon className="size-3" />
      {!compact && t(`integrity.${level}`)}
      {score !== undefined && <span className="tabular opacity-80">{score}</span>}
    </Badge>
  );
}

export function StatusBadge({ status, outcome }: { status: MarketStatus; outcome?: "yes" | "no" | null }) {
  const { t } = useTranslation();
  if (status === "resolved")
    return (
      <Badge tone={outcome === "yes" ? "yes" : "no"}>
        <CheckCircle2 className="size-3" />
        {outcome === "yes" ? t("detail.resolvedYes") : t("detail.resolvedNo")}
      </Badge>
    );
  if (status === "live")
    return (
      <Badge tone="no" className="!bg-no-soft">
        <span className="size-1.5 rounded-full bg-no live-dot" />
        {t("status.live")}
      </Badge>
    );
  const tone =
    status === "disputed" || status === "voiding" || status === "voided"
      ? "no"
      : status === "proposed" || status === "auditing" || status === "voting"
        ? "warn"
        : "neutral";
  return <Badge tone={tone}>{t(`status.${status}`)}</Badge>;
}

export function ProgressBar({ current, target, start, className, size = "md" }: { current: number; target: number; start?: number; className?: string; size?: "sm" | "md" | "lg" }) {
  const pct = Math.max(0, Math.min(1, current / target));
  const startPct = start !== undefined ? Math.max(0, Math.min(1, start / target)) : 0;
  const reached = current >= target;
  const h = size === "lg" ? "h-3" : size === "sm" ? "h-1.5" : "h-2";
  return (
    <div className={cx("relative w-full overflow-hidden rounded-full bg-surface-2 ring-1 ring-inset ring-line", h, className)}>
      {startPct > 0 && <div className="absolute inset-y-0 left-0 bg-fg-3/20" style={{ width: `${startPct * 100}%` }} />}
      <div
        className="bar-sheen absolute inset-y-0 left-0 overflow-hidden rounded-full transition-[width] duration-1000 ease-out"
        style={{
          width: `${Math.max(pct * 100, 2)}%`,
          background: reached ? "linear-gradient(90deg, var(--yes), #5be39b)" : "linear-gradient(90deg, var(--accent), var(--accent-2))",
          boxShadow: `0 0 12px ${reached ? "var(--yes)" : "var(--accent)"}`,
        }}
      />
    </div>
  );
}

export function Sparkline({ data, className, positive }: { data: number[]; className?: string; positive?: boolean }) {
  if (data.length < 2) return <div className={className} />;
  const w = 100;
  const h = 32;
  const min = Math.min(...data, 0.0);
  const max = Math.max(...data, 1.0);
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * w},${h - ((v - min) / (max - min || 1)) * h}`);
  const up = positive ?? data[data.length - 1] >= data[0];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className={className} aria-hidden>
      <polyline points={pts.join(" ")} fill="none" stroke={up ? "var(--yes)" : "var(--no)"} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

/** Semi-circle chance gauge like on prediction market cards. */
export function ChanceGauge({ p, size = 56 }: { p: number; size?: number }) {
  const r = 22;
  const c = Math.PI * r;
  const color = p >= 0.5 ? "var(--yes)" : p >= 0.2 ? "var(--warn)" : "var(--no)";
  return (
    <svg width={size} height={size * 0.62} viewBox="0 0 56 34" aria-hidden>
      <path d="M6 30 A22 22 0 0 1 50 30" fill="none" stroke="var(--surface-2)" strokeWidth="5" strokeLinecap="round" />
      <path d="M6 30 A22 22 0 0 1 50 30" fill="none" stroke={color} strokeWidth="5" strokeLinecap="round" strokeDasharray={`${c * p} ${c}`} />
    </svg>
  );
}

export function TimeLeft({ m }: { m: MarketDTO }) {
  const { t } = useTranslation();
  const now = useNow(1000);
  if (m.status === "pending") return <span>{t("card.pending")}</span>;
  if (m.status === "live" && now < m.timeline.closeTs) return <span className="tabular">{t("card.left", { t: fmtDuration(m.timeline.closeTs - now) })}</span>;
  if (m.status === "resolved") return <span>{fmtDate(m.timeline.disputeEndTs, false)}</span>;
  return <span>{t(`status.${m.status}`)}</span>;
}

/** Ring that shows the YES chance, colored by how likely it is. */
export function ChanceRing({ p, size = 52, stroke = 5 }: { p: number; size?: number; stroke?: number }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const color = p >= 0.5 ? "var(--yes)" : p >= 0.2 ? "var(--warn)" : "var(--no)";
  return (
    <svg width={size} height={size} className="-rotate-90" aria-hidden>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(255,255,255,0.18)" strokeWidth={stroke} />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeDasharray={`${c * Math.max(p, 0.01)} ${c}`}
        style={{ transition: "stroke-dasharray 1s cubic-bezier(.22,1,.36,1)", filter: `drop-shadow(0 0 4px ${color})` }}
      />
    </svg>
  );
}

/** The video itself (view markets) or the channel (subscriber markets). */
export const youtubeTargetUrl = (m: Pick<MarketDTO, "channelId" | "targetId" | "type"> & { x?: MarketDTO["x"] }) =>
  m.x
    ? m.x.url
    : isSimTarget(m.targetId)
    ? null
    : m.type === "video_views" || m.type === "video_duel"
      ? `https://www.youtube.com/watch?v=${m.targetId}`
      : `https://www.youtube.com/channel/${m.channelId}`;

export const youtubeChannelUrl = (m: Pick<MarketDTO, "channelId" | "targetId" | "type"> & { x?: MarketDTO["x"] }) =>
  m.x ? `https://x.com/${m.x.handle}` : isSimTarget(m.targetId) ? null : `https://www.youtube.com/channel/${m.channelId}`;

/** Open a URL / route from inside a card without triggering the card's own link. */
function stop(e: React.MouseEvent | React.KeyboardEvent) {
  e.preventDefault();
  e.stopPropagation();
}

export function ChannelLine({ m, size = 22, showSubs = true }: { m: MarketDTO; size?: number; showSubs?: boolean }) {
  const { t } = useTranslation();
  if (m.x) return <XAuthorLine m={m} size={size} showSubs={showSubs} />;
  const subs = m.stats?.subs;
  const url = youtubeChannelUrl(m);
  const open = (e: React.MouseEvent | React.KeyboardEvent) => {
    stop(e);
    if (url) window.open(url, "_blank", "noopener,noreferrer");
  };
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <span
        role={url ? "link" : undefined}
        tabIndex={url ? 0 : undefined}
        title={url ? t("card.openYoutube", { name: m.channelTitle }) : undefined}
        onClick={url ? open : undefined}
        onKeyDown={url ? (e) => e.key === "Enter" && open(e) : undefined}
        className={cx("group/ch flex min-w-0 items-center gap-1.5", url && "cursor-pointer")}
      >
        <span className="shrink-0 rounded-full bg-gradient-to-br from-accent to-accent-2 p-[1.5px]">
          <span className="block rounded-full bg-surface-solid p-[1px]">
            <Avatar src={m.channelAvatar} name={m.channelTitle} size={size} />
          </span>
        </span>
        <span className={cx("truncate text-[13px] font-semibold", url && "group-hover/ch:text-[#ff0033] group-hover/ch:underline underline-offset-2")}>{m.channelTitle}</span>
      </span>
      <VerifiedSeal size={Math.round(size * 0.66)} title={t("card.verified")} />
      {(() => {
        const watch = youtubeTargetUrl(m);
        if (!watch) return <YouTubeMark className="ml-0.5 shrink-0" />;
        const openVideo = (e: React.MouseEvent | React.KeyboardEvent) => {
          stop(e);
          window.open(watch, "_blank", "noopener,noreferrer");
        };
        return (
          <span
            role="link"
            tabIndex={0}
            title={m.type === "video_views" || m.type === "video_duel" ? t("card.watchVideo") : t("card.openYoutube", { name: m.channelTitle })}
            onClick={openVideo}
            onKeyDown={(e) => e.key === "Enter" && openVideo(e)}
            className="ml-0.5 inline-flex shrink-0 cursor-pointer rounded transition hover:scale-125 hover:drop-shadow-[0_2px_6px_rgba(255,0,51,0.55)]"
          >
            <YouTubeMark />
          </span>
        );
      })()}
      {showSubs && subs ? (
        <span className="shrink-0 text-xs text-fg-3">
          · {fmtCompact(subs)} {t("card.subsShort")}
        </span>
      ) : null}
    </div>
  );
}


/** Author line of an X market: avatar, name, X badge, @handle and the X mark linking to the post / profile. */
function XAuthorLine({ m, size, showSubs }: { m: MarketDTO; size: number; showSubs: boolean }) {
  const { t } = useTranslation();
  const x = m.x!;
  const followers = m.stats?.subs;
  const open = (url: string) => (e: React.MouseEvent | React.KeyboardEvent) => {
    stop(e);
    window.open(url, "_blank", "noopener,noreferrer");
  };
  const profile = `https://x.com/${x.handle}`;
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <span
        role="link"
        tabIndex={0}
        title={t("x.openProfileOf", { name: x.handle })}
        onClick={open(profile)}
        onKeyDown={(e) => e.key === "Enter" && open(profile)(e)}
        className="group/ch flex min-w-0 cursor-pointer items-center gap-1.5"
      >
        <Avatar src={x.avatar} name={x.name} size={size} />
        <span className="truncate text-[13px] font-semibold group-hover/ch:underline underline-offset-2">{x.name}</span>
        <XVerified kind={x.verified} size={Math.round(size * 0.68)} />
        <span className="hidden truncate text-xs text-fg-3 sm:inline">@{x.handle}</span>
      </span>
      <span
        role="link"
        tabIndex={0}
        title={x.kind === "x_post" ? t("x.openPost") : t("x.openProfile")}
        onClick={open(x.url)}
        onKeyDown={(e) => e.key === "Enter" && open(x.url)(e)}
        className="ml-0.5 grid size-[18px] shrink-0 cursor-pointer place-items-center rounded-full bg-fg text-bg transition hover:scale-110"
      >
        <XLogo size={10} />
      </span>
      {showSubs && followers ? (
        <span className="shrink-0 text-xs text-fg-3">
          · {fmtCompact(followers)} {t("x.followersShort")}
        </span>
      ) : null}
    </div>
  );
}

/** Small YouTube play mark, so the channel line reads as "the YouTube creator". */
export function YouTubeMark({ className }: { className?: string }) {
  return (
    <svg width="16" height="11" viewBox="0 0 28 20" className={className} aria-label="YouTube" role="img">
      <rect width="28" height="20" rx="6" fill="#ff0033" />
      <path d="M11.2 5.6v8.8l7.4-4.4z" fill="#fff" />
    </svg>
  );
}

/** Who listed the market on Hypeline: a user (name or wallet) or Hypeline itself. */
export function CreatorTag({ m, prefix = true }: { m: MarketDTO; prefix?: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const keeper = useConfig().data?.keeper;
  const wallet = m.proposer ?? keeper ?? null;
  const name = m.proposer ? (m.proposerName ?? shortAddr(m.proposer)) : t("detail.houseListed");
  const go = (e: React.MouseEvent | React.KeyboardEvent) => {
    stop(e);
    if (wallet) navigate(`/profile/${wallet}`);
  };
  return (
    <span
      role="link"
      tabIndex={0}
      onClick={go}
      onKeyDown={(e) => e.key === "Enter" && go(e)}
      title={`${t("card.createdBy")} ${m.proposer ?? name}`}
      className="group/cr flex min-w-0 cursor-pointer items-center gap-1.5"
    >
      {m.proposer ? <WalletAvatar address={m.proposer} size={16} /> : <img src="/favicon.svg" alt="" className="size-4 shrink-0 rounded-[5px]" />}
      <span className="truncate">
        {prefix && <>{t("card.createdBy")} </>}
        <span className="font-semibold text-fg-2 underline-offset-2 group-hover/cr:text-accent group-hover/cr:underline">{name}</span>
      </span>
    </span>
  );
}

type QuickTrade = (m: MarketListItem, side: "yes" | "no") => void;

export function MarketCard({ m, onQuickTrade, index = 0 }: { m: MarketListItem; onQuickTrade?: QuickTrade; index?: number }) {
  if (m.options && m.options.length > 1) return <GroupedMarketCard m={m} options={m.options} onQuickTrade={onQuickTrade} index={index} />;
  return <SingleMarketCard m={m} onQuickTrade={onQuickTrade} index={index} />;
}

/** Progress as a percent that never reads "100%" before the target is actually hit (99.8% stays 99.8%). */
function progressPct(r: number) {
  const p = Math.max(0, r * 100);
  return p >= 99 ? `${Math.min(Math.floor(p * 10) / 10, 99.9)}%` : `${Math.round(p)}%`;
}

/** The per-market part of a card: question, progress, trade buttons, footer. */
function CardBody({ m, onQuickTrade, linked }: { m: MarketListItem; onQuickTrade?: QuickTrade; linked?: boolean }) {
  const { t } = useTranslation();
  const q = useQuestion();
  const tradable = m.status === "live";
  const price = m.price;
  const quick = (side: "yes" | "no") => (e: React.MouseEvent) => {
    if (!onQuickTrade) return; // no quick-trade here: the click opens the market page
    e.preventDefault();
    e.stopPropagation();
    onQuickTrade(m, side);
  };
  const question = <h3 className="line-clamp-2 min-h-[2.6em] text-[15px] font-bold leading-snug tracking-tight">{q(m)}</h3>;
  return (
    <>
      <div className="space-y-1">
        {linked ? (
          <Link to={marketPath(m)} className="block hover:underline decoration-2 underline-offset-2">
            {question}
          </Link>
        ) : (
          question
        )}
        {m.type === "video_views" && (
          <p className="line-clamp-1 text-xs text-fg-3" title={m.title}>
            <span className="font-semibold text-fg-2">{t("card.video")}:</span> {m.title}
          </p>
        )}
        {m.x?.kind === "x_post" && (
          <p className="line-clamp-1 text-xs text-fg-3" title={m.x.text}>
            <span className="font-semibold text-fg-2">{t("x.post")}:</span> {m.x.text || m.title}
          </p>
        )}
        {m.type === "video_duel" && m.versus && (
          <p className="line-clamp-1 text-xs text-fg-3" title={`${m.title} vs ${m.versus.title}`}>
            <span className="font-semibold text-accent">A</span> {m.title} <span className="font-semibold text-[#f97316]">· B</span> {m.versus.title}
          </p>
        )}
      </div>
      <MarketProgress m={m} />
      <div className="mt-auto flex items-center gap-2">
        {tradable ? (
          <>
            <TradeButton m={m} side="yes" onClick={quick("yes")} linked={linked && !onQuickTrade} />
            <TradeButton m={m} side="no" onClick={quick("no")} linked={linked && !onQuickTrade} />
          </>
        ) : (
          <StatusStrip m={m} />
        )}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-line pt-2.5 text-xs text-fg-3">
        <CreatorTag m={m} />
        <span className="flex shrink-0 items-center gap-2">
          <span className="tabular">{t("card.vol", { v: fmtMoney(m.volume) })}</span>
          <span className="flex items-center gap-1">
            <Clock className="size-3" />
            <TimeLeft m={m} />
          </span>
        </span>
      </div>
    </>
  );
}

/**
 * What a card shows instead of the Yes/No buttons once a market is not
 * tradable: the community vote, the measurement / audit / dispute steps with
 * their countdowns, or the final result.
 */
export function StatusStrip({ m }: { m: MarketListItem }) {
  const { t } = useTranslation();
  const now = useNow(1000);
  const until = (ts: number) => fmtDuration(Math.max(0, ts - now));
  const box = "flex min-h-10 flex-1 flex-col justify-center gap-1 rounded-2xl px-3 py-2 text-xs ring-1 ring-inset";
  const row = (icon: React.ReactNode, title: React.ReactNode, right?: React.ReactNode) => (
    <div className="flex items-center gap-1.5">
      {icon}
      <span className="min-w-0 truncate font-bold">{title}</span>
      {right && <span className="ml-auto shrink-0 tabular text-[11px] font-semibold opacity-80">{right}</span>}
    </div>
  );
  const duel = m.type === "video_duel";
  const yesWord = duel ? t("cardStatus.aWins") : t("card.yes");
  const noWord = duel ? t("cardStatus.bWins") : t("card.no");

  switch (m.status) {
    case "voting": {
      const v = m.vote;
      const total = v ? v.continueWeight + v.refundWeight : 0;
      const cont = total > 0 ? v!.continueWeight / total : 0.5;
      return (
        <div className={cx(box, "bg-warn-soft text-warn ring-warn/30")}>
          {row(<Gavel className="size-3.5 shrink-0" />, t("cardStatus.voting"), v ? t("cardStatus.endsIn", { t: until(v.endsTs) }) : null)}
          <div className="flex h-1.5 overflow-hidden rounded-full bg-surface-2">
            <div className="h-full bg-yes transition-[width] duration-500" style={{ width: `${cont * 100}%` }} />
            <div className="h-full flex-1 bg-no" />
          </div>
          <div className="flex items-center justify-between text-[11px] font-semibold">
            <span className="text-yes">
              {t("cardStatus.continue")} {Math.round(cont * 100)}%
            </span>
            <span className="truncate px-1 font-medium text-fg-3">{v && v.voters > 0 ? t("cardStatus.voters", { count: v.voters }) : t("cardStatus.noVotes")}</span>
            <span className="text-no">
              {t("cardStatus.refund")} {Math.round((1 - cont) * 100)}%
            </span>
          </div>
        </div>
      );
    }
    case "pending":
      return <div className={cx(box, "bg-surface-2 text-fg-2 ring-line")}>{row(<Loader2 className="size-3.5 shrink-0 animate-spin" />, t("card.pending"))}</div>;
    case "closed":
      return (
        <div className={cx(box, "bg-surface-2 text-fg-2 ring-line")}>
          {row(<Lock className="size-3.5 shrink-0" />, t("cardStatus.closed"), t("cardStatus.measuredIn", { t: until(m.timeline.deadlineTs) }))}
          <span className="text-[11px] text-fg-3">{t("cardStatus.closedSub", { chance: Math.round(m.price * 100) })}</span>
        </div>
      );
    case "auditing":
      return (
        <div className={cx(box, "bg-accent-soft text-accent ring-accent/25")}>
          {row(<ScanSearch className="size-3.5 shrink-0" />, t("cardStatus.auditing"), t("cardStatus.finalIn", { t: until(m.timeline.auditEndTs) }))}
          <span className="text-[11px] text-fg-3">{t("cardStatus.auditingSub")}</span>
        </div>
      );
    case "proposed":
    case "disputed": {
      const side = m.proposedOutcome ?? null;
      return (
        <div className={cx(box, m.status === "disputed" ? "bg-no-soft text-no ring-no/25" : "bg-warn-soft text-warn ring-warn/30")}>
          {row(
            m.status === "disputed" ? <Gavel className="size-3.5 shrink-0" /> : <ShieldCheck className="size-3.5 shrink-0" />,
            m.status === "disputed" ? t("cardStatus.disputed") : side ? t("cardStatus.proposed", { side: side === "yes" ? yesWord : noWord }) : t("status.proposed"),
            t("cardStatus.settlesIn", { t: until(m.timeline.disputeEndTs) }),
          )}
          <span className="text-[11px] text-fg-3">{m.status === "disputed" ? t("cardStatus.disputedSub") : t("cardStatus.proposedSub")}</span>
        </div>
      );
    }
    case "resolved": {
      const yes = m.outcome === "yes";
      return (
        <div className={cx(box, yes ? "bg-yes-soft text-yes ring-yes/25" : "bg-no-soft text-no ring-no/25")}>
          {row(<CheckCircle2 className="size-3.5 shrink-0" />, t("cardStatus.resolved", { side: yes ? yesWord : noWord }), fmtDate(m.timeline.disputeEndTs, false))}
          <span className="truncate text-[11px] text-fg-3">
            {m.outcomeReason ? t(`detail.reason.${m.outcomeReason}`, { defaultValue: "" }) || t("cardStatus.claim") : t("cardStatus.claim")}
          </span>
        </div>
      );
    }
    case "voiding":
      return (
        <div className={cx(box, "bg-no-soft text-no ring-no/25")}>
          {row(<RotateCcw className="size-3.5 shrink-0" />, t("cardStatus.voiding"))}
          <span className="text-[11px] text-fg-3">{t("cardStatus.voidingSub")}</span>
        </div>
      );
    case "voided":
      return (
        <div className={cx(box, "bg-surface-2 text-fg-2 ring-line")}>
          {row(<Ban className="size-3.5 shrink-0" />, t("cardStatus.voided"))}
          <span className="text-[11px] text-fg-3">{t("cardStatus.voidedSub")}</span>
        </div>
      );
    default:
      return <Sparkline data={m.spark} className="h-10 flex-1" />;
  }
}

function TradeButton({ m, side, onClick, linked }: { m: MarketListItem; side: "yes" | "no"; onClick: (e: React.MouseEvent) => void; linked?: boolean }) {
  const { t } = useTranslation();
  const cls = cx("lg flex h-10 flex-1 items-center justify-center gap-1.5 rounded-full text-sm font-bold", side === "yes" ? "lg-yes" : "lg-no");
  const label = (
    <>
      {side === "yes" ? t("card.yes") : t("card.no")} <span className="tabular opacity-80">{((side === "yes" ? m.price : 1 - m.price) * 100).toFixed(0)}¢</span>
    </>
  );
  // inside a grouped card (not itself a link) a button without quick-trade must navigate on its own
  if (linked)
    return (
      <Link to={marketPath(m)} className={cls}>
        {label}
      </Link>
    );
  return (
    <button onClick={onClick} className={cls}>
      {label}
    </button>
  );
}

/** Auto-advance every few seconds; each card starts at its own offset so a grid never moves in lockstep. */
const AUTO_MS = 3800;

/**
 * One question with several options (other milestones or deadlines): shared
 * thumbnail and channel, and a horizontal, snap-scrolling strip of the
 * options that advances on its own. Pauses while hovered, focused, touched,
 * off screen, in a background tab, or with reduced motion.
 */
function GroupedMarketCard({ m, options, onQuickTrade, index }: { m: MarketListItem; options: MarketListItem[]; onQuickTrade?: QuickTrade; index: number }) {
  const { t } = useTranslation();
  const strip = useRef<HTMLDivElement | null>(null);
  const card = useRef<HTMLDivElement | null>(null);
  const [active, setActive] = useState(() => Math.max(0, m.optionIndex ?? 0));
  const hold = useRef(0); // auto-scroll paused until this timestamp
  const hovering = useRef(false);
  const visible = useRef(false);
  const current = options[Math.min(active, options.length - 1)];

  const go = (i: number, smooth = true) => {
    const el = strip.current;
    if (!el) return;
    el.scrollTo({ left: i * el.clientWidth, behavior: smooth ? "smooth" : "auto" });
  };

  // start on the card's leading option
  useEffect(() => {
    go(Math.max(0, m.optionIndex ?? 0), false);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = card.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => (visible.current = e.isIntersecting), { threshold: 0.4 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const el = strip.current;
      const idle = !hovering.current && visible.current && document.visibilityState === "visible" && Date.now() > hold.current && !el?.contains(document.activeElement);
      if (el && idle) go((Math.round(el.scrollLeft / el.clientWidth) + 1) % options.length);
      timer = setTimeout(tick, AUTO_MS);
    };
    timer = setTimeout(tick, AUTO_MS + (index % 4) * 900);
    return () => clearTimeout(timer);
  }, [options.length, index]);

  const pause = (ms = 8000) => (hold.current = Date.now() + ms);

  return (
    <div
      ref={card}
      style={{ animationDelay: `${Math.min(index, 12) * 45}ms` }}
      onMouseEnter={() => (hovering.current = true)}
      onMouseLeave={() => (hovering.current = false)}
      className="spot glass rise group flex flex-col rounded-[26px] p-2 transition duration-300 hover:-translate-y-1 hover:shadow-pop"
    >
      <Link to={marketPath(current)} className="relative block aspect-video overflow-hidden rounded-[20px] bg-surface-2">
        <MarketThumb m={m} className="transition duration-700 group-hover:scale-[1.04]" />
      </Link>

      <div className="flex min-h-0 flex-1 flex-col gap-3 pt-3">
        <div className="flex items-center gap-2 px-2">
          <div className="min-w-0 flex-1">
            <ChannelLine m={m} showSubs={false} />
          </div>
          <span
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-bold text-accent ring-1 ring-inset ring-accent/20"
            title={t("card.optionsHint", { n: options.length })}
          >
            <Layers className="size-3" />
            {t("card.options", { count: options.length })}
          </span>
        </div>

        {/* the options, one per page, snapping */}
        <div
          ref={strip}
          onScroll={(e) => {
            const el = e.currentTarget;
            setActive(Math.round(el.scrollLeft / Math.max(el.clientWidth, 1)));
          }}
          onPointerDown={() => pause()}
          onTouchStart={() => pause()}
          onWheel={() => pause()}
          className="no-scrollbar flex flex-1 snap-x snap-mandatory overflow-x-auto overscroll-x-contain scroll-smooth"
        >
          {options.map((o) => (
            <div key={o.id} className="flex w-full shrink-0 snap-start flex-col gap-3 px-2 pb-1.5">
              <CardBody m={o} onQuickTrade={onQuickTrade} linked />
            </div>
          ))}
        </div>

        {/* which option is showing */}
        <div className="-mt-1 flex items-center justify-center gap-1.5 pb-1" role="tablist" aria-label={t("card.options", { count: options.length })}>
          {options.map((o, i) => (
            <button
              key={o.id}
              role="tab"
              aria-selected={i === active}
              aria-label={`${i + 1} / ${options.length}`}
              onClick={() => {
                pause();
                go(i);
              }}
              className={cx("h-1.5 rounded-full transition-all duration-300", i === active ? "w-5 bg-accent" : "w-1.5 bg-fg-3/30 hover:bg-fg-3/60")}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function SingleMarketCard({ m, onQuickTrade, index = 0 }: { m: MarketListItem; onQuickTrade?: QuickTrade; index?: number }) {
  return (
    <Link
      to={marketPath(m)}
      style={{ animationDelay: `${Math.min(index, 12) * 45}ms` }}
      className="spot glass rise group flex flex-col rounded-[26px] p-2 transition duration-300 hover:-translate-y-1 hover:shadow-pop"
    >
      <div className="relative aspect-video overflow-hidden rounded-[20px] bg-surface-2">
        <MarketThumb m={m} className="transition duration-700 group-hover:scale-[1.04]" />
      </div>
      <div className="flex flex-1 flex-col gap-3 px-2 pb-1.5 pt-3">
        <ChannelLine m={m} showSubs={false} />
        <CardBody m={m} onQuickTrade={onQuickTrade} />
      </div>
    </Link>
  );
}

export function MarketCardSkeleton() {
  return (
    <div className="glass overflow-hidden rounded-[26px] p-2">
      <div className="skeleton aspect-video !rounded-[20px]" />
      <div className="space-y-3 p-3.5">
        <div className="skeleton h-4 w-4/5" />
        <div className="skeleton h-4 w-3/5" />
        <div className="skeleton h-2 w-full" />
        <div className="flex gap-2">
          <div className="skeleton h-9 flex-1" />
          <div className="skeleton h-9 flex-1" />
        </div>
      </div>
    </div>
  );
}
