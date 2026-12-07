import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useEffect } from "react";
import { marketJsonLd, marketPath, marketSeo } from "@hypeline/shared";
import { useSeo } from "../lib/seo";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, ChevronLeft, ExternalLink, Eye, Gavel, Play, Share2, Swords, Users } from "lucide-react";
import { RULES } from "@hypeline/shared";
import { api, useMarket, type MarketFull } from "../lib/api";
import { useAccount } from "../lib/account";
import { bondTransfer, txErrorMessage } from "../lib/solana";
import { fmtCompact, fmtDate, fmtInt, fmtMoney, fmtPct, shortAddr } from "../lib/format";
import { ChanceChart, MetricsChart, SlideTabs, StatsPanel } from "../components/Charts";
import { ChannelLine, CreatorTag, DuelBar, IntegrityBadge, isSimTarget, MarketThumb, ProgressBar, StatusBadge, TimeLeft, useMetricLabel, useQuestion } from "../components/market";
import { OutcomesCard, RelatedMarkets } from "../components/MarketGroups";
import { ActivityTab, CommentsTab, IntegrityTab, RulesTab, SimLab, TimelineStepper } from "../components/MarketTabs";
import { TradePanel, useChainMarket } from "../components/TradePanel";
import { FeesCard } from "../components/FeesCard";
import { OrderBook } from "../components/OrderBook";
import { LiquidityCard } from "../components/LiquidityCard";
import { VoteCard } from "../components/VoteCard";
import { XLogo, XPostCard, XSourceCheck } from "../components/x";
import { useVideoPlayer } from "../components/VideoPlayer";
import { useNavVisibleState } from "../lib/navVisibility";
import { marketState } from "../vendor/pm-amm-helpers";
import { Badge, Button, Card, CountUp, cx, EmptyState, Modal, Skeleton, Thumb, UnderlineTabs } from "../components/ui";
import { useConfig } from "../lib/api";

const useConfigBond = () => useConfig().data?.treasury ?? null;

export function MarketPage() {
  const { id } = useParams();
  const { t } = useTranslation();
  const q = useMarket(Number(id));
  if (q.isLoading) return <MarketSkeleton />;
  if (!q.data)
    return (
      <EmptyState
        title={t("detail.notFound")}
        action={
          <Link to="/">
            <Button variant="secondary">{t("common.home")}</Button>
          </Link>
        }
      />
    );
  return <MarketView m={q.data} />;
}

function MarketView({ m }: { m: MarketFull }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { slug } = useParams();
  // keep one canonical, keyword-rich URL: /market/:id/:video-title-slug
  const canonical = marketPath(m);
  useEffect(() => {
    if (slug !== canonical.split("/").pop()) navigate(canonical + window.location.search, { replace: true });
  }, [slug, canonical, navigate]);
  const seo = marketSeo(m);
  useSeo({
    ...seo,
    image: `/og/market/${m.id}.png`,
    path: canonical,
    noindex: m.source === "simulation",
    jsonLd: marketJsonLd(m, new URL(canonical, window.location.origin).toString(), seo),
  });
  const question = useQuestion();
  const chain = useChainMarket(m.pda);
  const livePrice = chain.data ? marketState(chain.data).price : m.price;
  const [chart, setChart] = useState<"chance" | "progress">("chance");
  const [tab, setTab] = useState<"rules" | "integrity" | "activity" | "comments">("rules");
  const [sheet, setSheet] = useState<"yes" | "no" | null>(null);
  // below lg the trade panel lives in a sheet: open it when a book price is clicked
  useEffect(() => {
    const onPick = (e: Event) => {
      if (!window.matchMedia("(max-width: 1023px)").matches) return;
      setSheet((e as CustomEvent<{ outcome: "YES" | "NO" }>).detail.outcome === "YES" ? "yes" : "no");
    };
    window.addEventListener("hl:pick-price", onPick);
    return () => window.removeEventListener("hl:pick-price", onPick);
  }, []);
  const [disputeOpen, setDisputeOpen] = useState(false);
  const metric = useMetricLabel()(m.type);
  const duel = m.type === "video_duel" && !!m.versus;
  const isVideo = m.type === "video_views" || m.type === "video_duel";
  const first = m.history[0]?.price ?? m.modelProbability;
  const delta = livePrice - first;
  const ytUrl = m.x ? m.x.url : isVideo ? `https://www.youtube.com/watch?v=${m.targetId}` : `https://www.youtube.com/channel/${m.targetId}`;
  const sim = isSimTarget(m.targetId);
  const player = useVideoPlayer();
  const navShown = useNavVisibleState();
  const playable = !sim && isVideo;

  return (
    <div className="grid grid-cols-1 gap-x-6 gap-y-4 lg:grid-cols-[minmax(0,1fr)_360px]">
      {/* spans both columns so the trade panel starts level with the header card */}
      <Link to="/" className="inline-flex w-fit items-center gap-1 text-sm font-semibold text-fg-3 hover:text-fg lg:col-span-2">
        <ChevronLeft className="size-4" />
        {t("detail.back")}
      </Link>
      <div className="min-w-0 space-y-6">

        {/* header */}
        <div className="glass rise flex flex-col gap-4 rounded-[28px] p-3 sm:flex-row sm:p-4">
          <div className="relative aspect-video w-full shrink-0 overflow-hidden rounded-[20px] bg-surface-2 sm:w-60">
            <MarketThumb m={m} />
            <div className="absolute inset-0 bg-gradient-to-t from-black/50 to-transparent" />
            {sim && <Badge className="absolute bottom-2 left-2 !bg-warn !text-white">{t("common.simulation")}</Badge>}
            {playable && duel ? (
              // head-to-head: each half plays its own video
              <div className="absolute inset-0 grid grid-cols-2">
                {[
                  { id: m.targetId, title: m.title },
                  { id: m.versus!.targetId, title: m.versus!.title },
                ].map((v) => (
                  <button key={v.id} onClick={() => player.open(v.id, v.title)} className="group grid place-items-center" aria-label={`${t("detail.play")}: ${v.title}`}>
                    <span className="play-btn grid size-10 place-items-center rounded-full bg-white/20 text-white opacity-0 ring-1 ring-white/40 backdrop-blur-md transition duration-300 group-hover:scale-110 group-hover:opacity-100">
                      <Play className="ml-0.5 size-4 fill-white" />
                    </span>
                  </button>
                ))}
              </div>
            ) : playable ? (
              <button
                onClick={() => player.open(m.targetId, m.title)}
                className="group absolute inset-0 grid place-items-center"
                aria-label={t("detail.play")}
              >
                <span className="play-btn grid size-14 place-items-center rounded-full bg-white/20 text-white ring-1 ring-white/40 backdrop-blur-md transition duration-300 group-hover:scale-110 group-hover:bg-white/30 group-active:scale-95">
                  <Play className="ml-0.5 size-6 fill-white" />
                </span>
              </button>
            ) : (
              !sim && (
                <a href={ytUrl} target="_blank" rel="noreferrer" className="absolute inset-0 grid place-items-center opacity-0 transition hover:opacity-100" aria-label={t("detail.watch")}>
                  <span className="grid size-12 place-items-center rounded-full bg-black/55 text-white ring-1 ring-white/30 backdrop-blur-md">
                    <ExternalLink className="size-5" />
                  </span>
                </a>
              )
            )}
            {player.element}
          </div>
          <div className="min-w-0 flex-1 py-1">
            <div className="mb-2 flex flex-wrap items-center gap-1.5">
              <StatusBadge status={m.status} outcome={m.outcome} />
              <Badge>
                {m.x ? <XLogo size={11} /> : m.type === "video_duel" ? <Swords className="size-3" /> : m.type === "channel_subs" ? <Users className="size-3" /> : <Eye className="size-3" />}
                {t(`type.${m.type}`)}
              </Badge>
              <IntegrityBadge level={m.integrity.level} score={m.integrity.score} />
              <button
                className="ml-auto inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold text-fg-2 ring-1 ring-inset ring-line transition hover:bg-surface-2 hover:text-fg"
                onClick={() => {
                  void navigator.clipboard.writeText(window.location.href);
                  toast.success(t("detail.linkCopied"));
                }}
              >
                <Share2 className="size-3.5" />
                {t("detail.share")}
              </button>
            </div>
            <h1 className="mb-2 text-xl font-extrabold leading-tight tracking-tight sm:text-[26px]">{question(m)}</h1>
            {m.type === "video_views" && <p className="mb-3 line-clamp-1 text-sm text-fg-2">“{m.title}”</p>}
            {duel && (
              <div className="mb-3 space-y-0.5 text-sm text-fg-2">
                <p className="line-clamp-1">
                  <span className="mr-1 rounded bg-accent px-1 text-[10px] font-black text-white">A</span>“{m.title}” <span className="text-fg-3">· {m.channelTitle}</span>
                </p>
                <p className="line-clamp-1">
                  <span className="mr-1 rounded bg-[#f97316] px-1 text-[10px] font-black text-white">B</span>“{m.versus!.title}” <span className="text-fg-3">· {m.versus!.channelTitle}</span>
                </p>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-fg-2">
              <ChannelLine m={m} size={26} />
              <span className="inline-flex items-center gap-1.5 rounded-full bg-surface-2 py-1 pl-1.5 pr-3 text-xs ring-1 ring-inset ring-line">
                <span className="text-fg-3">{t("detail.proposer")}</span>
                <CreatorTag m={m} prefix={false} />
              </span>
              {!sim && (
                <a href={ytUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-accent hover:underline">
                  {m.x ? (m.x.kind === "x_post" ? t("x.openPost") : t("x.openProfile")) : t("detail.watch")} <ExternalLink className="size-3" />
                </a>
              )}
            </div>
          </div>
        </div>

        {m.vote && <VoteCard m={m} />}

        {/* X: the post / account as on X, and the two-source data check */}
        {m.x && (
          <div className="space-y-2">
            <XPostCard m={m} stats={m.stats} />
            {m.x.kind === "x_post" && <XSourceCheck series={m.series} />}
          </div>
        )}

        {/* live YouTube / X stats */}
        <StatsPanel stats={m.stats} series={m.series} type={m.type} versus={m.versus?.stats ?? null} versusSeries={m.versusSeries} />

        {/* proposed / disputed banner */}
        {(m.status === "proposed" || m.status === "disputed") && m.proposedOutcome && (
          <div className="glass flex flex-col gap-3 rounded-3xl p-4 ring-1 ring-warn/50 sm:flex-row sm:items-center">
            <AlertTriangle className="size-5 shrink-0 text-warn" />
            <div className="flex-1 text-sm">
              <div className="font-semibold">
                {t("detail.proposedBanner", { outcome: m.proposedOutcome.toUpperCase(), time: fmtDate(m.timeline.disputeEndTs) })}
              </div>
              {m.outcomeReason && <div className="text-fg-2">{t(`detail.reason.${m.outcomeReason}`, { defaultValue: m.outcomeReason })}</div>}
            </div>
            <Button variant="outline" size="sm" onClick={() => setDisputeOpen(true)}>
              <Gavel className="size-4" />
              {t("detail.dispute")}
            </Button>
          </div>
        )}

        {/* chart card */}
        <Card className="rise p-4 sm:p-5">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex items-baseline gap-2">
                <span className="text-4xl font-extrabold tracking-tight">
                  <CountUp value={livePrice * 100} format={(n) => `${Math.round(n)}%`} />
                </span>
                <span className="text-sm font-medium text-fg-3">{t("detail.chance")}</span>
                {Math.abs(delta) >= 0.005 && (
                  <span className={cx("rounded-full px-2 py-0.5 text-xs font-bold tabular", delta > 0 ? "bg-yes-soft text-yes" : "bg-no-soft text-no")}>
                    {delta > 0 ? "▲" : "▼"} {Math.abs(delta * 100).toFixed(1)}
                  </span>
                )}
              </div>
              {!duel && (
                <div className="mt-1 text-sm text-fg-2">
                  <span className="font-semibold text-fg tabular">{fmtInt(m.current)}</span> / {fmtInt(m.threshold)} {metric}
                </div>
              )}
            </div>
            <SlideTabs
              size="md"
              value={chart}
              onChange={setChart}
              items={[
                { value: "chance", label: t("detail.chartChance") },
                { value: "progress", label: t("detail.chartProgress") },
              ]}
            />
          </div>
          {duel ? (
            <div className="mb-5">
              <DuelBar m={m} />
            </div>
          ) : (
            <ProgressBar current={m.current} target={m.threshold} start={m.startValue} size="lg" className="mb-5" />
          )}
          {chart === "chance" ? (
            <ChanceChart history={m.history} current={livePrice} createdTs={m.timeline.createdTs} />
          ) : (
            <MetricsChart series={m.series} versusSeries={m.versusSeries} type={m.type} threshold={m.threshold} deadlineTs={m.timeline.deadlineTs} createdTs={m.timeline.createdTs} />
          )}
          <div className="mt-5 grid grid-cols-2 gap-4 border-t border-line pt-4 sm:grid-cols-4">
            <Stat label={t("detail.volume")} value={fmtMoney(m.volume)} />
            <Stat label={t("detail.traders")} value={fmtInt(m.traders)} />
            <Stat label={t("detail.deadline")} value={fmtDate(m.timeline.deadlineTs)} sub={<TimeLeft m={m} />} />
            <Stat label={t("detail.proposer")} value={<CreatorTag m={m} prefix={false} />} sub={`${t("detail.model")} ${fmtPct(m.modelProbability)}`} />
          </div>
        </Card>

        <OutcomesCard m={m} />

        {/* live: liquidity sits inside the order book card; afterwards the card still offers withdraw / redeem */}
        {m.status === "live" ? <OrderBook m={m} /> : <LiquidityCard m={m} />}

        <FeesCard m={m} />

        <Card className="p-4 sm:p-5">
          <TimelineStepper m={m} />
        </Card>

        <SimLab m={m} />

        <div>
          <UnderlineTabs
            value={tab}
            onChange={setTab}
            items={[
              { value: "rules", label: t("detail.tabs.rules") },
              { value: "integrity", label: <span className="flex items-center gap-1.5">{t("detail.tabs.integrity")} <IntegrityBadge level={m.integrity.level} compact /></span> },
              { value: "activity", label: t("detail.tabs.activity") },
              { value: "comments", label: t("detail.tabs.comments") },
            ]}
          />
          <div className="pt-4">
            {tab === "rules" && <RulesTab m={m} />}
            {tab === "integrity" && <IntegrityTab m={m} />}
            {tab === "activity" && <ActivityTab m={m} />}
            {tab === "comments" && <CommentsTab m={m} />}
          </div>
        </div>

        <RelatedMarkets m={m} />
      </div>

      {/* desktop trade panel */}
      <aside className="hidden lg:block">
        <div className="sticky top-20">
          <TradePanel m={m} />
        </div>
      </aside>

      {/* mobile trade bar + sheet */}
      {m.status === "live" && (
        <div
          className={cx(
            // docked to the bottom edge; on phones it rides above the tab bar while that is shown
            // (tab bar: 62px tall + 12px from the bottom + 8px gap → lift 72px), moving in sync with it
            "glass-strong fixed inset-x-2 bottom-[calc(12px+env(safe-area-inset-bottom))] z-30 flex gap-2 rounded-[22px] p-2.5 transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform lg:hidden",
            navShown ? "max-md:-translate-y-[72px]" : "translate-y-0",
          )}
        >
          <Button variant="yes" size="lg" className="flex-1" onClick={() => setSheet("yes")}>
            {t("trade.buy")} {t("trade.yes")} {(livePrice * 100).toFixed(0)}¢
          </Button>
          <Button variant="no" size="lg" className="flex-1" onClick={() => setSheet("no")}>
            {t("trade.buy")} {t("trade.no")} {((1 - livePrice) * 100).toFixed(0)}¢
          </Button>
        </div>
      )}
      <div className="lg:hidden">
        {m.status !== "live" && <TradePanel m={m} />}
      </div>
      <Modal open={!!sheet} onClose={() => setSheet(null)} title={question(m)}>
        {sheet && <TradePanel m={m} initialSide={sheet} onDone={() => setSheet(null)} />}
      </Modal>
      <DisputeModal m={m} open={disputeOpen} onClose={() => setDisputeOpen(false)} />
    </div>
  );
}

const Stat = ({ label, value, sub }: { label: string; value: React.ReactNode; sub?: React.ReactNode }) => (
  <div className="min-w-0">
    <div className="text-xs font-medium text-fg-3">{label}</div>
    <div className="truncate text-sm font-bold tabular">{value}</div>
    {sub && <div className="truncate text-xs text-fg-3">{sub}</div>}
  </div>
);

function DisputeModal({ m, open, onClose }: { m: MarketFull; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const acc = useAccount();
  const qc = useQueryClient();
  const treasury = useConfigBond();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onClose={onClose} title={t("detail.disputeTitle")}>
      <p className="mb-4 text-sm text-fg-2">{t("detail.disputeSub", { bond: RULES.disputeBond, reward: RULES.disputeReward })}</p>
      <textarea
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        maxLength={500}
        rows={4}
        placeholder={t("detail.disputeReason")}
        className="mb-4 w-full rounded-xl border border-line bg-surface-2 p-3 text-sm outline-none focus:border-accent"
      />
      <Button
        className="w-full"
        size="lg"
        loading={busy}
        disabled={reason.trim().length < 10 || !treasury}
        onClick={async () => {
          if (!(await acc.ensureSignedIn()) || !acc.publicKey) return toast.error(t("account.signInNeeded"));
          setBusy(true);
          try {
            const sig = await acc.sendTx(bondTransfer(acc.publicKey, treasury!, RULES.disputeBond));
            const d = await api<MarketFull>(`/markets/${m.id}/disputes`, { method: "POST", json: { reason, bondTx: sig } });
            qc.setQueryData(["market", m.id], (old: MarketFull | undefined) => (old ? { ...old, ...d } : d));
            toast.success(t("detail.disputed"));
            onClose();
          } catch (e) {
            const code = txErrorMessage(e);
            toast.error(t(`trade.errors.${code}`, { defaultValue: code }));
          } finally {
            setBusy(false);
          }
        }}
      >
        {t("detail.disputeSubmit")}
      </Button>
    </Modal>
  );
}

function MarketSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="space-y-6">
        <Skeleton className="h-4 w-24" />
        <div className="flex gap-4">
          <Skeleton className="hidden aspect-video w-44 sm:block" />
          <div className="flex-1 space-y-3">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-7 w-full" />
            <Skeleton className="h-4 w-60" />
          </div>
        </div>
        <Skeleton className="h-96 w-full" />
      </div>
      <Skeleton className="hidden h-96 lg:block" />
    </div>
  );
}
