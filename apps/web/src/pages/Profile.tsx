import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowDownToLine, ExternalLink, UserRound } from "lucide-react";
import { solscanAccount } from "@hypeline/shared";
import { useMarkets, useProfile } from "../lib/api";
import { useAccount } from "../lib/account";
import { openDeposit } from "../lib/deposit";
import { useSeo } from "../lib/seo";
import { fmtCents, fmtDate, fmtMoney, fmtUsd, shortAddr } from "../lib/format";
import { MarketCard, useQuestion } from "../components/market";
import { TxLink } from "../components/MarketTabs";
import { Badge, Button, Card, CopyButton, EmptyState, Skeleton, UnderlineTabs, WalletAvatar } from "../components/ui";

export function ProfilePage() {
  const { wallet = "" } = useParams();
  const { t } = useTranslation();
  const me = useAccount();
  const profile = useProfile(wallet);
  const markets = useMarkets();
  const question = useQuestion();
  const [tab, setTab] = useState<"markets" | "activity">("markets");
  const seoName = profile.data ? profile.data.name ?? shortAddr(profile.data.wallet) : shortAddr(wallet);
  useSeo({
    title: `${seoName} – Prediction markets & trades | Hypeline`,
    description: `${seoName} on Hypeline: YouTube creator prediction markets created and traded on Solana.`,
    path: `/profile/${wallet}`,
  });

  const created = useMemo(() => {
    const ids = new Set(profile.data?.created.map((c) => c.id));
    return (markets.data ?? []).filter((m) => ids.has(m.id));
  }, [profile.data, markets.data]);

  if (profile.isLoading) return <Skeleton className="h-64" />;
  if (!profile.data) return <EmptyState icon={<UserRound className="size-8" />} title={t("profile.notFound")} />;
  const p = profile.data;
  const isMe = me.address === p.wallet;
  const name = p.name ?? shortAddr(p.wallet);

  return (
    <div className="space-y-6">
      <Card className="rise flex flex-col gap-5 p-5 sm:flex-row sm:items-center sm:p-6">
        {p.isHouse ? (
          <img src="/favicon.svg" alt="" className="size-20 rounded-[22px] shadow-pop" />
        ) : (
          <span className="rounded-full bg-gradient-to-br from-accent to-accent-2 p-[2px] shadow-pop">
            <span className="block rounded-full bg-surface-solid p-[2px]">
              <WalletAvatar address={p.wallet} size={72} />
            </span>
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <h1 className="truncate text-2xl font-extrabold tracking-tight">{name}</h1>
            {p.isHouse && <Badge tone="accent">{t("profile.official")}</Badge>}
            {isMe && <Badge tone="yes">{t("profile.you")}</Badge>}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-3">
            <span className="font-mono">{shortAddr(p.wallet)}</span>
            <CopyButton text={p.wallet} label={t("account.copyAddress")} />
            <a href={solscanAccount(p.wallet)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-fg">
              Solscan <ExternalLink className="size-3" />
            </a>
            {p.createdTs && <span>· {t("profile.joined", { date: fmtDate(p.createdTs, false) })}</span>}
          </div>
          {isMe && (
            <Button size="sm" className="mt-3" onClick={openDeposit}>
              <ArrowDownToLine className="size-3.5" />
              {t("deposit.button")}
            </Button>
          )}
        </div>
        <dl className="grid grid-cols-3 gap-6 text-center sm:text-right">
          <Stat label={t("profile.created")} value={String(created.length)} />
          <Stat label={t("profile.trades")} value={String(p.stats.trades)} />
          <Stat label={t("profile.volume")} value={fmtMoney(p.stats.volume)} />
        </dl>
      </Card>

      <UnderlineTabs
        value={tab}
        onChange={setTab}
        items={[
          { value: "markets", label: `${t("profile.marketsTab")} · ${created.length}` },
          { value: "activity", label: `${t("profile.activityTab")} · ${p.trades.length}` },
        ]}
      />

      {tab === "markets" &&
        (created.length === 0 ? (
          <EmptyState title={t("profile.noMarkets")} />
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {created.map((m, i) => (
              <MarketCard key={m.id} m={m} index={i} />
            ))}
          </div>
        ))}

      {tab === "activity" &&
        (p.trades.length === 0 ? (
          <EmptyState title={t("activity.empty")} />
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="text-left text-xs text-fg-3">
                <tr>
                  <th className="px-4 py-3 font-medium">{t("portfolio.market")}</th>
                  <th className="px-4 py-3 font-medium">{t("activity.side")}</th>
                  <th className="px-4 py-3 text-right font-medium">{t("activity.amount")}</th>
                  <th className="px-4 py-3 text-right font-medium">{t("activity.price")}</th>
                  <th className="px-4 py-3 text-right font-medium">{t("activity.tx")}</th>
                </tr>
              </thead>
              <tbody>
                {p.trades.map((x) => {
                  const m = markets.data?.find((mm) => mm.id === x.marketId);
                  return (
                    <tr key={x.sig} className="border-t border-line">
                      <td className="max-w-xs px-4 py-2.5">
                        <Link to={`/market/${x.marketId}`} className="line-clamp-1 font-medium hover:underline">
                          {m ? question(m) : `#${x.marketId}`}
                        </Link>
                      </td>
                      <td className="px-4 py-2.5">
                        <Badge tone={x.direction.endsWith("yes") ? "yes" : x.direction.endsWith("no") ? "no" : "neutral"}>{x.direction.replace("_", " ")}</Badge>
                      </td>
                      <td className="px-4 py-2.5 text-right tabular">${fmtUsd(Math.abs(x.usdc))}</td>
                      <td className="px-4 py-2.5 text-right tabular">{fmtCents(x.price)}</td>
                      <td className="px-4 py-2.5 text-right">
                        <TxLink sig={x.sig} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        ))}
    </div>
  );
}

const Stat = ({ label, value }: { label: string; value: string }) => (
  <div>
    <dt className="text-xs font-medium text-fg-3">{label}</dt>
    <dd className="text-xl font-extrabold tabular">{value}</dd>
  </div>
);
