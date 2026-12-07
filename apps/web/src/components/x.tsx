import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Bookmark,
  Eye,
  Heart,
  MessageCircle,
  Play,
  Repeat2,
  ShieldCheck,
  ShieldAlert,
} from "lucide-react";
import type { MarketDTO, Snapshot, TargetStats, XMeta } from "@hypeline/shared";
import { fmtCompact, fmtDate, fmtInt } from "../lib/format";
import { Avatar, cx } from "./ui";

/** The X logo (the 2023 "X" mark). */
export function XLogo({
  size = 14,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={className}
      aria-label="X"
      role="img"
      fill="currentColor"
    >
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}

/** X's verification badge: blue (individual), gold (business), gray (government). */
export function XVerified({
  kind,
  size = 16,
}: {
  kind: XMeta["verified"];
  size?: number;
}) {
  if (!kind) return null;
  const fill =
    kind === "business"
      ? "#e2b719"
      : kind === "government"
        ? "#829aab"
        : "#1d9bf0";
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 22 22"
      className="shrink-0"
      aria-label="Verified account"
      role="img"
    >
      <path
        fill={fill}
        d="M20.396 11c-.018-.646-.215-1.275-.57-1.816-.354-.54-.852-.972-1.438-1.246.223-.607.27-1.264.14-1.897-.131-.634-.437-1.218-.882-1.687-.47-.445-1.053-.75-1.687-.882-.633-.13-1.29-.083-1.897.14-.273-.587-.704-1.086-1.245-1.44S11.647 1.62 11 1.604c-.646.017-1.273.213-1.813.568s-.969.854-1.24 1.44c-.608-.223-1.267-.272-1.902-.14-.635.13-1.22.436-1.69.882-.445.47-.749 1.055-.878 1.688-.13.633-.08 1.29.144 1.896-.587.274-1.087.705-1.443 1.245-.356.54-.555 1.17-.574 1.817.02.647.218 1.276.574 1.817.356.54.856.972 1.443 1.245-.224.606-.274 1.263-.144 1.896.13.634.433 1.218.877 1.688.47.443 1.054.747 1.687.878.633.132 1.29.084 1.897-.136.274.586.705 1.084 1.246 1.439.54.354 1.17.551 1.816.569.647-.016 1.276-.213 1.817-.567s.972-.854 1.245-1.44c.604.239 1.266.296 1.903.164.636-.132 1.22-.447 1.68-.907.46-.46.776-1.044.908-1.681s.075-1.299-.165-1.903c.586-.274 1.084-.705 1.439-1.246.354-.54.551-1.17.569-1.816z"
      />
      <path
        fill="#fff"
        d="M9.662 14.85l-3.429-3.428 1.293-1.302 2.072 2.072 4.4-4.794 1.347 1.246z"
      />
    </svg>
  );
}

export const xUrlOf = (m: Pick<MarketDTO, "x">) => m.x?.url ?? null;

/** Post text with @mentions, #hashtags and links highlighted (as on X). */
export function XText({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  const parts = text.split(
    /(https?:\/\/\S+|@[A-Za-z0-9_]{1,15}|#[\p{L}\p{N}_]+)/gu,
  );
  return (
    <p className={cx("whitespace-pre-line break-words", className)}>
      {parts.map((p, i) =>
        /^(https?:\/\/|@|#)/u.test(p) ? (
          <span key={i} className="text-[#1d9bf0]">
            {p.replace(/^https?:\/\/(www\.)?/, "").slice(0, 40)}
            {p.replace(/^https?:\/\/(www\.)?/, "").length > 40 ? "…" : ""}
          </span>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </p>
  );
}

/** Name · badge · @handle, the way X writes it. */
function Byline({
  x,
  dark,
  size = "md",
}: {
  x: XMeta;
  dark?: boolean;
  size?: "sm" | "md" | "lg";
}) {
  return (
    <div className="min-w-0 leading-tight">
      <div className="flex min-w-0 items-center gap-1">
        <span
          className={cx(
            "truncate font-bold",
            size === "lg"
              ? "text-base"
              : size === "sm"
                ? "text-[13px]"
                : "text-[15px]",
          )}
        >
          {x.name}
        </span>
        <XVerified kind={x.verified} size={size === "lg" ? 18 : 15} />
      </div>
      <div
        className={cx(
          "truncate",
          size === "sm" ? "text-xs" : "text-sm",
          dark ? "text-white/55" : "text-fg-3",
        )}
      >
        @{x.handle}
      </div>
    </div>
  );
}

/**
 * 16:9 cover of an X market.
 *  - a post with a photo / video uses its first image (+ the X mark, and a play badge for videos)
 *  - a text-only post is drawn as a post card: avatar, name, badge and the text, sized to fit
 *  - an account uses its banner with the avatar and name on top
 */
export function XThumb({
  m,
  className,
}: {
  m: Pick<MarketDTO, "x" | "thumbnail" | "title" | "type">;
  className?: string;
}) {
  const x = m.x;
  const [err, setErr] = useState(false);
  if (!x) return null;
  const lead = x.media[0];
  if (x.kind === "x_post" && lead && !err)
    return (
      <div className="relative size-full bg-black">
        <img
          src={lead.url}
          alt=""
          loading="lazy"
          onError={() => setErr(true)}
          className={cx("size-full object-cover", className)}
        />
        {(lead.type === "video" || lead.type === "gif") && (
          <span className="pointer-events-none absolute left-1/2 top-1/2 grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-black/55 text-white ring-1 ring-white/40 backdrop-blur-md">
            <Play className="ml-0.5 size-5 fill-white" />
          </span>
        )}
        {x.media.length > 1 && (
          <span className="pointer-events-none absolute bottom-2 right-2 rounded-md bg-black/65 px-1.5 py-0.5 text-[10px] font-bold text-white">
            +{x.media.length - 1}
          </span>
        )}
        <span className="pointer-events-none absolute left-2 top-2 grid size-7 place-items-center rounded-full bg-black/75 text-white ring-1 ring-white/20 backdrop-blur">
          <XLogo size={13} />
        </span>
      </div>
    );
  if (x.kind === "x_account")
    return (
      <div className="@container relative size-full overflow-hidden bg-gradient-to-br from-[#0f1419] via-[#15202b] to-[#1d9bf0]/50">
        {x.banner && !err && (
          <img
            src={x.banner}
            alt=""
            loading="lazy"
            onError={() => setErr(true)}
            className={cx(
              "absolute inset-0 size-full object-cover opacity-90",
              className,
            )}
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-transparent" />
        <span className="absolute right-2.5 top-2.5 grid size-7 place-items-center rounded-full bg-black/70 text-white ring-1 ring-white/20 backdrop-blur @max-[200px]:right-1 @max-[200px]:top-1 @max-[200px]:size-5">
          <XLogo size={13} />
        </span>
        <div className="absolute inset-x-3 bottom-3 flex items-center gap-2.5 text-white @max-[200px]:inset-0 @max-[200px]:justify-center">
          {/* tiny thumbs (related lists) show just the avatar */}
          <span className="rounded-full ring-2 ring-white/90 @max-[200px]:scale-[0.8]">
            <Avatar src={x.avatar} name={x.name} size={44} />
          </span>
          <span className="min-w-0 @max-[200px]:hidden">
            <Byline x={x} dark />
          </span>
        </div>
      </div>
    );
  // text post → a post card
  const len = x.text.length;
  const fs =
    len < 60
      ? "text-[19px] leading-snug"
      : len < 120
        ? "text-[15px] leading-snug"
        : len < 200
          ? "text-[13px] leading-snug"
          : "text-[12px] leading-[1.35]";
  return (
    <div className="@container size-full">
      <div
        className={cx(
          "relative flex size-full flex-col overflow-hidden bg-[#0b0f14] p-3.5 text-white @max-[200px]:justify-center @max-[200px]:p-2",
          className,
        )}
      >
        <div className="pointer-events-none absolute -right-10 -top-12 size-40 rounded-full bg-[#1d9bf0]/25 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-16 -left-10 size-40 rounded-full bg-fuchsia-500/15 blur-3xl" />
        <div className="relative flex items-center gap-2 @max-[200px]:hidden">
          <Avatar src={x.avatar} name={x.name} size={30} />
          <Byline x={x} dark size="sm" />
          <XLogo size={16} className="ml-auto shrink-0 text-white/90" />
        </div>
        <div className="relative mt-2 min-h-0 flex-1 overflow-hidden @max-[200px]:mt-0 @max-[200px]:flex-none">
          <XText
            text={x.text || m.title}
            className={cx(
              "line-clamp-4 font-medium text-white/95 @max-[200px]:line-clamp-3 @max-[200px]:text-[9.5px] @max-[200px]:leading-tight",
              fs,
            )}
          />
          {x.quote && (
            <div className="mt-1.5 line-clamp-1 @max-[200px]:hidden rounded-lg border border-white/15 px-2 py-1 text-[11px] text-white/60">
              <span className="font-bold text-white/80">@{x.quote.handle}</span>{" "}
              {x.quote.text}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const STAT_DEFS = [
  { k: "comments", icon: MessageCircle, color: "#1d9bf0" },
  { k: "reposts", icon: Repeat2, color: "#00ba7c" },
  { k: "likes", icon: Heart, color: "#f91880" },
  { k: "bookmarks", icon: Bookmark, color: "#1d9bf0" },
  { k: "views", icon: Eye, color: "#8b98a5" },
] as const;

/**
 * The post (or account) as on X, for the market page: full text, media,
 * quoted post, live counters and a link out.
 */
export function XPostCard({
  m,
  stats,
}: {
  m: Pick<MarketDTO, "x" | "type" | "title">;
  stats: TargetStats | null;
}) {
  const { t } = useTranslation();
  const x = m.x;
  if (!x) return null;
  const settled =
    m.type === "x_post_likes"
      ? "likes"
      : m.type === "x_post_reposts"
        ? "reposts"
        : m.type === "x_post_views"
          ? "views"
          : null;
  if (x.kind === "x_account")
    return (
      <div className="glass rise overflow-hidden rounded-[22px]">
        <div className="relative h-28 bg-gradient-to-br from-[#0f1419] via-[#15202b] to-[#1d9bf0]/50 sm:h-36">
          {x.banner && (
            <img src={x.banner} alt="" className="size-full object-cover" />
          )}
        </div>
        <div className="px-4 pb-4">
          <div className="-mt-9 flex items-end justify-between gap-3">
            <span className="rounded-full bg-surface-solid p-1">
              <Avatar src={x.avatar} name={x.name} size={72} />
            </span>
            <a
              href={x.url}
              target="_blank"
              rel="noreferrer"
              className="mb-1 inline-flex items-center gap-1.5 rounded-full bg-fg px-3.5 py-1.5 text-xs font-bold text-bg transition hover:opacity-85"
            >
              <XLogo size={12} /> {t("x.openProfile")}
            </a>
          </div>
          <div className="mt-2">
            <Byline x={x} size="lg" />
          </div>
          {x.text && <XText text={x.text} className="mt-2 text-sm text-fg-2" />}
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <span>
              <b className="tabular">{fmtInt(stats?.subs ?? 0)}</b>{" "}
              <span className="text-fg-3">{t("x.followers")}</span>
            </span>
            {!!stats?.views && (
              <span>
                <b className="tabular">{fmtCompact(stats.views)}</b>{" "}
                <span className="text-fg-3">{t("x.posts")}</span>
              </span>
            )}
            <span className="text-fg-3">
              {t("x.joined", { date: fmtDate(x.publishedAt, false) })}
            </span>
          </div>
        </div>
      </div>
    );
  const media = x.media;
  const val = (k: (typeof STAT_DEFS)[number]["k"]) =>
    (k === "comments"
      ? stats?.comments
      : k === "reposts"
        ? stats?.reposts
        : k === "likes"
          ? stats?.likes
          : k === "bookmarks"
            ? stats?.bookmarks
            : stats?.views) ?? 0;
  return (
    <div className="glass rise rounded-[22px] p-4">
      <div className="flex items-start gap-3">
        <Avatar src={x.avatar} name={x.name} size={44} />
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            <Byline x={x} />
            <a
              href={x.url}
              target="_blank"
              rel="noreferrer"
              title={t("x.openPost")}
              className="ml-auto grid size-8 shrink-0 place-items-center rounded-full text-fg transition hover:bg-surface-2"
            >
              <XLogo size={17} />
            </a>
          </div>
          {x.text && (
            <XText text={x.text} className="mt-2 text-[15px] leading-relaxed" />
          )}
          {x.quote && (
            <div className="mt-3 rounded-2xl border border-line p-3 text-sm">
              <div className="font-bold">
                {x.quote.name}{" "}
                <span className="font-normal text-fg-3">@{x.quote.handle}</span>
              </div>
              <XText text={x.quote.text} className="mt-1 text-fg-2" />
            </div>
          )}
          {media.length > 0 && (
            <a
              href={x.url}
              target="_blank"
              rel="noreferrer"
              className={cx(
                "mt-3 grid gap-0.5 overflow-hidden rounded-2xl border border-line",
                media.length > 1 && "grid-cols-2",
              )}
            >
              {media.map((md, i) => (
                <span
                  key={i}
                  className={cx(
                    "relative block bg-black",
                    media.length === 1 ? "max-h-[420px]" : "aspect-square",
                    media.length === 3 && i === 0 && "row-span-2 aspect-auto",
                  )}
                >
                  <img
                    src={md.url}
                    alt=""
                    loading="lazy"
                    className={cx(
                      "size-full",
                      media.length === 1
                        ? "max-h-[420px] object-contain"
                        : "object-cover",
                    )}
                  />
                  {(md.type === "video" || md.type === "gif") && (
                    <span className="absolute left-1/2 top-1/2 grid size-12 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-[#1d9bf0] text-white shadow-lg">
                      <Play className="ml-0.5 size-5 fill-white" />
                    </span>
                  )}
                </span>
              ))}
            </a>
          )}
          <div className="mt-3 text-sm text-fg-3">{fmtDate(x.publishedAt)}</div>
          <div className="mt-3 grid grid-cols-5 gap-1 border-t border-line pt-3">
            {STAT_DEFS.map(({ k, icon: Icon, color }) => {
              const on = settled === k;
              return (
                <div
                  key={k}
                  title={t(`x.stat.${k}`)}
                  className={cx(
                    "flex min-w-0 flex-col items-center gap-0.5 rounded-xl py-1.5 text-xs",
                    on && "ring-1 ring-inset",
                  )}
                  style={
                    on
                      ? {
                          background: `${color}14`,
                          boxShadow: `inset 0 0 0 1px ${color}55`,
                        }
                      : undefined
                  }
                >
                  <Icon className="size-4" style={{ color }} />
                  <span className="truncate font-bold tabular">
                    {fmtCompact(val(k))}
                  </span>
                  <span className="truncate text-[10px] text-fg-3">
                    {t(`x.stat.${k}`)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * The data check of an X market: the like count read from FxTwitter and, in
 * the same round, straight from X's syndication service. Shows the last
 * reading and the agreement over the recent rounds.
 */
export function XSourceCheck({ series }: { series: Snapshot[] }) {
  const { t } = useTranslation();
  const checked = series.filter((s) => s.altLikes != null).slice(-12);
  if (!checked.length) return null;
  const last = checked[checked.length - 1];
  const gap = (s: Snapshot) =>
    Math.abs(s.likes - (s.altLikes as number)) / Math.max(s.likes, 1);
  const agree = checked.filter((s) => gap(s) <= 0.03).length;
  const ok = agree / checked.length >= 0.75;
  return (
    <div
      className={cx(
        "flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-2xl px-3.5 py-2.5 text-xs ring-1 ring-inset",
        ok ? "bg-yes-soft ring-yes/25" : "bg-warn-soft ring-warn/30",
      )}
    >
      {ok ? (
        <ShieldCheck className="size-4 shrink-0 text-yes" />
      ) : (
        <ShieldAlert className="size-4 shrink-0 text-warn" />
      )}
      <span className="font-bold">
        {ok ? t("x.sourcesAgree") : t("x.sourcesDisagree")}
      </span>
      <Pill>
        FxTwitter <b className="tabular">{fmtInt(last.likes)}</b>
      </Pill>
      <Pill>
        <XLogo size={10} /> syndication{" "}
        <b className="tabular">{fmtInt(last.altLikes as number)}</b>
      </Pill>
      <span className="text-fg-3">
        {t("x.sourcesRounds", { agree, total: checked.length })}
      </span>
    </div>
  );
}

const Pill = ({ children }: { children: ReactNode }) => (
  <span className="inline-flex items-center gap-1 rounded-full bg-surface-solid/70 px-2 py-0.5 ring-1 ring-inset ring-line">
    {children}
  </span>
);

/** Small "on X" tag used in lists. */
export function XTag() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-fg px-1.5 py-px text-[10px] font-bold text-bg">
      <XLogo size={9} /> X
    </span>
  );
}
