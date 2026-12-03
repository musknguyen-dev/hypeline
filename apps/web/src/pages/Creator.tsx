import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { BadgeCheck, Check, CircleAlert, Copy, ExternalLink, Gift, Lock, ShieldCheck, Trophy, Wallet } from "lucide-react";
import { CREATOR, FEE_OF_VOLUME, marketPath, solscanTx } from "@hypeline/shared";
import { api, useCreator, useMarkets } from "../lib/api";
import { useAccount } from "../lib/account";
import { fmtDate, fmtUsd, shortAddr } from "../lib/format";
import { useSeo } from "../lib/seo";
import { MarketCard, YouTubeMark } from "../components/market";
import { TierBadge } from "../components/creator";
import { Avatar, Badge, Button, Card, cx, EmptyState, Skeleton } from "../components/ui";

export function CreatorPage() {
  const { channelId = "" } = useParams();
  const { t } = useTranslation();
  const acc = useAccount();
  const qc = useQueryClient();
  const q = useCreator(channelId);
  const all = useMarkets(true);
  const [code, setCode] = useState<{ code: string; expiresTs: number } | null>(null);
  const [busy, setBusy] = useState<"code" | "check" | "claim" | null>(null);
  const p = q.data;
  useSeo({
    title: p ? `${p.channel.title} – Creator rewards & markets | Hypeline` : "Creator | Hypeline",
    description: p ? `${p.channel.title} on Hypeline: prediction markets on their YouTube videos, mission record and creator rewards.` : undefined,
    path: `/creator/${channelId}`,
  });
  const markets = useMemo(() => (all.data ?? []).filter((m) => p?.marketIds.includes(m.id)), [all.data, p]);

  if (q.isLoading) return <Skeleton className="h-72" />;
  if (!p) return <EmptyState title={t("creator.notFound")} />;

  const isOwner = !!acc.address && p.owner?.wallet === acc.address;
  const yt = p.channel.simulation ? null : `https://www.youtube.com/channel/${p.channel.id}`;
  const curIdx = CREATOR.tiers.findIndex((x) => x.key === p.tier.key);

  const refresh = () => qc.invalidateQueries({ queryKey: ["creator", channelId] });
  const run = async (k: "code" | "check" | "claim") => {
    if (!(await acc.ensureSignedIn())) return toast.error(t("account.signInNeeded"));
    setBusy(k);
    try {
      if (k === "code") setCode(await api(`/creators/${channelId}/verify`, { method: "POST" }));
      if (k === "check") {
        await api(`/creators/${channelId}/verify/check`, { method: "POST" });
        toast.success(t("creator.verified"));
        setCode(null);
        void refresh();
      }
      if (k === "claim") {
        const r = await api<{ amount: number; tx: string }>(`/creators/${channelId}/claim`, { method: "POST" });
        toast.success(t("creator.claimed", { amount: fmtUsd(r.amount) }), { action: { label: t("common.viewTx"), onClick: () => window.open(solscanTx(r.tx), "_blank") } });
        void refresh();
        void acc.refreshBalances();
      }
    } catch (e) {
      const msg = (e as Error).message;
      toast.error(t(`creator.err.${msg}`, { defaultValue: msg }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* header */}
      <Card className="rise flex flex-col gap-5 p-5 sm:flex-row sm:items-center sm:p-6">
        <span className="rounded-full bg-gradient-to-br from-accent to-accent-2 p-[2px] shadow-pop">
          <span className="block rounded-full bg-surface-solid p-[2px]">
            <Avatar src={p.channel.avatar} name={p.channel.title} size={72} />
          </span>
        </span>
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <h1 className="truncate text-2xl font-extrabold tracking-tight">{p.channel.title}</h1>
            <YouTubeMark />
            <TierBadge tier={p.tier.key} multiplier={p.tier.multiplier} size="lg" />
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-3">
            {p.owner ? (
              <span className="inline-flex items-center gap-1 font-semibold text-yes">
                <BadgeCheck className="size-4" />
                {t("creator.ownerVerified")}
                <Link to={`/profile/${p.owner.wallet}`} className="font-mono text-fg-2 hover:underline">
                  {p.ownerName ?? shortAddr(p.owner.wallet)}
                </Link>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1">
                <Lock className="size-3.5" />
                {t("creator.unclaimed")}
              </span>
            )}
            {yt && (
              <a href={yt} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-[#ff0033]">
                YouTube <ExternalLink className="size-3" />
              </a>
            )}
            {p.channel.simulation && <Badge tone="warn">{t("common.simulation")}</Badge>}
          </div>
        </div>
        <div className="grid grid-cols-3 gap-6 text-center sm:text-right">
          <Mini label={t("creator.missions")} value={String(p.totals.missions)} />
          <Mini label={t("creator.hitRate")} value={p.tier.window ? `${Math.round(p.tier.rate * 100)}%` : "—"} />
          <Mini label={t("creator.streak")} value={`${p.tier.streak}🔥`} />
        </div>
      </Card>

      {p.suspendedUntil && (
        <Card className="flex items-center gap-3 p-4 ring-1 ring-no/40">
          <CircleAlert className="size-5 shrink-0 text-no" />
          <p className="text-sm">{t("creator.suspended", { date: fmtDate(p.suspendedUntil), strikes: p.strikes })}</p>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-6">
          {/* tier ladder */}
          <Card className="p-5">
            <h2 className="mb-1 flex items-center gap-2 text-lg font-extrabold">
              <Trophy className="size-5 text-warn" />
              {t("creator.ladder")}
            </h2>
            <p className="mb-4 text-sm text-fg-2">{t("creator.ladderSub", { window: CREATOR.window })}</p>
            <ol className="grid gap-2 sm:grid-cols-4">
              {CREATOR.tiers.map((tier, i) => (
                <li
                  key={tier.key}
                  className={cx(
                    "rounded-2xl p-3 ring-1 ring-inset transition",
                    i === curIdx ? "bg-accent-soft ring-accent/40" : i < curIdx ? "bg-surface-2 ring-line" : "ring-line opacity-80",
                  )}
                >
                  <TierBadge tier={tier.key} multiplier={tier.multiplier} />
                  <div className="mt-2 text-xs text-fg-2">
                    {i === 0
                      ? t("creator.req0")
                      : t("creator.req", { hits: tier.minHits, rate: Math.round(tier.minRate * 100) })}
                    {tier.minStreak > 0 && <> · {t("creator.reqStreak", { n: tier.minStreak })}</>}
                  </div>
                  {i === curIdx && <div className="mt-1 text-[11px] font-bold text-accent">{t("creator.youAreHere")}</div>}
                </li>
              ))}
            </ol>
            {p.tier.next && (
              <p className="mt-3 text-xs text-fg-3">
                {t("creator.toNext", {
                  tier: t(`creator.tier.${p.tier.next.key}`),
                  hits: Math.max(0, p.tier.next.minHits - p.tier.hits),
                  rate: Math.round(p.tier.next.minRate * 100),
                })}
              </p>
            )}
          </Card>

          {/* missions */}
          <Card className="p-5">
            <h2 className="mb-3 text-lg font-extrabold">{t("creator.history")}</h2>
            {p.missions.length === 0 ? (
              <p className="text-sm text-fg-3">{t("creator.noMissions")}</p>
            ) : (
              <ul className="divide-y divide-line">
                {p.missions.map((x) => {
                  const mk = all.data?.find((m) => m.id === x.marketId);
                  return (
                    <li key={x.marketId} className="flex items-center gap-3 py-2.5 text-sm">
                      <Badge tone={x.result === "hit" ? "yes" : x.result === "miss" ? "neutral" : "no"}>{t(`creator.result.${x.result}`)}</Badge>
                      <Link to={mk ? marketPath(mk) : `/market/${x.marketId}`} className="min-w-0 flex-1 truncate font-medium hover:underline">
                        {mk?.title ?? `#${x.marketId}`}
                      </Link>
                      <span className="shrink-0 text-xs text-fg-3">{fmtDate(x.ts, false)}</span>
                      <span className={cx("w-24 shrink-0 text-right font-bold tabular", x.earned > 0 ? "text-yes" : "text-fg-3")}>
                        {x.earned > 0 ? `+$${fmtUsd(x.earned)}` : "—"}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>

        {/* earnings + ownership */}
        <div className="space-y-4 lg:sticky lg:top-20 lg:self-start">
          <Card className="p-5">
            <div className="mb-1 flex items-center gap-2 text-sm font-bold">
              <Gift className="size-4 text-accent" />
              {t("creator.claimable")}
            </div>
            <div className="text-4xl font-extrabold tabular">${fmtUsd(p.earnings.claimable)}</div>
            <div className="mt-3 grid grid-cols-3 gap-2 text-sm">
              <Mini label={t("creator.earned")} value={`$${fmtUsd(p.earnings.earned)}`} />
              <Mini label={t("creator.claimedTotal")} value={`$${fmtUsd(p.earnings.claimed)}`} />
              <Mini label={t("creator.pending")} value={`$${fmtUsd(p.earnings.pending)}`} />
            </div>
            <div className="mt-4">
              {isOwner ? (
                <Button className="w-full" size="lg" loading={busy === "claim"} disabled={p.earnings.claimable < CREATOR.minClaim} onClick={() => run("claim")}>
                  <Wallet className="size-4" />
                  {t("creator.claim")}
                </Button>
              ) : (
                <p className="rounded-2xl bg-surface-2 p-3 text-xs text-fg-2">{t("creator.onlyOwner")}</p>
              )}
            </div>
            <p className="mt-3 text-[11px] text-fg-3">{t("creator.poolNote", { pool: fmtUsd(p.pool), share: (FEE_OF_VOLUME.creator * 100).toFixed(1) })}</p>
          </Card>

          {!isOwner && (
            <Card className="p-5">
              <h3 className="mb-1 flex items-center gap-2 font-extrabold">
                <ShieldCheck className="size-5 text-accent" />
                {p.owner ? t("creator.transferTitle") : t("creator.verifyTitle")}
              </h3>
              <p className="mb-4 text-sm text-fg-2">{t("creator.verifySub")}</p>
              <ol className="space-y-3 text-sm">
                <Step n={1} done={!!acc.signedIn} text={t("creator.v1")} />
                <Step n={2} done={!!code} text={t("creator.v2")} />
                <Step n={3} done={false} text={t(p.channel.simulation ? "creator.v3sim" : "creator.v3")} />
                <Step n={4} done={false} text={t("creator.v4")} />
              </ol>
              {code && (
                <div className="mt-4 flex items-center gap-2 rounded-2xl bg-surface-2 p-3">
                  <code className="flex-1 break-all font-mono text-sm font-bold">{code.code}</code>
                  <button
                    onClick={() => navigator.clipboard.writeText(code.code).then(() => toast.success(t("common.copied")))}
                    className="lg lg-clear grid size-8 place-items-center rounded-full"
                    aria-label={t("common.copy")}
                  >
                    <Copy className="size-3.5" />
                  </button>
                </div>
              )}
              {code && <p className="mt-1 text-[11px] text-fg-3">{t("creator.codeExpires", { date: fmtDate(code.expiresTs) })}</p>}
              <div className="mt-4 flex gap-2">
                {!acc.address ? (
                  <Button className="flex-1" onClick={acc.openConnect}>
                    {t("account.connect")}
                  </Button>
                ) : (
                  <>
                    <Button className="flex-1" variant={code ? "secondary" : "primary"} loading={busy === "code"} onClick={() => run("code")}>
                      {code ? t("creator.newCode") : t("creator.getCode")}
                    </Button>
                    <Button className="flex-1" disabled={!code} loading={busy === "check"} onClick={() => run("check")}>
                      {t("creator.check")}
                    </Button>
                  </>
                )}
              </div>
            </Card>
          )}

          <Card className="p-5 text-xs leading-relaxed text-fg-2">
            <div className="mb-2 text-sm font-bold text-fg">{t("creator.rulesTitle")}</div>
            <ul className="space-y-1.5">
              {(["r1", "r2", "r3", "r4", "r5"] as const).map((k) => (
                <li key={k} className="flex gap-2">
                  <Check className="mt-0.5 size-3.5 shrink-0 text-accent" />
                  <span>
                    {t(`creator.${k}`, {
                      share: (FEE_OF_VOLUME.creator * 100).toFixed(1),
                      pool: Math.round(CREATOR.missToPool * 100),
                      strikes: CREATOR.strikesToSuspend,
                      days: CREATOR.strikeWindowDays,
                      suspend: CREATOR.suspendDays,
                      min: CREATOR.minClaim,
                    })}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>

      {markets.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-lg font-extrabold">{t("creator.markets")}</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {markets.map((m, i) => (
              <MarketCard key={m.id} m={m} index={i} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

const Mini = ({ label, value }: { label: string; value: string }) => (
  <div>
    <div className="text-[11px] font-semibold text-fg-3">{label}</div>
    <div className="text-lg font-extrabold tabular">{value}</div>
  </div>
);

function Step({ n, done, text }: { n: number; done: boolean; text: string }) {
  return (
    <li className="flex gap-3">
      <span className={cx("grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold", done ? "bg-yes text-white" : "bg-surface-2 text-fg-2")}>
        {done ? <Check className="size-3.5" /> : n}
      </span>
      <span className="text-fg-2">{text}</span>
    </li>
  );
}
