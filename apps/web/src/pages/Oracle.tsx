import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  Anchor,
  Ban,
  CheckCircle2,
  CircleDot,
  Database,
  ExternalLink,
  FileCheck2,
  Gavel,
  Hash,
  Layers,
  Radio,
  Search,
  ShieldCheck,
  Sparkles,
  Upload,
  Youtube,
} from "lucide-react";
import { marketPath, solscanAccount, solscanTx, type MarketDTO } from "@hypeline/shared";
import { api } from "../lib/api";
import { fmtCompact, fmtCount, fmtTarget, fmtRelative, fmtUsd, shortAddr } from "../lib/format";
import { useSeo } from "../lib/seo";
import { Button, Card, CopyButton, cx, EmptyState, Skeleton, Spinner, useNow, WalletAvatar } from "../components/ui";
import { MarketThumb, useQuestion } from "../components/market";
import { XLogo } from "../components/x";

type Stage = "submitted" | "trading" | "measuring" | "settled" | "rejected";
type Platform = "youtube" | "x" | "simulation";

interface OracleItem extends MarketDTO {
  stage: Stage;
  platform: Platform;
  lastError: string | null;
  createAttempts: number;
  creationFee: number;
  bondAmount: number;
  seedUsdc: number;
  oracle: { n: number; lastTs: number; head: string };
  records: { kind: string; tx: string | null; hash: string; ts: number }[];
}
interface OracleEvent {
  ts: number;
  kind: string;
  marketId: number | null;
  title: string;
  who: string | null;
  tx: string | null;
}
interface OracleFeed {
  now: number;
  keeper: string;
  programId: string;
  counts: Record<"all" | "submitted" | "onchain" | "trading" | "measuring" | "settled" | "rejected", number>;
  platforms: Record<Platform, number>;
  snapshots: { n: number; targets: number };
  records: { total: number; confirmed: number };
  anchor: { ts: number; head: string; targets: number; tx: string | null } | null;
  events: OracleEvent[];
  items: OracleItem[];
  total: number;
  nextOffset: number | null;
}

const PAGE = 20;
const STAGES: ("all" | Stage)[] = ["all", "submitted", "trading", "measuring", "settled", "rejected"];

/** Small external link to an explorer. */
function Ext({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={cx("inline-flex items-center gap-1 font-mono text-accent hover:underline", className)} onClick={(e) => e.stopPropagation()}>
      {children}
      <ExternalLink className="size-3 shrink-0" />
    </a>
  );
}

function PlatformIcon({ p, className }: { p: Platform; className?: string }) {
  if (p === "x") return <XLogo size={12} className={className} />;
  if (p === "youtube") return <Youtube className={cx("size-3.5 text-[#ff0033]", className)} />;
  return <Sparkles className={cx("size-3.5 text-fg-3", className)} />;
}

/** Submitted → on-chain → trading → measuring → settled, each step with its proof. */
function Pipeline({ m }: { m: OracleItem }) {
  const { t } = useTranslation();
  const order: Stage[] = ["submitted", "trading", "measuring", "settled"];
  const at = m.stage === "rejected" ? -1 : order.indexOf(m.stage);
  const steps = [
    { key: "submitted", label: t("oracle.step.submitted"), done: true, proof: m.bondTx ? <Ext href={solscanTx(m.bondTx)}>{t("oracle.proof.bond")}</Ext> : <span className="text-fg-3">{t("oracle.proof.byHypeline")}</span> },
    {
      key: "onchain",
      label: t("oracle.step.onchain"),
      done: !!m.pda,
      proof: m.createTx ? (
        <Ext href={solscanTx(m.createTx)}>{t("oracle.proof.createTx")}</Ext>
      ) : m.stage === "rejected" ? null : (
        <span className="inline-flex items-center gap-1 text-warn">
          <Spinner className="size-3" /> {m.lastError ? t("oracle.proof.retrying") : t("oracle.proof.queued")}
        </span>
      ),
    },
    { key: "trading", label: t("oracle.step.trading"), done: at >= 1, proof: m.pda ? <Ext href={solscanAccount(m.pda)}>{shortAddr(m.pda)}</Ext> : null },
    { key: "measuring", label: t("oracle.step.measuring"), done: at >= 2, proof: at >= 2 ? <span className="text-fg-2">{t(`status.${m.status}`, { defaultValue: m.status })}</span> : null },
    {
      key: "settled",
      label: t("oracle.step.settled"),
      done: at >= 3,
      proof: m.resolveTx ? <Ext href={solscanTx(m.resolveTx)}>{m.outcome ? m.outcome.toUpperCase() : t("oracle.proof.resolveTx")}</Ext> : m.status === "voided" ? <span className="text-fg-2">{t("oracle.proof.refunded")}</span> : null,
    },
  ];
  const current = m.stage === "submitted" ? 1 : m.stage === "trading" ? 2 : m.stage === "measuring" ? 3 : m.stage === "settled" ? 5 : -1;
  return (
    <ol className="grid grid-cols-5 gap-1">
      {steps.map((s, i) => {
        const live = i === current && m.stage !== "settled";
        return (
          <li key={s.key} className="min-w-0">
            <div className="flex items-center gap-1">
              <span
                className={cx(
                  "grid size-5 shrink-0 place-items-center rounded-full",
                  m.stage === "rejected" && i > 0 ? "bg-no/15 text-no" : s.done ? "bg-yes text-white" : live ? "bg-accent text-white" : "bg-surface-2 text-fg-3",
                )}
              >
                {m.stage === "rejected" && i > 0 ? <Ban className="size-3" /> : s.done ? <CheckCircle2 className="size-3.5" /> : live ? <CircleDot className="size-3 live-dot" /> : <span className="size-1.5 rounded-full bg-current" />}
              </span>
              {i < steps.length - 1 && <span className={cx("h-0.5 flex-1 rounded", s.done && steps[i + 1].done ? "bg-yes" : "bg-line")} />}
            </div>
            <div className="mt-1 truncate text-[11px] font-bold">{s.label}</div>
            <div className="truncate text-[11px]">{s.proof}</div>
          </li>
        );
      })}
    </ol>
  );
}

function Fact({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl bg-surface-2/70 px-2.5 py-2">
      <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-fg-3">
        {icon}
        {label}
      </div>
      <div className="mt-0.5 truncate text-xs font-semibold tabular">{children}</div>
    </div>
  );
}

function OracleCard({ m, highlight }: { m: OracleItem; highlight?: boolean }) {
  const { t } = useTranslation();
  const q = useQuestion();
  const nowS = useNow(5000);
  const score = m.integrity?.score ?? 0;
  const memo = m.records.filter((r) => r.tx);
  return (
    <Card className={cx("@container p-3.5 transition sm:p-4", highlight && "ring-2 ring-accent shadow-[0_0_0_6px_rgba(61,90,254,0.12)]")}>
      <div className="flex gap-3">
        <Link to={marketPath(m)} className="relative aspect-video w-28 shrink-0 overflow-hidden rounded-xl bg-surface-2 sm:w-36">
          <MarketThumb m={m} className="size-full object-cover" />
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-fg-3">
            <span className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 font-bold text-fg-2">
              <PlatformIcon p={m.platform} /> #{m.id}
            </span>
            <span className="inline-flex items-center gap-1">
              {m.proposer ? (
                <>
                  <WalletAvatar address={m.proposer} size={14} />
                  <Link to={`/profile/${m.proposer}`} className="font-semibold text-fg-2 hover:underline">
                    {m.proposerName || shortAddr(m.proposer)}
                  </Link>
                </>
              ) : (
                <span className="font-semibold text-fg-2">Hypeline</span>
              )}
            </span>
            <span>· {t("oracle.listed", { t: fmtRelative(m.timeline.createdTs, nowS) })}</span>
          </div>
          <Link to={marketPath(m)} className="mt-1 line-clamp-2 text-sm font-extrabold leading-snug hover:underline">
            {q(m)}
          </Link>
          <div className="mt-0.5 truncate text-xs text-fg-3">{m.x?.text || m.title}</div>
        </div>
      </div>

      <div className="mt-3">
        <Pipeline m={m} />
      </div>
      {m.stage === "rejected" && (m.outcomeReason || m.lastError) && (
        <div className="mt-2 rounded-lg bg-no/10 px-2.5 py-1.5 text-xs text-no">{m.outcomeReason || m.lastError}</div>
      )}

      <div className="mt-3 grid grid-cols-2 gap-1.5 @2xl:grid-cols-4">
        <Fact icon={<Radio className="size-3" />} label={t("oracle.fact.source")}>
          {t(`rules.sourceName.${m.source}`, { defaultValue: m.source })}
        </Fact>
        <Fact icon={<Database className="size-3" />} label={t("oracle.fact.readings")}>
          {m.oracle.n ? `${m.oracle.n} · ${fmtRelative(m.oracle.lastTs, nowS)}` : "—"}
        </Fact>
        <Fact icon={<Layers className="size-3" />} label={t("oracle.fact.progress")}>
          {m.type === "video_duel" ? "A vs B" : `${fmtCount(m.current, m.threshold)} / ${fmtTarget(m.threshold)}`}
        </Fact>
        <Fact icon={<ShieldCheck className="size-3" />} label={t("oracle.fact.integrity")}>
          <span className={score >= 60 ? "text-no" : score >= 30 ? "text-warn" : "text-yes"}>{score}/100</span>
        </Fact>
        <Fact icon={<Hash className="size-3" />} label={t("oracle.fact.head")}>
          {m.oracle.head ? (
            <span className="inline-flex items-center gap-1 font-mono">
              {m.oracle.head.slice(0, 10)}… <CopyButton text={m.oracle.head} />
            </span>
          ) : (
            "—"
          )}
        </Fact>
        <Fact icon={<FileCheck2 className="size-3" />} label={t("oracle.fact.records")}>
          {memo.length ? (
            <span className="inline-flex flex-wrap gap-1">
              {memo.slice(-3).map((r) => (
                <Ext key={r.hash} href={solscanTx(r.tx!)} className="font-sans">
                  {t(`oracle.kind.${r.kind}`, { defaultValue: r.kind })}
                </Ext>
              ))}
            </span>
          ) : (
            "—"
          )}
        </Fact>
        <Fact icon={<Gavel className="size-3" />} label={t("oracle.fact.bond")}>
          {m.bondAmount ? `$${fmtUsd(m.bondAmount)} · ${t(`oracle.bond.${m.bondStatus ?? "none"}`, { defaultValue: m.bondStatus ?? "—" })}` : "—"}
        </Fact>
        <Fact icon={<Upload className="size-3" />} label={t("oracle.fact.pool")}>
          ${fmtUsd(m.seedUsdc)} mUSDC
        </Fact>
      </div>
    </Card>
  );
}

const EVENT_ICON: Record<string, React.ReactNode> = {
  listed: <Upload className="size-3.5" />,
  terms: <FileCheck2 className="size-3.5" />,
  anchor: <Anchor className="size-3.5" />,
  resolved: <Gavel className="size-3.5" />,
};

function EventFeed({ events, now }: { events: OracleEvent[]; now: number }) {
  const { t } = useTranslation();
  return (
    <Card className="p-4">
      <h2 className="mb-2 flex items-center gap-2 font-extrabold">
        <span className="size-2 rounded-full bg-no live-dot" />
        {t("oracle.feed")}
      </h2>
      <ol className="divide-y divide-line">
        {events.map((e, i) => (
          <li key={`${e.kind}-${e.ts}-${i}`} className="flex items-start gap-2.5 py-2 text-xs">
            <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">{EVENT_ICON[e.kind] ?? <CircleDot className="size-3.5" />}</span>
            <div className="min-w-0 flex-1">
              <div className="font-semibold">
                {e.kind === "anchor"
                  ? t("oracle.event.anchor", { n: e.title })
                  : e.kind === "listed"
                    ? t("oracle.event.listed", { who: e.who ? shortAddr(e.who) : "Hypeline" })
                    : t("oracle.event.record", { kind: t(`oracle.kind.${e.kind}`, { defaultValue: e.kind }) })}
                {e.marketId != null && (
                  <Link to={`/market/${e.marketId}`} className="ml-1 text-accent hover:underline">
                    #{e.marketId}
                  </Link>
                )}
              </div>
              {e.kind !== "anchor" && e.title && <div className="truncate text-fg-3">{e.title}</div>}
            </div>
            <div className="shrink-0 text-right text-fg-3">
              <div>{fmtRelative(e.ts, now)}</div>
              {e.tx ? (
                <Ext href={solscanTx(e.tx)} className="text-[11px]">
                  tx
                </Ext>
              ) : e.kind === "listed" ? null : (
                <span className="text-[11px] text-warn">{t("oracle.pending")}</span>
              )}
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}

export function OraclePage() {
  const { t } = useTranslation();
  useSeo({ title: "Oracle – every market and its on-chain record, live | Hypeline", path: "/oracle" });
  const [params, setParams] = useSearchParams();
  const newId = Number(params.get("new")) || 0;
  const [stage, setStage] = useState<"all" | Stage>("all");
  const [platform, setPlatform] = useState<"all" | Platform>("all");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const nowS = useNow(5000);

  const qs = useMemo(() => new URLSearchParams({ stage, platform, q: search, offset: "0", limit: String(limit) }).toString(), [stage, platform, search, limit]);
  const feed = useQuery({ queryKey: ["oracle", qs], queryFn: () => api<OracleFeed>(`/oracle?${qs}`), refetchInterval: 5000, placeholderData: keepPreviousData });
  // the listing that was just submitted: polled on its own so it stays pinned while its pipeline fills in
  const mine = useQuery({
    queryKey: ["oracle-new", newId],
    queryFn: () => api<OracleFeed>(`/oracle?id=${newId}&limit=1`),
    enabled: newId > 0,
    refetchInterval: (q) => (q.state.data?.items[0]?.stage === "submitted" ? 3000 : 10_000),
  });
  const d = feed.data;
  const fresh = mine.data?.items[0];

  return (
    <div className="space-y-6">
      <section className="glass rise relative overflow-hidden rounded-[28px] p-6 sm:p-8">
        <div className="pointer-events-none absolute -right-16 -top-20 size-72 rounded-full bg-accent/15 blur-3xl" />
        <div className="relative">
          <div className="mb-1 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.14em] text-accent">
            <span className="size-2 rounded-full bg-no live-dot" /> {t("oracle.kicker")}
          </div>
          <h1 className="mb-2 text-3xl font-extrabold tracking-tight">{t("oracle.title")}</h1>
          <p className="max-w-2xl text-fg-2">{t("oracle.sub")}</p>
          {d && (
            <div className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
              {[
                { k: t("oracle.stat.listed"), v: d.counts.all },
                { k: t("oracle.stat.onchain"), v: d.counts.onchain },
                { k: t("oracle.stat.queued"), v: d.counts.submitted },
                { k: t("oracle.stat.readings"), v: fmtCompact(d.snapshots.n) },
                { k: t("oracle.stat.records"), v: `${d.records.confirmed}/${d.records.total}` },
                { k: t("oracle.stat.anchor"), v: d.anchor ? fmtRelative(d.anchor.ts, nowS) : "—" },
              ].map((s) => (
                <div key={s.k} className="rounded-2xl bg-surface-2/70 px-3 py-2.5">
                  <div className="text-[11px] font-bold uppercase tracking-wide text-fg-3">{s.k}</div>
                  <div className="text-xl font-extrabold tabular">{s.v}</div>
                </div>
              ))}
            </div>
          )}
          {d && (
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-3">
              <span>
                {t("oracle.keeper")} <Ext href={solscanAccount(d.keeper)}>{shortAddr(d.keeper)}</Ext>
              </span>
              <span>
                pm-AMM <Ext href={solscanAccount(d.programId)}>{shortAddr(d.programId)}</Ext>
              </span>
              {d.anchor?.tx && (
                <span>
                  {t("oracle.lastAnchor")} <Ext href={solscanTx(d.anchor.tx)}>{d.anchor.head.slice(0, 10)}…</Ext>
                </span>
              )}
            </div>
          )}
        </div>
      </section>

      {newId > 0 && (
        <section className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 font-extrabold">
              <Sparkles className="size-4 text-accent" /> {fresh?.stage === "submitted" ? t("oracle.yours.pending") : t("oracle.yours.live")}
            </h2>
            <div className="flex gap-2">
              {fresh && (
                <Link to={marketPath(fresh)}>
                  <Button size="sm">{t("oracle.yours.open")}</Button>
                </Link>
              )}
              <Button size="sm" variant="ghost" onClick={() => setParams({}, { replace: true })}>
                {t("oracle.yours.dismiss")}
              </Button>
            </div>
          </div>
          {fresh ? <OracleCard m={fresh} highlight /> : <Skeleton className="h-56" />}
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap gap-1">
              {STAGES.map((s) => (
                <button
                  key={s}
                  onClick={() => (setStage(s), setLimit(PAGE))}
                  className={cx("rounded-full px-3 py-1.5 text-xs font-bold transition", stage === s ? "bg-fg text-bg" : "bg-surface-2 text-fg-2 hover:text-fg")}
                >
                  {t(`oracle.stage.${s}`)}
                  {d && <span className="ml-1 opacity-60">{s === "all" ? d.counts.all : d.counts[s]}</span>}
                </button>
              ))}
            </div>
            <div className="ml-auto flex items-center gap-1">
              {(["all", "youtube", "x"] as const).map((p) => (
                <button
                  key={p}
                  onClick={() => (setPlatform(p), setLimit(PAGE))}
                  className={cx("inline-flex h-8 items-center gap-1 rounded-full px-3 text-xs font-bold transition", platform === p ? "bg-fg text-bg" : "bg-surface-2 text-fg-2 hover:text-fg")}
                >
                  {p !== "all" && <PlatformIcon p={p} className={platform === p && p === "x" ? "text-bg" : ""} />}
                  {p === "all" ? t("oracle.platform.all") : p === "x" ? "X" : "YouTube"}
                </button>
              ))}
            </div>
          </div>
          <label className="flex h-10 items-center gap-2 rounded-full bg-surface-2 px-4 text-sm">
            <Search className="size-4 text-fg-3" />
            <input value={search} onChange={(e) => (setSearch(e.target.value), setLimit(PAGE))} placeholder={t("oracle.search")} className="w-full bg-transparent outline-none" />
          </label>

          {!d ? (
            <Skeleton className="h-96" />
          ) : !d.items.length ? (
            <EmptyState title={t("oracle.empty")} />
          ) : (
            <>
              {d.items.map((m) => (
                <OracleCard key={m.id} m={m} highlight={m.id === newId} />
              ))}
              {d.nextOffset != null && (
                <div className="flex justify-center">
                  <Button variant="ghost" onClick={() => setLimit((n) => n + PAGE)}>
                    {t("oracle.more", { n: d.total - d.items.length })}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
        <aside className="space-y-4 lg:sticky lg:top-24 lg:self-start">
          {d ? <EventFeed events={d.events} now={nowS} /> : <Skeleton className="h-96" />}
          <Card className="p-4 text-xs leading-relaxed text-fg-2">
            <h3 className="mb-1 flex items-center gap-2 text-sm font-extrabold text-fg">
              <ShieldCheck className="size-4 text-accent" /> {t("oracle.how.title")}
            </h3>
            <ol className="list-decimal space-y-1 pl-4">
              <li>{t("oracle.how.1")}</li>
              <li>{t("oracle.how.2")}</li>
              <li>{t("oracle.how.3")}</li>
              <li>{t("oracle.how.4")}</li>
            </ol>
          </Card>
        </aside>
      </div>
    </div>
  );
}
