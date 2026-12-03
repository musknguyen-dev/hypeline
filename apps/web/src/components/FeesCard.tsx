import { useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowRight, BadgeCheck, ChevronDown, Coins, Info, Lock } from "lucide-react";
import { FEE_OF_VOLUME, FEES } from "@hypeline/shared";
import type { MarketFull } from "../lib/api";
import { fmtUsd, shortAddr } from "../lib/format";
import { TierBadge } from "./creator";
import { Card, cx } from "./ui";

const pct = (n: number, d = 1) => `${(n * 100).toFixed(d)}%`;

/** Where every cent of the 2% trading fee goes, plus this market's creator reward escrow. */
export function FeesCard({ m }: { m: MarketFull }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const f = m.fees;
  const listerToTreasury = !m.proposer; // house-listed: the lister share stays in the treasury
  const parts = [
    { k: "protocol", color: "#94a3b8", share: FEES.protocolShare, amount: f.protocol, ofVol: FEE_OF_VOLUME.protocol },
    { k: "creator", color: "var(--accent)", share: FEES.authorityShare * FEES.split.creator, amount: f.creator, ofVol: FEE_OF_VOLUME.creator },
    { k: "lister", color: "#f59e0b", share: FEES.authorityShare * FEES.split.lister, amount: f.lister, ofVol: FEE_OF_VOLUME.lister },
    { k: "treasury", color: "#14b8a6", share: FEES.authorityShare * FEES.split.treasury, amount: f.treasury, ofVol: FEE_OF_VOLUME.treasury },
  ];
  const mission = f.mission;
  const c = m.creator;
  const escrowNow = mission ? mission.earned || mission.escrow : f.creator;
  return (
    <Card className="p-4 sm:p-5">
      {/* compact summary: total, split bar, creator escrow; everything else behind "Details" */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-sm font-extrabold">
            <Coins className="size-4 text-accent" />
            {t("fees.title")}
          </h3>
          <p className="text-[11px] text-fg-3">{t("fees.fromVolume", { v: fmtUsd(f.volume), n: f.trades })}</p>
        </div>
        <div className="flex items-center gap-3">
          <div className="text-right">
            <div className="text-lg font-extrabold leading-tight tabular">${fmtUsd(f.fee)}</div>
            <div className="text-[11px] text-fg-3">{t("fees.sub", { rate: pct(FEES.totalBps / 10_000, 0) })}</div>
          </div>
          <button
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold text-fg-2 ring-1 ring-inset ring-line transition hover:bg-surface-2 hover:text-fg"
          >
            {open ? t("fees.hide") : t("fees.details")}
            <ChevronDown className={cx("size-3.5 transition-transform", open && "rotate-180")} />
          </button>
        </div>
      </div>

      <div className="mt-3 flex h-2 overflow-hidden rounded-full ring-1 ring-inset ring-line">
        {parts.map((p) => (
          <div key={p.k} title={`${t(`fees.${p.k}`)} ${pct(p.share, 0)}`} className="h-full transition-[width] duration-700" style={{ width: pct(p.share, 2), background: p.color }} />
        ))}
      </div>
      {!open && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-fg-3">
          {parts.map((p) => (
            <span key={p.k} className="inline-flex items-center gap-1">
              <span className="size-1.5 rounded-full" style={{ background: p.color }} />
              {t(`fees.${p.k}`)} <span className="font-semibold tabular text-fg-2">${fmtUsd(p.amount)}</span>
            </span>
          ))}
          <span className="ml-auto inline-flex items-center gap-1 font-semibold text-accent">
            {mission ? <BadgeCheck className="size-3" /> : <Lock className="size-3" />}
            {t("fees.escrow")} ${fmtUsd(escrowNow)}
          </span>
        </div>
      )}

      {open && (
        <div className="rise">
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {parts.map((p) => (
              <div key={p.k} className="rounded-2xl bg-surface-2 p-2.5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-fg-3">
                  <span className="size-2 rounded-full" style={{ background: p.color }} />
                  {t(`fees.${p.k}`)}
                </div>
                <div className="text-sm font-extrabold tabular">${fmtUsd(p.amount)}</div>
                <div className="text-[11px] text-fg-3">
                  {pct(p.share, 0)} {t("fees.ofFee")} · {pct(p.ofVol, 1)} {t("fees.ofVol")}
                </div>
              </div>
            ))}
          </div>
          {listerToTreasury && <p className="mt-2 text-[11px] text-fg-3">{t("fees.houseListed")}</p>}

          {/* creator reward escrow for this mission */}
          <div className="mt-4 rounded-2xl p-3.5 ring-1 ring-inset ring-accent/25" style={{ background: "color-mix(in srgb, var(--accent) 7%, transparent)" }}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold">
                {mission ? <BadgeCheck className="size-4 text-accent" /> : <Lock className="size-4 text-accent" />}
                {t("fees.escrow")}
              </div>
              <TierBadge tier={c.tier.key} multiplier={c.tier.multiplier} />
            </div>
            <div className="mt-1 flex flex-wrap items-end justify-between gap-2">
              <div>
                <div className="text-xl font-extrabold tabular">${fmtUsd(escrowNow)}</div>
                <div className="text-xs text-fg-2">
                  {!mission
                    ? t("fees.escrowPending", { mult: c.tier.multiplier })
                    : mission.result === "hit"
                      ? t("fees.escrowHit", { base: fmtUsd(mission.escrow), bonus: fmtUsd(mission.bonus) })
                      : mission.result === "miss"
                        ? t("fees.escrowMiss", { pool: fmtUsd(mission.to_pool) })
                        : t("fees.escrowFlagged")}
                </div>
              </div>
              <Link to={`/creator/${m.channelId}`} className="lg lg-clear inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold">
                {c.owner ? t("fees.creatorPage") : t("fees.claimChannel")}
                <ArrowRight className="size-3.5" />
              </Link>
            </div>
            <div className="mt-2 text-[11px] text-fg-3">
              {c.owner ? t("fees.ownedBy", { wallet: shortAddr(c.owner.wallet) }) : t("fees.unclaimed")} ·{" "}
              {t("fees.record", { hits: c.totals.hits, missions: c.totals.missions, streak: c.tier.streak })}
            </div>
          </div>

          {/* how the split works */}
          <div className="mt-3 flex items-center gap-1.5 px-1 text-xs font-semibold text-fg-2">
            <Info className="size-3.5" />
            {t("fees.howSplit")}
          </div>
          <ul className="mt-1.5 space-y-1.5 text-xs leading-relaxed text-fg-2">
            {(["n1", "n2", "n3", "n4", "n5", "n6"] as const).map((k) => (
              <li key={k} className="flex gap-2">
                <span className="mt-1.5 size-1 shrink-0 rounded-full bg-fg-3" />
                <span>
                  {t(`fees.${k}`, {
                    protocol: pct(FEE_OF_VOLUME.protocol, 1),
                    creator: pct(FEE_OF_VOLUME.creator, 1),
                    lister: pct(FEE_OF_VOLUME.lister, 1),
                    treasury: pct(FEE_OF_VOLUME.treasury, 1),
                  })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
