import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, Check, ChevronDown, CircleDot, Download, ExternalLink, FileText, Scale, ShieldCheck, Sparkles } from "lucide-react";
import { INTEGRITY_LEVELS, RULES, solscanAccount, solscanTx, type IntegritySignal } from "@hypeline/shared";
import { api, useComments, useTrades, type MarketFull } from "../lib/api";
import { useAccount } from "../lib/account";
import { fmtCompact, fmtDate, fmtInt, fmtRelative, fmtUsd, shortAddr } from "../lib/format";
import { CreatorTag, IntegrityBadge, isSimTarget } from "./market";
import { XLogo } from "./x";
import { Link } from "react-router-dom";
import { Button, cx, EmptyState, useNow, WalletAvatar } from "./ui";

// ------------------------------------------------------------------ timeline

export function TimelineStepper({ m }: { m: MarketFull }) {
  const { t } = useTranslation();
  const now = useNow(5000);
  const tl = m.timeline;
  const steps = [
    { key: "open", ts: tl.createdTs },
    { key: "close", ts: tl.closeTs },
    { key: "deadline", ts: tl.deadlineTs },
    { key: "audit", ts: tl.auditEndTs },
    { key: "dispute", ts: tl.disputeEndTs },
    { key: "resolved", ts: null as number | null },
  ];
  const doneIdx = m.status === "resolved" ? steps.length : steps.filter((s) => s.ts !== null && now >= s.ts).length;
  return (
    <ol className="grid grid-cols-3 gap-y-4 sm:grid-cols-6">
      {steps.map((s, i) => {
        const done = i < doneIdx;
        const current = i === doneIdx;
        return (
          <li key={s.key} className="relative flex flex-col items-start pr-2">
            <div className="flex w-full items-center">
              <span
                className={cx(
                  "grid size-5 shrink-0 place-items-center rounded-full border-2",
                  done ? "border-yes bg-yes text-white" : current ? "border-accent bg-accent-soft" : "border-line-strong bg-surface",
                )}
              >
                {done ? <Check className="size-3" strokeWidth={3} /> : current ? <CircleDot className="size-3 text-accent" /> : null}
              </span>
              {i < steps.length - 1 && <span className={cx("ml-1 h-0.5 flex-1 rounded", done ? "bg-yes" : "bg-line")} />}
            </div>
            <div className={cx("mt-1.5 text-xs font-semibold", current ? "text-fg" : done ? "text-fg-2" : "text-fg-3")}>{t(`detail.timeline.${s.key}`)}</div>
            <div className="text-[11px] text-fg-3 tabular">{s.ts ? fmtDate(s.ts) : m.status === "resolved" ? "✓" : "—"}</div>
          </li>
        );
      })}
    </ol>
  );
}

// ------------------------------------------------------------------ rules

function RuleSection({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <section className="glass rounded-3xl p-4">
      <h3 className="mb-3 flex items-center gap-2 text-sm font-bold">
        {icon}
        {title}
      </h3>
      {children}
    </section>
  );
}

const Li = ({ children }: { children: ReactNode }) => (
  <li className="flex gap-2.5 text-sm leading-relaxed text-fg-2">
    <span className="mt-2 size-1.5 shrink-0 rounded-full bg-fg-3" />
    <span>{children}</span>
  </li>
);

export function RulesTab({ m }: { m: MarketFull }) {
  const { t } = useTranslation();
  const tl = m.timeline;
  const p = { flagged: INTEGRITY_LEVELS.flagged };
  // compact by default: the question and the three rules that matter most; everything else on demand
  const [full, setFull] = useState(false);
  const more = (
    <button
      onClick={() => setFull((v) => !v)}
      aria-expanded={full}
      className="lg lg-clear mx-auto flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold text-fg-2"
    >
      {full ? t("rules.showLess") : t("rules.showAll")}
      <ChevronDown className={cx("size-4 transition-transform duration-300", full && "rotate-180")} />
    </button>
  );
  if (!full)
    return (
      <div className="space-y-3">
        <RuleSection icon={<FileText className="size-4 text-accent" />} title={t("rules.market")}>
          <p className="mb-3 text-sm leading-relaxed">
            {t(`rules.${m.type}.q`, { title: m.title, versus: m.versus?.title ?? "", channel: m.channelTitle, target: fmtInt(m.threshold), deadline: fmtDate(tl.deadlineTs) })}
          </p>
          <ul className="space-y-2">
            <Li>{m.x ? t("x.rules.measure") : t("rules.list.measure")}</Li>
            <Li>{t("rules.list.close", { close: fmtDate(tl.closeTs) })}</Li>
            <Li>{t("rules.list.organic")}</Li>
          </ul>
        </RuleSection>
        {more}
      </div>
    );
  return (
    <div className="space-y-4">
      <RuleSection icon={<FileText className="size-4 text-accent" />} title={t("rules.market")}>
        <p className="mb-3 text-sm leading-relaxed">
          {t(`rules.${m.type}.q`, { title: m.title, versus: m.versus?.title ?? "", channel: m.channelTitle, target: fmtInt(m.threshold), deadline: fmtDate(tl.deadlineTs) })}
        </p>
        <ul className="space-y-2">
          <Li>{m.x ? t("x.rules.measure") : t("rules.list.measure")}</Li>
          {m.x && <Li>{t("x.rules.cadence")}</Li>}
          {m.x && <Li>{t("x.rules.deadline")}</Li>}
          <Li>{t("rules.list.close", { close: fmtDate(tl.closeTs) })}</Li>
          <Li>{t("rules.list.audit", { audit: fmtDate(tl.auditEndTs) })}</Li>
          <Li>{t("rules.list.organic")}</Li>
          <Li>{t("rules.list.unavailable")}</Li>
          <Li>{t("rules.list.dispute", { dispute: fmtDate(tl.disputeEndTs) })}</Li>
          <Li>
            <span className="font-semibold text-fg">{t(`rules.source.${m.source}`)}</span>
          </Li>
          <Li>{t("rules.list.source")}</Li>
        </ul>
      </RuleSection>
      <RuleSection icon={<Scale className="size-4 text-accent" />} title={t("rules.amm")}>
        <ul className="space-y-2">
          <Li>{t("rules.ammList.curve")}</Li>
          <Li>{t("rules.ammList.liquidity")}</Li>
          <Li>{t("rules.ammList.fee")}</Li>
          <Li>{t("rules.ammList.settle")}</Li>
          <Li>{t("rules.ammList.solvency")}</Li>
          <Li>{t("rules.ammList.open", { seed: RULES.seedLiquidity })}</Li>
          <Li>{t("rules.ammList.cap", { cap: RULES.payoutCapPerWallet })}</Li>
        </ul>
      </RuleSection>
      <RuleSection icon={<ShieldCheck className="size-4 text-accent" />} title={t("rules.integrity")}>
        <ul className="space-y-2">
          <Li>{m.x ? t("x.rules.engine") : t("rules.intList.engine")}</Li>
          {m.source === "youtube_rss" && <Li>{t("rules.intList.rss")}</Li>}
          {m.x && <Li>{t("x.rules.twoSources")}</Li>}
          <Li>{t("rules.intList.flag", p)}</Li>
          <Li>{t("rules.intList.bond", { bond: RULES.creatorBond })}</Li>
          <Li>{t("rules.intList.creatorBet")}</Li>
          <Li>{t("rules.intList.disputeBond", { bond: RULES.disputeBond, reward: RULES.disputeReward })}</Li>
          <Li>{t("rules.intList.refunds")}</Li>
          <Li>{t("rules.intList.devnet")}</Li>
        </ul>
      </RuleSection>
      <OnchainInfo m={m} />
      {more}
    </div>
  );
}

function OnchainInfo({ m }: { m: MarketFull }) {
  const { t } = useTranslation();
  const rows: [string, ReactNode][] = [];
  if (m.pda) rows.push([t("detail.onchain"), <a className="inline-flex items-center gap-1 text-accent hover:underline" href={solscanAccount(m.pda)} target="_blank" rel="noreferrer">{shortAddr(m.pda)} <ExternalLink className="size-3" /></a>]);
  if (m.createTx) rows.push([t("detail.createTx"), <TxLink sig={m.createTx} />]);
  if (m.resolveTx) rows.push([t("detail.resolveTx"), <TxLink sig={m.resolveTx} />]);
  rows.push([t("detail.proposer"), <CreatorTag m={m} prefix={false} />]);
  if (m.bondStatus) rows.push([t("detail.bond"), `${RULES.creatorBond} mUSDC · ${t(`detail.bondStatus.${m.bondStatus}`)}`]);
  return (
    <dl className="glass grid grid-cols-1 gap-x-6 gap-y-2 rounded-3xl p-4 text-sm sm:grid-cols-2">
      {rows.map(([k, v]) => (
        <div key={k} className="flex items-center justify-between gap-3">
          <dt className="text-fg-3">{k}</dt>
          <dd className="font-medium">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export const TxLink = ({ sig }: { sig: string }) => (
  <a className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-mono text-accent hover:underline" href={solscanTx(sig)} target="_blank" rel="noreferrer">
    {shortAddr(sig)} <ExternalLink className="size-3" />
  </a>
);

// ------------------------------------------------------------------ integrity

/**
 * The X engine's checks, one row each: what it looks for and whether it
 * fired on this market (with its severity), so a trader sees exactly why the
 * score is what it is.
 */
function XChecks({ m }: { m: MarketFull }) {
  const { t } = useTranslation();
  const post = m.x?.kind === "x_post";
  const keys = post ? (["velocity_spike", "x_mix", "x_reach", "audit_drop", "source_mismatch"] as const) : (["follower_spike", "audit_drop"] as const);
  const hit = new Map(m.integrity.signals.map((s) => [s.key, s]));
  const rounds = m.series.length;
  return (
    <div className="glass rounded-3xl p-4">
      <div className="mb-1 flex items-center gap-2 text-sm font-bold">
        <span className="grid size-6 place-items-center rounded-full bg-fg text-bg">
          <XLogo size={11} />
        </span>
        {t("x.checks.title")}
      </div>
      <p className="mb-3 text-xs text-fg-3">{t(post ? "x.checks.subPost" : "x.checks.subAccount", { rounds })}</p>
      <ul className="divide-y divide-line">
        {keys.map((k) => {
          const s = hit.get(k);
          return (
            <li key={k} className="flex items-start gap-3 py-2.5">
              <span className={cx("mt-0.5 grid size-6 shrink-0 place-items-center rounded-full", s ? (s.severity > 0.6 ? "bg-no-soft text-no" : "bg-warn-soft text-warn") : "bg-yes-soft text-yes")}>
                {s ? <AlertTriangle className="size-3.5" /> : <Check className="size-3.5" />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="font-semibold">{t(`x.checks.${k}.name`)}</span>
                  <span className={cx("shrink-0 text-xs font-bold", s ? (s.severity > 0.6 ? "text-no" : "text-warn") : "text-yes")}>
                    {s ? t("x.checks.fired", { pct: Math.round(s.severity * 100) }) : t("x.checks.pass")}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-fg-3">{t(`x.checks.${k}.how`)}</p>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function signalDetail(s: IntegritySignal, t: (k: string, o?: Record<string, unknown>) => string) {
  const per1k = (x: number) => (x * 1000).toFixed(1);
  switch (s.key) {
    case "like_ratio":
    case "comment_ratio":
      return t(`integrity.signalDetail.${s.key}`, { value: per1k(s.value), baseline: per1k(s.baseline) });
    case "audit_drop":
      return t("integrity.signalDetail.audit_drop", { value: `${(s.value * 100).toFixed(1)}%` });
    case "velocity_spike":
    case "sub_spike":
    case "follower_spike":
      return t(`integrity.signalDetail.${s.key === "follower_spike" ? "sub_spike" : s.key}`, { value: s.value.toFixed(1) });
    case "x_mix":
      return t("x.signalDetail.x_mix", { value: (s.value * 100).toFixed(1), baseline: (s.baseline * 100).toFixed(1) });
    case "x_reach":
      return t("x.signalDetail.x_reach", { value: s.value < 1 ? s.value.toFixed(3) : fmtCompact(s.value), baseline: s.baseline < 1 ? s.baseline.toFixed(3) : fmtCompact(s.baseline) });
    case "source_mismatch":
      return t("x.signalDetail.source_mismatch", { value: `${(s.value * 100).toFixed(1)}%` });
    default:
      return t("integrity.signalDetail.unavailable");
  }
}

export function IntegrityTab({ m }: { m: MarketFull }) {
  const { t } = useTranslation();
  const [verify, setVerify] = useState<{ ok: boolean; count: number; at?: number } | null>(null);
  const r = m.integrity;
  const color = r.level === "clean" ? "var(--yes)" : r.level === "watch" ? "var(--warn)" : "var(--no)";
  const snaps = [...m.series].reverse().slice(0, 12);
  return (
    <div className="space-y-4">
      <div className="glass flex flex-col gap-4 rounded-3xl p-4 sm:flex-row sm:items-center">
        <div className="relative grid size-24 shrink-0 place-items-center">
          <svg viewBox="0 0 36 36" className="absolute inset-0 -rotate-90">
            <circle cx="18" cy="18" r="15.5" fill="none" stroke="var(--surface-2)" strokeWidth="3" />
            <circle cx="18" cy="18" r="15.5" fill="none" stroke={color} strokeWidth="3" strokeLinecap="round" strokeDasharray={`${(r.score / 100) * 97.4} 97.4`} />
          </svg>
          <div className="text-center">
            <div className="text-2xl font-extrabold tabular">{r.score}</div>
            <div className="text-[10px] font-semibold text-fg-3">/ 100</div>
          </div>
        </div>
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex items-center gap-2">
            <span className="font-bold">{t("integrity.score")}</span>
            <IntegrityBadge level={r.level} />
          </div>
          <p className="text-sm text-fg-2">{t("integrity.scoreHint", { flagged: INTEGRITY_LEVELS.flagged })}</p>
          <p className="mt-1.5 text-xs text-fg-3">
            {t("rules.sourceLabel")}: <span className="font-semibold text-fg-2">{t(`rules.sourceName.${m.source}`)}</span>
          </p>
        </div>
      </div>

      {m.x && <XChecks m={m} />}

      <div className="glass rounded-3xl p-4">
        <div className="mb-3 text-sm font-bold">{t("integrity.signals")}</div>
        {r.signals.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-yes">
            <ShieldCheck className="size-4" />
            {t("integrity.noSignals")}
          </p>
        ) : (
          <ul className="space-y-3">
            {r.signals.map((s) => (
              <li key={s.key}>
                <div className="mb-1 flex items-center justify-between gap-3 text-sm">
                  <span className="font-semibold">{t(`integrity.signal.${s.key}`, { defaultValue: t(`x.signal.${s.key}`) })}</span>
                  <span className="shrink-0 text-xs text-fg-3">{s.ts ? fmtDate(s.ts) : ""}</span>
                </div>
                <div className="flex items-center gap-3">
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2">
                    <div className="h-full rounded-full" style={{ width: `${s.severity * 100}%`, background: s.severity > 0.6 ? "var(--no)" : "var(--warn)" }} />
                  </div>
                  <span className="w-40 shrink-0 text-right text-xs text-fg-2">{signalDetail(s, t)}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="glass rounded-3xl p-4">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-bold">{t("integrity.snapshots")}</span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={async () => setVerify(await api(`/markets/${m.id}/verify`))}
            >
              <ShieldCheck className="size-3.5" />
              {t("integrity.verify")}
            </Button>
            <a href={`/api/markets/${m.id}/snapshots.csv`}>
              <Button size="sm" variant="secondary">
                <Download className="size-3.5" />
                CSV
              </Button>
            </a>
          </div>
        </div>
        <p className="mb-3 text-xs text-fg-3">{t("integrity.snapshotsHint")}</p>
        {verify && (
          <p className={cx("mb-3 rounded-lg px-3 py-2 text-xs font-semibold", verify.ok ? "bg-yes-soft text-yes" : "bg-no-soft text-no")}>
            {verify.ok ? t("integrity.verified", { count: verify.count }) : t("integrity.broken", { at: fmtDate(verify.at ?? 0) })}
          </p>
        )}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[480px] text-xs">
            <thead className="text-left text-fg-3">
              {m.x?.kind === "x_post" ? (
                <tr>
                  <th className="py-1.5 font-medium">{t("integrity.time")}</th>
                  <th className="py-1.5 text-right font-medium">{t("x.stat.likes")}</th>
                  <th className="py-1.5 text-right font-medium" title={t("x.altLikesHint")}>
                    <span className="inline-flex items-center gap-1">
                      <XLogo size={9} /> {t("x.altLikes")}
                    </span>
                  </th>
                  <th className="py-1.5 text-right font-medium">{t("x.stat.reposts")}</th>
                  <th className="py-1.5 text-right font-medium">{t("x.stat.comments")}</th>
                  <th className="py-1.5 text-right font-medium">{t("x.stat.views")}</th>
                </tr>
              ) : m.x ? (
                <tr>
                  <th className="py-1.5 font-medium">{t("integrity.time")}</th>
                  <th className="py-1.5 text-right font-medium">{t("x.stat.followers")}</th>
                </tr>
              ) : (
              <tr>
                <th className="py-1.5 font-medium">{t("integrity.time")}</th>
                <th className="py-1.5 text-right font-medium">{m.type === "channel_subs" ? t("card.subs") : t("card.views")}</th>
                {m.type !== "channel_subs" && m.type !== "channel_views" && <th className="py-1.5 text-right font-medium">Likes</th>}
                {m.type !== "channel_subs" && m.type !== "channel_views" && <th className="py-1.5 text-right font-medium">Comments</th>}
              </tr>
              )}
            </thead>
            <tbody className="tabular">
              {m.x?.kind === "x_post"
                ? snaps.map((s) => {
                    const off = s.altLikes != null && Math.abs(s.likes - s.altLikes) / Math.max(s.likes, 1) > 0.03;
                    return (
                      <tr key={s.ts} className="border-t border-line">
                        <td className="py-1.5 text-fg-2">{fmtDate(s.ts)}</td>
                        <td className="py-1.5 text-right font-semibold">{fmtInt(s.likes)}</td>
                        <td className={cx("py-1.5 text-right", off ? "font-semibold text-warn" : "text-fg-3")}>{s.altLikes != null ? fmtInt(s.altLikes) : "—"}</td>
                        <td className="py-1.5 text-right">{fmtInt(s.reposts ?? 0)}</td>
                        <td className="py-1.5 text-right">{fmtInt(s.comments)}</td>
                        <td className="py-1.5 text-right">{s.views ? fmtInt(s.views) : "—"}</td>
                      </tr>
                    );
                  })
                : m.x
                ? snaps.map((s) => (
                    <tr key={s.ts} className="border-t border-line">
                      <td className="py-1.5 text-fg-2">{fmtDate(s.ts)}</td>
                      <td className="py-1.5 text-right font-semibold">{fmtInt(s.subs)}</td>
                    </tr>
                  ))
                : snaps.map((s) => (
                <tr key={s.ts} className="border-t border-line">
                  <td className="py-1.5 text-fg-2">{fmtDate(s.ts)}</td>
                  <td className="py-1.5 text-right font-semibold">{fmtInt(m.type === "channel_subs" ? s.subs : s.views)}</td>
                  {m.type !== "channel_subs" && m.type !== "channel_views" && <td className="py-1.5 text-right">{fmtInt(s.likes)}</td>}
                  {m.type !== "channel_subs" && m.type !== "channel_views" && <td className="py-1.5 text-right">{fmtInt(s.comments)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <OnchainTrail marketId={m.id} />

      <div className="glass rounded-3xl p-4">
        <div className="mb-3 text-sm font-bold">{t("integrity.anchors")}</div>
        {m.anchors.length === 0 ? (
          <p className="text-sm text-fg-3">{t("integrity.noAnchors")}</p>
        ) : (
          <ul className="space-y-1.5 text-xs">
            {m.anchors.map((a) => (
              <li key={a.ts} className="flex items-center justify-between gap-3">
                <span className="shrink-0 whitespace-nowrap text-fg-2">{fmtDate(a.ts)}</span>
                <span className="min-w-0 truncate font-mono text-fg-3">{a.head.slice(0, 16)}…</span>
                {a.tx ? <TxLink sig={a.tx} /> : <span className="text-fg-3">—</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ on-chain trail

interface OnchainRecord {
  kind: string;
  payload: unknown;
  hash: string;
  memo: string;
  tx: string | null;
  ts: number;
}

/** Same canonical JSON as the server (sorted keys), so anyone can re-hash a record. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v ?? null);
}
async function sha256Hex(text: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function OnchainTrail({ marketId }: { marketId: number }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["onchain", marketId], queryFn: () => api<OnchainRecord[]>(`/markets/${marketId}/onchain`), refetchInterval: 30_000 });
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [open, setOpen] = useState<string | null>(null);
  const verifyAll = async () => {
    const out: Record<string, boolean> = {};
    for (const r of q.data ?? []) out[r.hash] = (await sha256Hex(canonical(r.payload))) === r.hash;
    setChecked(out);
    const bad = Object.values(out).filter((v) => !v).length;
    if (bad) toast.error(t("onchain.mismatch", { n: bad }));
    else toast.success(t("onchain.allMatch", { n: Object.keys(out).length }));
  };
  const recs = q.data ?? [];
  return (
    <div className="glass rounded-3xl p-4">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-bold">
          <ShieldCheck className="size-4 text-accent" />
          {t("onchain.title")}
        </div>
        {recs.length > 0 && (
          <Button size="sm" variant="secondary" onClick={verifyAll}>
            <Check className="size-3.5" />
            {t("onchain.verify")}
          </Button>
        )}
      </div>
      <p className="mb-3 text-xs text-fg-3">{t("onchain.sub")}</p>
      {recs.length === 0 ? (
        <p className="text-sm text-fg-3">{t("onchain.empty")}</p>
      ) : (
        <ol className="relative space-y-2 border-l border-line pl-4">
          {recs.map((r) => (
            <li key={r.hash} className="relative">
              <span className={cx("absolute -left-[21px] top-1.5 size-2.5 rounded-full ring-4 ring-surface-solid", r.tx ? "bg-yes" : "bg-warn")} />
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                <button className="font-semibold hover:text-accent" onClick={() => setOpen(open === r.hash ? null : r.hash)}>
                  {t(`pages.kinds.${r.kind}`, { defaultValue: r.kind })}
                </button>
                <span className="text-xs text-fg-3">{fmtRelative(r.ts)}</span>
                {checked[r.hash] !== undefined && (
                  <span className={cx("rounded-full px-1.5 py-0.5 text-[10px] font-bold", checked[r.hash] ? "bg-yes-soft text-yes" : "bg-no-soft text-no")}>
                    {checked[r.hash] ? t("onchain.match") : t("onchain.noMatch")}
                  </span>
                )}
                <span className="ml-auto">{r.tx ? <TxLink sig={r.tx} /> : <span className="text-xs text-warn">{t("pages.transparency.pending")}</span>}</span>
              </div>
              <div className="truncate font-mono text-[11px] text-fg-3">{r.hash}</div>
              {open === r.hash && (
                <pre className="mt-1.5 max-h-56 overflow-auto rounded-xl bg-surface-2 p-3 text-[11px] leading-relaxed">{JSON.stringify(r.payload, null, 2)}</pre>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ activity

export function ActivityTab({ m }: { m: MarketFull }) {
  const { t } = useTranslation();
  const trades = useTrades(m.id);
  if (!trades.data?.length) return <EmptyState title={t("activity.empty")} />;
  return (
    <ul className="divide-y divide-line">
      {trades.data.map((x) => {
        const buy = x.direction.startsWith("buy");
        const yes = x.direction.endsWith("yes");
        const claim = x.direction === "claim";
        return (
          <li key={x.sig} className="flex items-center gap-3 py-2.5 text-sm">
            <WalletAvatar address={x.wallet} size={28} />
            <div className="min-w-0 flex-1">
              <Link to={`/profile/${x.wallet}`} className="font-semibold hover:text-accent hover:underline">{shortAddr(x.wallet)}</Link>{" "}
              <span className="text-fg-2">{claim ? t("activity.claimed") : buy ? t("activity.bought") : t("activity.sold")}</span>{" "}
              {!claim && (
                <span className={cx("font-bold", yes ? "text-yes" : "text-no")}>
                  {fmtUsd(x.tokens)} {yes ? t("common.yes") : t("common.no")}
                </span>
              )}{" "}
              <span className="text-fg-2">
                {t("activity.at")} {(x.price * 100).toFixed(1)}¢ (${fmtUsd(Math.abs(x.usdc))})
              </span>
            </div>
            <a href={solscanTx(x.sig)} target="_blank" rel="noreferrer" className="shrink-0 text-xs text-fg-3 hover:text-accent">
              {fmtRelative(x.ts)}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

// ------------------------------------------------------------------ comments

export function CommentsTab({ m }: { m: MarketFull }) {
  const { t } = useTranslation();
  const acc = useAccount();
  const qc = useQueryClient();
  const comments = useComments(m.id);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div>
      <form
        className="mb-4 flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!(await acc.ensureSignedIn())) return toast.error(t("account.signInNeeded"));
          setBusy(true);
          try {
            const list = await api(`/markets/${m.id}/comments`, { method: "POST", json: { body } });
            qc.setQueryData(["comments", m.id], list);
            setBody("");
          } catch (err) {
            toast.error((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <input
          value={body}
          maxLength={500}
          onChange={(e) => setBody(e.target.value)}
          placeholder={acc.signedIn ? t("comments.placeholder") : t("comments.signIn")}
          className="h-11 min-w-0 flex-1 rounded-xl border border-line bg-surface-2 px-3 text-sm outline-none focus:border-accent focus:bg-surface"
        />
        <Button disabled={!body.trim()} loading={busy}>
          {t("comments.post")}
        </Button>
      </form>
      {!comments.data?.length ? (
        <EmptyState title={t("comments.empty")} />
      ) : (
        <ul className="space-y-4">
          {comments.data.map((c) => (
            <li key={c.id} className="flex gap-3">
              <WalletAvatar address={c.wallet} size={32} />
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm">
                  <Link to={`/profile/${c.wallet}`} className="font-semibold hover:text-accent hover:underline">{c.name ?? shortAddr(c.wallet)}</Link>
                  <span className="text-xs text-fg-3">{fmtRelative(c.ts)}</span>
                </div>
                <p className="whitespace-pre-wrap break-words text-sm text-fg-2">{c.body}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ simulation lab

export function SimLab({ m }: { m: MarketFull }) {
  const { t } = useTranslation();
  const acc = useAccount();
  const [busy, setBusy] = useState<string | null>(null);
  if (!isSimTarget(m.targetId) || m.status === "resolved") return null;
  const views = Math.round(Math.max(m.current * 0.25, 20_000) / 1000) * 1000;
  const subs = Math.round(Math.max(m.current * 0.06, 1000) / 100) * 100;
  const run = async (kind: string, path: string, json?: unknown) => {
    if (!(await acc.ensureSignedIn())) return toast.error(t("account.signInNeeded"));
    setBusy(kind);
    try {
      await api(path, { method: "POST", json: json ?? {} });
      toast.success(kind === "purge" ? t("sim.purged") : t("sim.done"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="rounded-2xl border border-dashed border-warn bg-warn-soft/50 p-4">
      <div className="mb-1 flex items-center gap-2 text-sm font-bold text-warn">
        <Sparkles className="size-4" />
        {t("sim.title")}
      </div>
      <p className="mb-3 text-xs text-fg-2">{t("sim.sub")}</p>
      <div className="flex flex-wrap gap-2">
        {m.type !== "channel_subs" ? (
          <Button size="sm" variant="outline" loading={busy === "views"} onClick={() => run("views", `/sim/${m.targetId}/inject`, { views, subs: 0 })}>
            {t("sim.buyViews", { n: fmtCompact(views) })}
          </Button>
        ) : (
          <Button size="sm" variant="outline" loading={busy === "subs"} onClick={() => run("subs", `/sim/${m.targetId}/inject`, { views: 0, subs })}>
            {t("sim.buySubs", { n: fmtCompact(subs) })}
          </Button>
        )}
        <Button size="sm" variant="ghost" loading={busy === "purge"} onClick={() => run("purge", `/sim/${m.targetId}/purge`)}>
          {t("sim.purge")}
        </Button>
      </div>
    </div>
  );
}
