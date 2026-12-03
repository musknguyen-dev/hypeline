import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Anchor, Coins, ExternalLink, FileCheck2, Gavel, Landmark, Scale, ShieldCheck, Wallet } from "lucide-react";
import { solscanAccount, solscanTx } from "@hypeline/shared";
import { api } from "../lib/api";
import { fmtDate, fmtRelative, fmtUsd, shortAddr } from "../lib/format";
import { useSeo } from "../lib/seo";
import { Card, Skeleton } from "../components/ui";

interface Transparency {
  keeper: string;
  programId: string;
  usdcMint: string;
  balances: { sol: number; usdc: number } | null;
  fees: Record<string, number>;
  listing: Record<string, number>;
  refunds: { n: number; amount: number };
  payouts: { n: number; amount: number };
  votes: Record<string, number>;
  pool: number;
  statuses: { status: string; n: number }[];
  records: { total: number; confirmed: number; recent: { market_id: number | null; kind: string; hash: string; tx: string | null; ts: number }[] };
  anchors: { ts: number; head: string; targets: number; tx: string | null }[];
}

const Row = ({ k, v }: { k: string; v: React.ReactNode }) => (
  <div className="flex items-center justify-between gap-3 py-1.5 text-sm">
    <span className="text-fg-2">{k}</span>
    <span className="font-bold tabular">{v}</span>
  </div>
);

function Panel({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <Card className="p-5">
      <h2 className="mb-2 flex items-center gap-2 font-extrabold">
        <span className="grid size-8 place-items-center rounded-xl bg-accent-soft text-accent">{icon}</span>
        {title}
      </h2>
      <div className="divide-y divide-line">{children}</div>
    </Card>
  );
}

export function TransparencyPage() {
  const { t } = useTranslation();
  useSeo({ title: "Transparency – treasury, fees and on-chain records | Hypeline", path: "/transparency" });
  const q = useQuery({ queryKey: ["transparency"], queryFn: () => api<Transparency>("/transparency"), refetchInterval: 30_000 });
  const d = q.data;
  return (
    <div className="space-y-6">
      <section className="glass rise rounded-[28px] p-6 sm:p-8">
        <div className="mb-1 text-xs font-bold uppercase tracking-[0.14em] text-accent">{t("pages.transparency.kicker")}</div>
        <h1 className="mb-2 text-3xl font-extrabold tracking-tight">{t("pages.transparency.title")}</h1>
        <p className="max-w-2xl text-fg-2">{t("pages.transparency.sub")}</p>
      </section>

      {!d ? (
        <Skeleton className="h-96" />
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <Panel icon={<Landmark className="size-4" />} title={t("pages.transparency.treasury")}>
              <Row k="mUSDC" v={d.balances ? `$${fmtUsd(d.balances.usdc)}` : "—"} />
              <Row k="SOL" v={d.balances ? d.balances.sol.toFixed(3) : "—"} />
              <Row k={t("pages.transparency.pool")} v={`$${fmtUsd(d.pool)}`} />
              <Row
                k={t("pages.transparency.keeper")}
                v={
                  <a className="inline-flex items-center gap-1 font-mono text-accent hover:underline" href={solscanAccount(d.keeper)} target="_blank" rel="noreferrer">
                    {shortAddr(d.keeper)} <ExternalLink className="size-3" />
                  </a>
                }
              />
            </Panel>
            <Panel icon={<Coins className="size-4" />} title={t("pages.transparency.fees")}>
              <Row k={t("pages.transparency.volume")} v={`$${fmtUsd(d.fees.volume)}`} />
              <Row k={t("pages.transparency.feeTotal")} v={`$${fmtUsd(d.fees.fee)}`} />
              <Row k={t("fees.protocol")} v={`$${fmtUsd(d.fees.protocol)}`} />
              <Row k={t("fees.creator")} v={`$${fmtUsd(d.fees.creator)}`} />
              <Row k={t("fees.lister")} v={`$${fmtUsd(d.fees.lister)}`} />
              <Row k={t("fees.treasury")} v={`$${fmtUsd(d.fees.treasury)}`} />
            </Panel>
            <Panel icon={<Wallet className="size-4" />} title={t("pages.transparency.listing")}>
              <Row k={t("create.feeLine")} v={`$${fmtUsd(d.listing.creationFees)}`} />
              <Row k={t("pages.transparency.bondsHeld")} v={`$${fmtUsd(d.listing.bondsHeld)}`} />
              <Row k={t("pages.transparency.bondsRefunded")} v={`$${fmtUsd(d.listing.bondsRefunded)}`} />
              <Row k={t("pages.transparency.bondsSlashed")} v={`$${fmtUsd(d.listing.bondsSlashed)}`} />
            </Panel>
            <Panel icon={<Scale className="size-4" />} title={t("pages.transparency.payouts")}>
              <Row k={t("pages.transparency.refunds")} v={`$${fmtUsd(d.refunds.amount)} · ${d.refunds.n}`} />
              <Row k={t("pages.transparency.creatorPayouts")} v={`$${fmtUsd(d.payouts.amount)} · ${d.payouts.n}`} />
            </Panel>
            <Panel icon={<Gavel className="size-4" />} title={t("pages.transparency.votes")}>
              <Row k={t("pages.transparency.votesTotal")} v={d.votes.total ?? 0} />
              <Row k={t("vote.continue")} v={d.votes.continued ?? 0} />
              <Row k={t("vote.refund")} v={d.votes.refunded ?? 0} />
              <Row k={t("pages.transparency.votesOpen")} v={d.votes.open ?? 0} />
            </Panel>
            <Panel icon={<ShieldCheck className="size-4" />} title={t("pages.transparency.markets")}>
              {d.statuses.map((s) => (
                <Row key={s.status} k={t(`status.${s.status}`)} v={s.n} />
              ))}
            </Panel>
          </div>

          <Card className="p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 font-extrabold">
                <FileCheck2 className="size-5 text-accent" />
                {t("pages.transparency.records")}
              </h2>
              <span className="text-xs text-fg-3">{t("pages.transparency.recordsCount", { c: d.records.confirmed ?? 0, n: d.records.total ?? 0 })}</span>
            </div>
            <p className="mb-3 text-sm text-fg-2">{t("pages.transparency.recordsSub")}</p>
            <ul className="divide-y divide-line">
              {d.records.recent.map((r, i) => (
                <li key={i} className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-0.5 py-2.5 text-sm">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className={r.tx ? "size-2 shrink-0 rounded-full bg-yes" : "size-2 shrink-0 rounded-full bg-warn"} />
                    <span className="truncate font-semibold">{t(`pages.kinds.${r.kind}`, { defaultValue: r.kind })}</span>
                    {r.market_id ? (
                      <Link className="shrink-0 text-accent hover:underline" to={`/market/${r.market_id}`}>
                        #{r.market_id}
                      </Link>
                    ) : null}
                  </div>
                  <span className="text-right text-xs text-fg-3">{fmtRelative(r.ts)}</span>
                  <span className="truncate pl-4 font-mono text-xs text-fg-3">{r.hash}</span>
                  <span className="text-right text-xs">
                    {r.tx ? (
                      <a className="inline-flex items-center gap-1 text-accent hover:underline" href={solscanTx(r.tx)} target="_blank" rel="noreferrer">
                        Solscan <ExternalLink className="size-3" />
                      </a>
                    ) : (
                      <span className="text-warn">{t("pages.transparency.pending")}</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </Card>

          <div className="grid gap-4 md:grid-cols-2">
            <Card className="p-5">
              <h2 className="mb-3 flex items-center gap-2 font-extrabold">
                <Anchor className="size-5 text-accent" />
                {t("integrity.anchors")}
              </h2>
              <ul className="space-y-1.5 text-xs">
                {d.anchors.map((a) => (
                  <li key={a.ts} className="flex items-center justify-between gap-2">
                    <span className="text-fg-2">{fmtDate(a.ts)}</span>
                    <span className="truncate font-mono text-fg-3">{a.head.slice(0, 18)}… · {a.targets}</span>
                    {a.tx ? (
                      <a className="text-accent hover:underline" href={solscanTx(a.tx)} target="_blank" rel="noreferrer">
                        {shortAddr(a.tx)}
                      </a>
                    ) : (
                      <span>—</span>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
            <Card className="p-5 text-sm">
              <h2 className="mb-3 font-extrabold">{t("pages.transparency.contracts")}</h2>
              <Row k="pm-AMM program" v={<a className="font-mono text-accent hover:underline" href={solscanAccount(d.programId)} target="_blank" rel="noreferrer">{shortAddr(d.programId)}</a>} />
              <Row k="mUSDC mint" v={<a className="font-mono text-accent hover:underline" href={solscanAccount(d.usdcMint)} target="_blank" rel="noreferrer">{shortAddr(d.usdcMint)}</a>} />
              <Row k="Network" v="Solana devnet" />
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
