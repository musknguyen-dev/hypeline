import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { BadgeCheck, Gift, Lock } from "lucide-react";
import { CREATOR, FEE_OF_VOLUME } from "@hypeline/shared";
import { api, type TierDTO } from "../lib/api";
import { fmtUsd, shortAddr } from "../lib/format";
import { useSeo } from "../lib/seo";
import { TierBadge } from "../components/creator";
import { YouTubeMark } from "../components/market";
import { Avatar, Card, EmptyState, Skeleton } from "../components/ui";

interface CreatorsResp {
  pool: number;
  creators: {
    channel: { id: string; title: string; avatar: string | null };
    tier: TierDTO;
    totals: { missions: number; hits: number; misses: number; flagged: number };
    earnings: { earned: number; claimed: number; claimable: number; pending: number };
    owner: { wallet: string } | null;
    markets: number;
  }[];
}

export function RewardsPage() {
  const { t } = useTranslation();
  useSeo({ title: "Creator rewards – YouTube creators earn from their markets | Hypeline", path: "/rewards" });
  const q = useQuery({ queryKey: ["creators"], queryFn: () => api<CreatorsResp>("/creators"), refetchInterval: 60_000 });
  const share = (FEE_OF_VOLUME.creator * 100).toFixed(1);
  return (
    <div className="space-y-6">
      <section className="glass rise grid gap-6 rounded-[28px] p-6 sm:p-8 lg:grid-cols-[1.2fr_1fr]">
        <div>
          <div className="mb-1 text-xs font-bold uppercase tracking-[0.14em] text-accent">{t("pages.rewards.kicker")}</div>
          <h1 className="mb-2 text-3xl font-extrabold tracking-tight">{t("pages.rewards.title")}</h1>
          <p className="text-fg-2">{t("pages.rewards.sub", { share })}</p>
          <div className="mt-4 flex flex-wrap gap-2 text-sm">
            <span className="rounded-full bg-surface-2 px-3 py-1.5 font-semibold">{t("pages.rewards.share", { share })}</span>
            <span className="rounded-full bg-surface-2 px-3 py-1.5 font-semibold">{t("pages.rewards.pool", { pool: fmtUsd(q.data?.pool ?? 0) })}</span>
          </div>
        </div>
        <ol className="grid grid-cols-2 gap-2">
          {CREATOR.tiers.map((tier, i) => (
            <li key={tier.key} className="rounded-2xl bg-surface-2 p-3 ring-1 ring-inset ring-line">
              <TierBadge tier={tier.key} multiplier={tier.multiplier} />
              <div className="mt-2 text-xs text-fg-2">
                {i === 0 ? t("creator.req0") : t("creator.req", { hits: tier.minHits, rate: Math.round(tier.minRate * 100) })}
                {tier.minStreak > 0 && <> · {t("creator.reqStreak", { n: tier.minStreak })}</>}
              </div>
            </li>
          ))}
        </ol>
      </section>

      <Card className="p-5">
        <h2 className="mb-3 flex items-center gap-2 text-lg font-extrabold">
          <Gift className="size-5 text-accent" />
          {t("pages.rewards.board")}
        </h2>
        {q.isLoading ? (
          <Skeleton className="h-60" />
        ) : !q.data?.creators.length ? (
          <EmptyState title={t("pages.rewards.empty")} />
        ) : (
          <ul className="divide-y divide-line">
            {q.data.creators.map((c, i) => (
              <li key={c.channel.id}>
                <Link to={`/creator/${c.channel.id}`} className="flex items-center gap-3 rounded-xl px-1 py-3 hover:bg-surface-2">
                  <span className="w-6 text-center text-sm font-extrabold text-fg-3">{i + 1}</span>
                  <Avatar src={c.channel.avatar} name={c.channel.title} size={36} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-bold">{c.channel.title}</span>
                      <YouTubeMark />
                      {c.owner ? <BadgeCheck className="size-4 text-yes" aria-label={shortAddr(c.owner.wallet)} /> : <Lock className="size-3.5 text-fg-3" />}
                    </div>
                    <div className="text-xs text-fg-3">
                      {t("fees.record", { hits: c.totals.hits, missions: c.totals.missions, streak: c.tier.streak })} · {t("search.marketCount", { n: c.markets })}
                    </div>
                  </div>
                  <div className="hidden sm:block">
                    <TierBadge tier={c.tier.key} multiplier={c.tier.multiplier} />
                  </div>
                  <div className="w-24 text-right">
                    <div className="font-extrabold tabular">${fmtUsd(c.earnings.earned + c.earnings.pending)}</div>
                    <div className="text-[11px] text-fg-3">{t("pages.rewards.earnedPending")}</div>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
