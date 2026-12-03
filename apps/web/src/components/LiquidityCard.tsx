import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PublicKey } from "@solana/web3.js";
import { toast } from "sonner";
import { Droplets, Info, X } from "lucide-react";
import { poolValue } from "@pm-amm/sdk/math";
import { solscanTx } from "@hypeline/shared";
import { useAccount } from "../lib/account";
import type { MarketFull } from "../lib/api";
import { readClient, txErrorMessage } from "../lib/solana";
import { fmtUsd } from "../lib/format";
import { marketState } from "../vendor/pm-amm-helpers";
import { useChainMarket, usePosition } from "./TradePanel";
import { Button, cx } from "./ui";

/** Q64.64 fixed point (LP shares) → number. */
const q64 = (bn: { toString(): string }) => Number(BigInt(bn.toString())) / 2 ** 64;

/**
 * Provide liquidity to a market's pm-AMM pool. Deposits keep the current price
 * and only deepen the pool, so the order book's AMM levels get thicker for
 * everyone. LPs earn the market's swap fees and the pool's residuals; a
 * withdrawal pays out YES + NO tokens, which redeem 1:1 back to mUSDC as pairs.
 */
export function LiquidityCard({ m, embedded = false, onClose }: { m: MarketFull; embedded?: boolean; onClose?: () => void }) {
  const { t } = useTranslation();
  const acc = useAccount();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const boost = Number(params.get("boost")) || 0;
  const chain = useChainMarket(m.pda);
  const pos = usePosition(m);
  const [amount, setAmount] = useState(boost ? String(boost) : "");
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    if (boost) setAmount(String(boost));
  }, [boost]);

  const lp = useQuery({
    queryKey: ["lp", m.pda, acc.address],
    enabled: !!m.pda && !!acc.publicKey,
    queryFn: () => readClient.fetchLpPosition(new PublicKey(m.pda!), acc.publicKey!),
    refetchInterval: () => (document.visibilityState === "visible" ? 20_000 : false),
  });

  const acct = chain.data;
  const st = acct ? marketState(acct) : null;
  const pool = useMemo(() => {
    if (!acct || !st || st.resolved) return null;
    const value = poolValue(st.price, st.lEff) / 1e6;
    const total = q64(acct.totalLpShares);
    const mine = lp.data ? q64(lp.data.shares) : 0;
    const share = total > 0 ? mine / total : 0;
    // a deposit at a price other than 50% also credits YES/NO tokens to the LP ("excess"), claimable any time
    const excessYes = lp.data ? Number(lp.data.excessYes.toString()) / 1e6 : 0;
    const excessNo = lp.data ? Number(lp.data.excessNo.toString()) / 1e6 : 0;
    const excessValue = excessYes * st.price + excessNo * (1 - st.price);
    return {
      value,
      total,
      mine,
      share,
      excessYes,
      excessNo,
      mineValue: value * share + excessValue,
      deposited: lp.data ? Number(lp.data.collateralDeposited.toString()) / 1e6 : 0,
    };
  }, [acct, st, lp.data]);

  if (!m.pda || !acct || !st) return null;
  const live = m.status === "live" && !st.expired && !st.resolved;
  const n = Number(amount) || 0;
  // whole cents of pairs only: dust below 0.01 is not worth a transaction
  const pairs = Math.floor(Math.min(pos.data?.yes ?? 0, pos.data?.no ?? 0) * 100) / 100;
  const hasLp = !!lp.data && q64(lp.data.shares) > 0;
  if (!live && !hasLp && pairs < 0.01) return null;

  const run = async (key: string, fn: () => Promise<string>, ok: string) => {
    if (!acc.client) return acc.openConnect();
    setBusy(key);
    const id = toast.loading(t("trade.processing"));
    try {
      const sig = await fn();
      toast.success(ok, { id, action: { label: t("common.viewTx"), onClick: () => window.open(solscanTx(sig), "_blank") } });
      if (key === "add" && boost) {
        params.delete("boost");
        setParams(params, { replace: true });
      }
      setAmount("");
    } catch (e) {
      const code = txErrorMessage(e);
      toast.error(t(`trade.errors.${code}`, { defaultValue: code }), { id });
    } finally {
      setBusy(null);
      void acc.refreshBalances();
      for (const k of [["lp", m.pda], ["position", m.pda], ["chain-market", m.pda], ["book", m.id]]) void qc.invalidateQueries({ queryKey: k });
    }
  };
  const market = new PublicKey(m.pda);

  return (
    <div className={cx(embedded ? "mt-3 rounded-2xl bg-surface-2/60 p-3 ring-1 ring-inset ring-line" : "glass rounded-[26px] p-4", boost > 0 && live && "ring-2 ring-accent/60")}>
      <div className="mb-1 flex items-center gap-2 text-sm font-bold">
        <Droplets className="size-4 text-accent" />
        {t("lp.title")}
        {onClose && (
          <button onClick={onClose} aria-label={t("common.close")} className="ml-auto grid size-6 place-items-center rounded-full text-fg-3 hover:bg-surface-2 hover:text-fg">
            <X className="size-3.5" />
          </button>
        )}
      </div>
      <p className="mb-3 text-xs text-fg-2">{boost > 0 && live ? t("lp.boostPrompt", { amount: boost }) : t("lp.sub")}</p>

      {pool && (
        <dl className="mb-3 grid grid-cols-2 gap-2 text-sm">
          <div className="rounded-xl bg-surface-2 px-3 py-2">
            <dt className="text-[11px] text-fg-3">{t("lp.poolValue")}</dt>
            <dd className="font-bold tabular">${fmtUsd(pool.value)}</dd>
          </div>
          <div className="rounded-xl bg-surface-2 px-3 py-2">
            <dt className="text-[11px] text-fg-3">{t("lp.yourShare")}</dt>
            <dd className="font-bold tabular">{(pool.share * 100).toFixed(pool.share > 0 && pool.share < 0.01 ? 3 : 1)}%</dd>
          </div>
          {hasLp && (
            <>
              <div className="rounded-xl bg-surface-2 px-3 py-2">
                <dt className="text-[11px] text-fg-3">{t("lp.deposited")}</dt>
                <dd className="font-bold tabular">${fmtUsd(pool.deposited)}</dd>
              </div>
              <div className="rounded-xl bg-surface-2 px-3 py-2">
                <dt className="text-[11px] text-fg-3">{t("lp.value")}</dt>
                <dd className="font-bold tabular">${fmtUsd(pool.mineValue)}</dd>
              </div>
              {(pool.excessYes > 1e-6 || pool.excessNo > 1e-6) && (
                <p className="col-span-2 text-[11px] text-fg-3">
                  {t("lp.excess", {
                    tokens: [pool.excessYes > 1e-6 && `${fmtUsd(pool.excessYes)} ${t("trade.yes")}`, pool.excessNo > 1e-6 && `${fmtUsd(pool.excessNo)} ${t("trade.no")}`].filter(Boolean).join(" + "),
                  })}
                </p>
              )}
            </>
          )}
        </dl>
      )}

      {live && (
        <>
          <div className="mb-2 flex gap-2">
            <div className="relative flex-1">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 font-bold text-fg-3">$</span>
              <input
                inputMode="decimal"
                type="number"
                min="1"
                step="any"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="25"
                aria-label={t("lp.amount")}
                className="h-11 w-full rounded-xl border border-line bg-surface-2 pl-7 pr-3 text-right font-bold tabular outline-none focus:border-accent focus:bg-surface"
              />
            </div>
            <Button
              className="h-11"
              loading={busy === "add"}
              disabled={n < 1 || busy !== null || (acc.balances ? n > acc.balances.usdc : false)}
              onClick={() => run("add", () => acc.client!.send.depositLiquidity(market, n), t("lp.added", { amount: fmtUsd(n) }))}
            >
              {t("lp.add")}
            </Button>
          </div>
          <div className="mb-3 flex gap-1.5">
            {[10, 25, 50, 100].map((v) => (
              <button key={v} onClick={() => setAmount(String(v))} className="lg lg-clear flex-1 rounded-full py-1 text-xs font-semibold text-fg-2">
                ${v}
              </button>
            ))}
          </div>
        </>
      )}

      {(hasLp || pairs >= 0.01) && (
        <div className="flex flex-wrap gap-2">
          {hasLp && (
            <>
              <Button size="sm" variant="secondary" loading={busy === "claim"} disabled={busy !== null} onClick={() => run("claim", () => acc.client!.send.claimLpResiduals(market), t("lp.claimed"))}>
                {t("lp.claim")}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                loading={busy === "withdraw"}
                disabled={busy !== null}
                onClick={() => run("withdraw", () => acc.client!.send.withdrawLiquidity(market, lp.data!.shares), t("lp.withdrawn"))}
              >
                {t("lp.withdraw")}
              </Button>
            </>
          )}
          {pairs >= 0.01 && (
            <Button
              size="sm"
              variant="secondary"
              loading={busy === "redeem"}
              disabled={busy !== null}
              onClick={() => run("redeem", () => acc.client!.send.redeemPair(market, Math.floor(pairs * 1e6)), t("lp.redeemed", { amount: fmtUsd(pairs) }))}
            >
              {t("lp.redeem", { amount: fmtUsd(pairs) })}
            </Button>
          )}
        </div>
      )}
      <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-4 text-fg-3">
        <Info className="mt-px size-3 shrink-0" />
        {t("lp.note")}
      </p>
    </div>
  );
}
