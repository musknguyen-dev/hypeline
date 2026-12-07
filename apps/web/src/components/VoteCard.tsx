import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ChevronDown, Gavel, Info, Play, RotateCcw, Scale, ShieldAlert, Users } from "lucide-react";
import { solscanTx, VOTE } from "@hypeline/shared";
import { api, type MarketFull, type VoteView } from "../lib/api";
import { useAccount } from "../lib/account";
import { fmtDate, fmtDuration, fmtUsd, shortAddr } from "../lib/format";
import { Badge, Card, cx, useNow, WalletAvatar } from "./ui";

const pct = (n: number) => `${Math.round(n * 100)}%`;

/** Community integrity vote: live tally, ballot, rules and (if cancelled) the refunds. */
export function VoteCard({ m }: { m: MarketFull }) {
  const { t } = useTranslation();
  const acc = useAccount();
  const qc = useQueryClient();
  const now = useNow(1000);
  const [busy, setBusy] = useState<"continue" | "refund" | null>(null);
  const [rules, setRules] = useState(false);
  const v = m.vote;
  if (!v) return null;
  // closed automatically: either the flag was re-checked and cleared, or nobody had traded so there was no one
  // to ask (then the market stays flagged and the organic-counts rule applies at resolution)
  if (v.basis === ("dismissed" as VoteView["basis"])) {
    const stillFlagged = m.integrity.level === "flagged";
    return (
      <div className={cx("flex items-start gap-2.5 rounded-2xl px-4 py-3 text-xs text-fg-2 ring-1 ring-inset", stillFlagged ? "bg-no-soft/40 ring-no/25" : "bg-surface-2 ring-line")}>
        {stillFlagged ? <ShieldAlert className="mt-0.5 size-4 shrink-0 text-no" /> : <Info className="mt-0.5 size-4 shrink-0 text-accent" />}
        <span>
          <span className="font-semibold text-fg">{stillFlagged ? t("vote.flaggedNoVotersTitle") : t("vote.dismissedTitle")}</span>{" "}
          {stillFlagged ? t("vote.flaggedNoVotersSub", { score: m.integrity.score }) : t("vote.dismissedSub", { date: fmtDate(v.openedTs) })}
        </span>
      </div>
    );
  }
  const open = v.status === "open" && now < v.endsTs;
  const tl = v.tally;
  const total = tl.continueWeight + tl.refundWeight;
  const cShare = total > 0 ? tl.continueWeight / total : 0.5;
  const result = v.result ?? tl.result;

  const cast = async (choice: "continue" | "refund") => {
    if (!(await acc.ensureSignedIn())) return toast.error(t("account.signInNeeded"));
    setBusy(choice);
    try {
      const view = await api<VoteView>(`/markets/${m.id}/vote`, { method: "POST", json: { choice } });
      qc.setQueryData(["market", m.id], (old: MarketFull | undefined) => (old ? { ...old, vote: view } : old));
      toast.success(t("vote.cast"));
    } catch (e) {
      const msg = (e as Error).message;
      toast.error(t(`vote.err.${msg}`, { defaultValue: msg }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card className={cx("rise overflow-hidden p-0 ring-1", open ? "ring-warn/50" : result === "refund" ? "ring-no/40" : "ring-yes/40")}>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line p-4 sm:p-5" style={{ background: "color-mix(in srgb, var(--warn) 8%, transparent)" }}>
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-warn-soft text-warn">
            <Gavel className="size-5" />
          </span>
          <div>
            <h3 className="font-extrabold">{open ? t("vote.titleOpen") : t("vote.titleClosed")}</h3>
            <p className="text-sm text-fg-2">{t("vote.why", { score: v.triggerScore, threshold: VOTE.triggerScore })}</p>
          </div>
        </div>
        {open ? (
          <Badge tone="warn" className="!text-xs">
            {t("vote.endsIn", { t: fmtDuration(v.endsTs - now) })}
          </Badge>
        ) : (
          <Badge tone={result === "refund" ? "no" : "yes"} className="!text-xs">
            {result === "refund" ? t("vote.resultRefund") : t("vote.resultContinue")}
          </Badge>
        )}
      </div>

      <div className="space-y-4 p-4 sm:p-5">
        {/* signals that triggered it */}
        <div className="flex flex-wrap gap-1.5">
          {v.signals.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1 rounded-full bg-no-soft px-2.5 py-1 text-xs font-semibold text-no">
              <ShieldAlert className="size-3" />
              {t(`integrity.signal.${s.key}`)}
            </span>
          ))}
        </div>

        {/* tally */}
        <div>
          <div className="mb-1.5 flex items-center justify-between text-sm font-bold">
            <span className="flex items-center gap-1.5 text-yes">
              <Play className="size-3.5" />
              {t("vote.continue")} {pct(cShare)}
            </span>
            <span className="flex items-center gap-1.5 text-no">
              {t("vote.refund")} {pct(1 - cShare)}
              <RotateCcw className="size-3.5" />
            </span>
          </div>
          <div className="relative flex h-3 overflow-hidden rounded-full bg-surface-2 ring-1 ring-inset ring-line">
            <div className="h-full bg-yes transition-[width] duration-700" style={{ width: total ? pct(cShare) : "50%", opacity: total ? 1 : 0.25 }} />
            <div className="h-full flex-1 bg-no transition-[width] duration-700" style={{ opacity: total ? 1 : 0.25 }} />
            <span className="absolute inset-y-0 left-1/2 w-px bg-white/80" aria-hidden />
          </div>
          <div className="mt-1.5 flex flex-wrap justify-between gap-2 text-xs text-fg-3">
            <span>{t("vote.voters", { c: tl.continueVoters, r: tl.refundVoters, n: tl.eligibleVoters })}</span>
            <span className={cx(tl.quorumMet ? "text-yes" : "text-warn")}>
              {t("vote.participation", { p: pct(tl.participation), q: pct(VOTE.quorumWeight) })} · {tl.quorumMet ? t("vote.quorumOk") : t("vote.quorumNo")}
            </span>
          </div>
          {open && <p className="mt-1 text-xs text-fg-2">{t(`vote.ifNow.${tl.basis}`, { result: tl.result === "refund" ? t("vote.refund") : t("vote.continue") })}</p>}
        </div>

        {/* ballot */}
        {open && (
          <div className="rounded-2xl bg-surface-2 p-3">
            {!acc.address ? (
              <p className="text-sm text-fg-2">{t("vote.connect")}</p>
            ) : v.me && !v.me.eligible ? (
              <p className="text-sm text-fg-2">{t("vote.notEligible")}</p>
            ) : (
              <>
                <div className="mb-2 flex items-center justify-between text-xs text-fg-3">
                  <span>{v.me ? t("vote.yourWeight", { w: v.me.weight.toFixed(2), vol: fmtUsd(v.me.volume) }) : t("vote.signInToSee")}</span>
                  {v.me?.choice && <span className="font-semibold text-fg-2">{t("vote.youVoted", { c: v.me.choice === "refund" ? t("vote.refund") : t("vote.continue") })}</span>}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button onClick={() => cast("continue")} disabled={!!busy} className={cx("lg lg-yes h-11 rounded-full text-sm font-bold", v.me?.choice === "continue" && "is-on")}>
                    {busy === "continue" ? "…" : t("vote.voteContinue")}
                  </button>
                  <button onClick={() => cast("refund")} disabled={!!busy} className={cx("lg lg-no h-11 rounded-full text-sm font-bold", v.me?.choice === "refund" && "is-on")}>
                    {busy === "refund" ? "…" : t("vote.voteRefund")}
                  </button>
                </div>
                <p className="mt-2 text-[11px] text-fg-3">{t("vote.changeable")}</p>
              </>
            )}
          </div>
        )}

        {/* outcome details */}
        {!open && result === "continue" && <p className="text-sm text-fg-2">{t("vote.continuedNote")}</p>}
        {!open && result === "refund" && (
          <div className="space-y-2">
            <p className="text-sm text-fg-2">{m.status === "voided" ? t("vote.refundedNote") : t("vote.refundPendingNote", { date: fmtDate(m.timeline.closeTs) })}</p>
            {v.refunds.length > 0 && (
              <ul className="divide-y divide-line rounded-2xl bg-surface-2 px-3 text-xs">
                {v.refunds.map((r) => (
                  <li key={r.wallet} className="flex items-center gap-2 py-2">
                    <WalletAvatar address={r.wallet} size={18} />
                    <span className="font-mono">{shortAddr(r.wallet)}</span>
                    <span className="ml-auto text-fg-3">{t("vote.refundLine", { cost: fmtUsd(r.cost), shares: fmtUsd(r.shares) })}</span>
                    <span className="w-20 text-right font-bold tabular">${fmtUsd(r.amount)}</span>
                    {r.tx && r.tx !== "none" ? (
                      <a className="text-accent hover:underline" href={solscanTx(r.tx)} target="_blank" rel="noreferrer">
                        tx
                      </a>
                    ) : (
                      <span className="w-4" />
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* ballots (public) */}
        {v.ballots.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {v.ballots.map((b) => (
              <span key={b.wallet} title={`${b.wallet} · ${b.weight.toFixed(2)}`} className={cx("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold", b.choice === "continue" ? "bg-yes-soft text-yes" : "bg-no-soft text-no")}>
                <Users className="size-3" />
                {shortAddr(b.wallet)} · {b.weight.toFixed(1)}
              </span>
            ))}
          </div>
        )}

        {/* rules */}
        <button onClick={() => setRules((r) => !r)} className="flex w-full items-center justify-between text-left text-xs font-semibold text-fg-2 hover:text-fg">
          <span className="flex items-center gap-1.5">
            <Scale className="size-3.5" />
            {t("vote.rulesTitle")}
          </span>
          <ChevronDown className={cx("size-4 transition-transform", rules && "rotate-180")} />
        </button>
        {rules && (
          <ul className="rise space-y-1.5 text-xs leading-relaxed text-fg-2">
            {(["r1", "r2", "r3", "r4", "r5", "r6", "r7"] as const).map((k) => (
              <li key={k} className="flex gap-2">
                <Info className="mt-0.5 size-3 shrink-0 text-fg-3" />
                <span>
                  {t(`vote.${k}`, {
                    threshold: VOTE.triggerScore,
                    min: VOTE.minVoters,
                    quorum: pct(VOTE.quorumWeight),
                    delta: VOTE.reopenDelta,
                    minDur: Math.round(VOTE.minDurationSecs / 60),
                    maxDur: Math.round(VOTE.maxDurationSecs / 3600),
                  })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
