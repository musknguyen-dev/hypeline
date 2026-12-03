import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Crown, TrendingUp, Trophy, Users } from "lucide-react";
import { api } from "../lib/api";
import { useAccount } from "../lib/account";
import { fmtCompact, fmtUsd, shortAddr } from "../lib/format";
import { useSeo } from "../lib/seo";
import { Card, cx, EmptyState, Skeleton, WalletAvatar } from "../components/ui";

/** The board shows the podium plus ranks 4–20. */
const LIST_TO = 20;

type Period = "week" | "month" | "year" | "all";
type Metric = "pnl" | "volume";

interface LbRow {
  rank: number;
  wallet: string;
  name: string | null;
  pnl: number;
  volume: number;
  markets: number;
  wins: number;
  settled: number;
  best: number;
}
interface LbResp {
  period: Period;
  since: number;
  traders: number;
  totalVolume: number;
  pnl: LbRow[];
  volume: LbRow[];
}

const signed = (n: number) => `${n >= 0 ? "+" : "−"}$${fmtUsd(Math.abs(n))}`;

/** Segmented control with a glass pill that slides to the active option. */
function Segmented<T extends string>({ value, onChange, items, size = "md" }: { value: T; onChange: (v: T) => void; items: { value: T; label: string }[]; size?: "sm" | "md" }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const el = wrap.current?.querySelector<HTMLButtonElement>(`[data-v="${value}"]`);
    if (el) setPill({ left: el.offsetLeft, width: el.offsetWidth });
  }, [value, items.length]);
  return (
    <div ref={wrap} role="tablist" className="glass relative inline-flex rounded-full p-1">
      {pill && (
        <span
          aria-hidden
          className="lg lg-dark absolute inset-y-1 rounded-full transition-[left,width] duration-500 ease-[cubic-bezier(0.34,1.3,0.64,1)]"
          style={{ left: pill.left, width: pill.width }}
        />
      )}
      {items.map((i) => (
        <button
          key={i.value}
          data-v={i.value}
          role="tab"
          aria-selected={value === i.value}
          onClick={() => onChange(i.value)}
          className={cx(
            "relative z-[1] rounded-full font-semibold transition-colors duration-300",
            size === "sm" ? "px-3 py-1 text-xs" : "px-4 py-1.5 text-sm",
            value === i.value ? "text-white dark:text-[#0b1220]" : "text-fg-2 hover:text-fg",
          )}
        >
          {i.label}
        </button>
      ))}
    </div>
  );
}

const MEDAL = {
  1: { ring: "from-[#ffe27a] via-[#f5b70a] to-[#c98a00]", glow: "rgba(245,183,10,0.45)", text: "text-[#b07800] dark:text-[#ffd24d]", h: "h-28 sm:h-36" },
  2: { ring: "from-[#f1f4f9] via-[#b9c2d0] to-[#8a94a6]", glow: "rgba(150,162,182,0.4)", text: "text-[#6b7588] dark:text-[#c5ccd8]", h: "h-20 sm:h-24" },
  3: { ring: "from-[#ffd2a8] via-[#d98b4e] to-[#a45a24]", glow: "rgba(217,139,78,0.4)", text: "text-[#a45a24] dark:text-[#f0a36b]", h: "h-14 sm:h-16" },
} as const;

function PodiumSpot({ row, place, metric, me }: { row?: LbRow; place: 1 | 2 | 3; metric: Metric; me: string | null }) {
  const { t } = useTranslation();
  const m = MEDAL[place];
  const size = place === 1 ? 76 : 58;
  return (
    <div className={cx("flex min-w-0 flex-1 flex-col items-center", place === 1 ? "order-2" : place === 2 ? "order-1" : "order-3")}>
      <div className={cx("rise mb-3 flex min-w-0 flex-col items-center text-center", place === 1 && "-mt-2")} style={{ animationDelay: `${place * 90}ms` }}>
        <div className="relative mb-2">
          {place === 1 && <Crown className="absolute -top-6 left-1/2 size-6 -translate-x-1/2 fill-[#f5b70a] text-[#c98a00] drop-shadow" />}
          <span className={cx("block rounded-full bg-gradient-to-br p-[3px]", m.ring)} style={{ boxShadow: `0 10px 30px -8px ${m.glow}` }}>
            <span className="block rounded-full bg-surface-solid p-[2px]">
              {row ? <WalletAvatar address={row.wallet} size={size} /> : <span className="block rounded-full bg-surface-2" style={{ width: size, height: size }} />}
            </span>
          </span>
          <span className={cx("absolute -bottom-1.5 left-1/2 grid size-6 -translate-x-1/2 place-items-center rounded-full bg-gradient-to-br text-[11px] font-black text-white ring-2 ring-surface-solid", m.ring)}>
            {place}
          </span>
        </div>
        {row ? (
          <>
            <Link to={`/profile/${row.wallet}`} className="mt-1 max-w-full truncate px-1 text-sm font-bold hover:text-accent">
              {row.name ?? shortAddr(row.wallet)}
              {me === row.wallet && <span className="ml-1 text-[10px] font-bold text-accent">({t("leaderboard.you")})</span>}
            </Link>
            <div className={cx("font-extrabold tabular", place === 1 ? "text-xl sm:text-2xl" : "text-base sm:text-lg", metric === "pnl" ? (row.pnl >= 0 ? "text-yes" : "text-no") : "")}>
              {metric === "pnl" ? signed(row.pnl) : `$${fmtUsd(row.volume)}`}
            </div>
            <div className="text-[11px] text-fg-3">
              {metric === "pnl" ? t("leaderboard.winsOf", { w: row.wins, n: row.settled }) : t("leaderboard.inMarkets", { count: row.markets })}
            </div>
          </>
        ) : (
          <div className="mt-1 text-xs text-fg-3">{t("leaderboard.open")}</div>
        )}
      </div>
      {/* the podium block: #1 is the tallest column */}
      <div
        className={cx("lb-step relative w-full rounded-t-2xl", m.h)}
        style={{ ["--step-glow" as string]: m.glow }}
      >
        <span className={cx("absolute inset-x-0 top-0 h-1 rounded-t-2xl bg-gradient-to-r", m.ring)} />
        <span className={cx("absolute inset-x-0 top-3 text-center text-3xl font-black opacity-80 sm:text-4xl", m.text)}>{place}</span>
      </div>
    </div>
  );
}

export function LeaderboardPage() {
  const { t } = useTranslation();
  const acc = useAccount();
  useSeo({ title: "Leaderboard – top YouTube forecasters | Hypeline", path: "/leaderboard" });
  const [period, setPeriod] = useState<Period>("week");
  const [picked, setMetric] = useState<Metric | null>(null);
  const q = useQuery({
    queryKey: ["leaderboard", period],
    queryFn: () => api<LbResp>(`/leaderboard?period=${period}`),
    placeholderData: (prev) => prev,
    refetchInterval: 60_000,
  });
  // until the user picks, show profit when anything has settled, else volume
  const metric: Metric = picked ?? (q.data && !q.data.pnl.length && q.data.volume.length ? "volume" : "pnl");
  const rows = q.data?.[metric] ?? [];
  const top = (n: number) => rows.find((r) => r.rank === n);
  const rest = rows.filter((r) => r.rank > 3 && r.rank <= LIST_TO);
  const mine = acc.address ? rows.find((r) => r.wallet === acc.address) : undefined;

  const periods: { value: Period; label: string }[] = [
    { value: "week", label: t("leaderboard.week") },
    { value: "month", label: t("leaderboard.month") },
    { value: "year", label: t("leaderboard.year") },
    { value: "all", label: t("leaderboard.all") },
  ];

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="space-y-4 text-center">
        <div className="mx-auto grid size-12 place-items-center rounded-2xl bg-gradient-to-br from-[#ffe27a] to-[#e09a00] shadow-[0_10px_30px_-10px_rgba(245,183,10,0.7)]">
          <Trophy className="size-6 text-white drop-shadow" />
        </div>
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight">{t("leaderboard.title")}</h1>
          <p className="mx-auto mt-1 max-w-md text-sm text-fg-2">{t("leaderboard.sub")}</p>
        </div>
        <div className="flex flex-col items-center gap-2.5">
          <Segmented value={period} onChange={setPeriod} items={periods} />
          <Segmented
            size="sm"
            value={metric}
            onChange={setMetric}
            items={[
              { value: "pnl", label: t("leaderboard.pnl") },
              { value: "volume", label: t("leaderboard.volume") },
            ]}
          />
        </div>
      </div>

      {q.data && (
        <div className="grid grid-cols-2 gap-3">
          <Stat icon={<Users className="size-4" />} label={t("leaderboard.traders")} value={String(q.data.traders)} />
          <Stat icon={<TrendingUp className="size-4" />} label={t("leaderboard.periodVolume")} value={`$${fmtCompact(q.data.totalVolume)}`} />
        </div>
      )}

      {q.isLoading ? (
        <Skeleton className="h-96 rounded-3xl" />
      ) : rows.length === 0 ? (
        <Card className="p-2">
          <EmptyState icon={<Trophy className="size-6" />} title={t(metric === "pnl" ? "leaderboard.emptyPnl" : "leaderboard.empty")} />
        </Card>
      ) : (
        <>
          <Card className={cx("overflow-hidden px-3 pt-10 transition-opacity sm:px-8", q.isPlaceholderData && "opacity-60")}>
            <div className="flex items-end gap-2 sm:gap-4">
              <PodiumSpot row={top(2)} place={2} metric={metric} me={acc.address} />
              <PodiumSpot row={top(1)} place={1} metric={metric} me={acc.address} />
              <PodiumSpot row={top(3)} place={3} metric={metric} me={acc.address} />
            </div>
          </Card>

          {/* ranks 4–20: a plain list; unclaimed ranks stay visible as open slots */}
          <Card className={cx("overflow-hidden transition-opacity", q.isPlaceholderData && "opacity-60")}>
            <div className="flex items-center gap-3 border-b border-line px-4 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-fg-3">
              <span className="w-7 text-center">#</span>
              <span className="flex-1">{t("leaderboard.trader")}</span>
              <span>{metric === "pnl" ? t("leaderboard.pnl") : t("leaderboard.volume")}</span>
            </div>
            <ol className="divide-y divide-line">
              {Array.from({ length: LIST_TO - 3 }, (_, i) => i + 4).map((rank) => {
                const r = rest.find((x) => x.rank === rank);
                if (!r)
                  return (
                    <li key={rank} className="flex items-center gap-3 px-4 py-2.5 text-fg-3">
                      <span className="w-7 text-center text-sm font-bold tabular opacity-60">{rank}</span>
                      <span className="size-8 shrink-0 rounded-full border border-dashed border-line" />
                      <span className="flex-1 text-sm opacity-60">{t("leaderboard.open")}</span>
                      <span className="text-sm opacity-40">—</span>
                    </li>
                  );
                return (
                  <li key={rank}>
                    <Link
                      to={`/profile/${r.wallet}`}
                      className={cx("flex items-center gap-3 px-4 py-2.5 transition hover:bg-surface-2", r.wallet === acc.address && "bg-accent-soft")}
                    >
                      <span className="w-7 text-center text-sm font-extrabold text-fg-2 tabular">{rank}</span>
                      <WalletAvatar address={r.wallet} size={32} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-semibold">
                          {r.name ?? shortAddr(r.wallet)}
                          {r.wallet === acc.address && <span className="ml-1.5 text-xs font-bold text-accent">{t("leaderboard.you")}</span>}
                        </div>
                        <div className="text-[11px] text-fg-3">
                          {metric === "pnl" ? t("leaderboard.winsOf", { w: r.wins, n: r.settled }) : t("leaderboard.inMarkets", { count: r.markets })}
                        </div>
                      </div>
                      <span className={cx("text-sm font-bold tabular", metric === "pnl" && (r.pnl > 0 ? "text-yes" : r.pnl < 0 ? "text-no" : ""))}>
                        {metric === "pnl" ? signed(r.pnl) : `$${fmtUsd(r.volume)}`}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ol>
          </Card>

          {acc.address && !mine && <p className="text-center text-xs text-fg-3">{t("leaderboard.notRanked")}</p>}
        </>
      )}
    </div>
  );
}

function Stat({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  return (
    <div className="glass flex items-center gap-3 rounded-2xl px-4 py-3">
      <span className="grid size-9 place-items-center rounded-xl bg-accent-soft text-accent">{icon}</span>
      <div className="min-w-0">
        <div className="truncate text-[11px] font-semibold text-fg-3">{label}</div>
        <div className="text-lg font-extrabold tabular">{value}</div>
      </div>
    </div>
  );
}
