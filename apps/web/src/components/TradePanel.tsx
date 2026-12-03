import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PublicKey } from "@solana/web3.js";
import { toast } from "sonner";
import { Info, Lock, Trophy, X } from "lucide-react";
import type { SwapDirection } from "@pm-amm/sdk";
import { RULES, solscanTx } from "@hypeline/shared";
import { useAccount } from "../lib/account";
import { openDeposit } from "../lib/deposit";
import { useOutcome } from "../lib/outcomeSync";
import { api, ApiError, type MarketFull } from "../lib/api";
import { cancelAll, cancelOrder, depth, placeOrder, useBook, useClobConfig, useMyOrders, walk } from "../lib/orders";
import { recentPick, type PricePick } from "./OrderBook";
import { readClient, tokenBalance, txErrorMessage } from "../lib/solana";
import { fmtCents, fmtUsd, nowSecs } from "../lib/format";
import { marketState, minOutput, quoteSwap } from "../vendor/pm-amm-helpers";
import { Button, cx, Tabs } from "./ui";

export function useChainMarket(pda: string | null) {
  return useQuery({
    queryKey: ["chain-market", pda],
    queryFn: () => readClient.fetchMarket(new PublicKey(pda!)),
    enabled: !!pda,
    refetchInterval: () => (document.visibilityState === "visible" ? 15_000 : false),
  });
}

export function usePosition(m: MarketFull) {
  const { publicKey } = useAccount();
  return useQuery({
    queryKey: ["position", m.pda, publicKey?.toBase58()],
    enabled: !!publicKey && !!m.mints,
    queryFn: async () => {
      const [yes, no] = await Promise.all([
        tokenBalance(publicKey!, new PublicKey(m.mints!.yes)),
        tokenBalance(publicKey!, new PublicKey(m.mints!.no)),
      ]);
      return { yes, no };
    },
    refetchInterval: () => (document.visibilityState === "visible" ? 20_000 : false),
  });
}

const QUICK_BUY = [1, 5, 20, 100];
const EXPIRY = { close: 0, h1: 3600, d1: 86_400, w1: 7 * 86_400 } as const;
type ExpiryKey = keyof typeof EXPIRY;

export function TradePanel({ m, initialSide, onDone }: { m: MarketFull; initialSide?: "yes" | "no"; onDone?: () => void }) {
  const { t } = useTranslation();
  const acc = useAccount();
  const qc = useQueryClient();
  const chain = useChainMarket(m.pda);
  const pos = usePosition(m);
  const cfg = useClobConfig();
  const book = useBook(m.id, m.status === "live");
  const [mode, setMode] = useState<"buy" | "sell">("buy");
  // YES/NO is shared with the order book (and the other panel): switching either switches both
  const [side, setSide] = useOutcome(m.id);
  const [kind, setKind] = useState<"market" | "limit">("market");
  const [amount, setAmount] = useState("");
  const [limitPrice, setLimitPrice] = useState("");
  const [limitShares, setLimitShares] = useState("");
  const [expiryKey, setExpiryKey] = useState<ExpiryKey>("close");
  const [postOnly, setPostOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  // opened from a "Buy Yes" / "Buy No" button: start on that side
  useEffect(() => {
    if (initialSide) setSide(initialSide);
  }, [initialSide, setSide]);

  // clicking a level in the order book prefills a limit order
  useEffect(() => {
    const apply = (d: PricePick) => {
      setKind("limit");
      setSide(d.outcome === "YES" ? "yes" : "no");
      setMode(d.side === "BUY" ? "buy" : "sell");
      setLimitPrice(String(d.price));
    };
    const pending = recentPick(); // picked right before this panel mounted (mobile sheet)
    if (pending) apply(pending);
    const onPick = (e: Event) => apply((e as CustomEvent<PricePick>).detail);
    window.addEventListener("hl:pick-price", onPick);
    return () => window.removeEventListener("hl:pick-price", onPick);
  }, [setSide]);

  const acct = chain.data ?? null;
  const state = acct ? marketState(acct) : null;
  const yesPrice = state?.price ?? m.price;
  const sidePrice = side === "yes" ? yesPrice : 1 - yesPrice;
  const held = side === "yes" ? pos.data?.yes ?? 0 : pos.data?.no ?? 0;
  const n = Number(amount) || 0;
  const tradable = m.status === "live" && !!acct && !!state && !state.expired && !state.resolved && nowSecs() < m.timeline.closeTs;
  const clobOn = !!cfg.data?.ready && !!book.data?.tradable;
  const outcome = side === "yes" ? "YES" : "NO";

  // market order preview: walk book + AMM depth exactly like the matching engine
  const levels = useMemo(() => depth(book.data, outcome), [book.data, outcome]);
  const fill = useMemo(() => (clobOn && kind === "market" ? walk(mode === "buy" ? levels.asks : levels.bids, mode === "buy" ? "BUY" : "SELL", n) : null), [clobOn, kind, levels, mode, n]);

  // fallback: direct pm-AMM swap when the order book is unavailable
  const quote = useMemo(() => {
    if (clobOn || !acct || !tradable || n <= 0) return null;
    const dir: SwapDirection = mode === "buy" ? (side === "yes" ? "usdcToYes" : "usdcToNo") : side === "yes" ? "yesToUsdc" : "noToUsdc";
    try {
      const q = quoteSwap(acct, dir, Math.floor(n * 1e6));
      return { dir, q, out: q.out / 1e6, fee: q.fee / 1e6 };
    } catch {
      return null;
    }
  }, [clobOn, acct, tradable, n, mode, side]);

  const lp = Math.round(Number(limitPrice) || 0);
  const ls = Number(limitShares) || 0;
  const limitValid = lp >= 1 && lp <= 99 && ls >= 1;
  const limitCost = (ls * lp) / 100;

  let error: string | null = null;
  if (kind === "market" || !clobOn) {
    if (mode === "buy" && acc.balances && n > acc.balances.usdc) error = t("trade.insufficient");
    if (mode === "sell" && n > held + 1e-9) error = t("trade.insufficientShares");
    const out = fill?.shares ?? quote?.out ?? 0;
    if (mode === "buy" && held + out > RULES.payoutCapPerWallet) error = t("trade.capExceeded");
    if (clobOn && fill && !fill.complete) error = t("book.notEnough");
  } else if (limitValid) {
    if (mode === "buy" && acc.balances && limitCost * 1.01 > acc.balances.usdc) error = t("trade.insufficient");
    if (mode === "sell" && ls > held + 1e-9) error = t("trade.insufficientShares");
    if (mode === "buy" && held + ls > RULES.payoutCapPerWallet) error = t("trade.capExceeded");
  }

  function refresh() {
    void acc.refreshBalances();
    void qc.invalidateQueries({ queryKey: ["position", m.pda] });
    void qc.invalidateQueries({ queryKey: ["chain-market", m.pda] });
    void qc.invalidateQueries({ queryKey: ["market", m.id] });
    void qc.invalidateQueries({ queryKey: ["trades", m.id] });
    void qc.invalidateQueries({ queryKey: ["book", m.id] });
    void qc.invalidateQueries({ queryKey: ["my-orders"] });
  }

  async function submitClob() {
    if (!(await acc.ensureSignedIn())) return toast.error(t("account.signInNeeded"));
    const isMarket = kind === "market";
    if (isMarket && !fill) return;
    const shares = isMarket ? (mode === "buy" ? Math.floor(fill!.shares * 1e6) / 1e6 : n) : ls;
    const price = isMarket ? fill!.worst : lp;
    const expiry = isMarket || expiryKey === "close" ? m.timeline.closeTs : Math.min(m.timeline.closeTs, nowSecs() + EXPIRY[expiryKey]);
    setBusy(true);
    const id = toast.loading(t("book.signing"));
    try {
      const r = await placeOrder(
        acc,
        { marketId: m.id, side: mode === "buy" ? "BUY" : "SELL", outcome, shares, price, tif: isMarket ? "IOC" : "GTC", postOnly: !isMarket && postOnly, expiry },
        () => toast.loading(t("book.approving"), { id }),
      );
      const filled = Number(r.filled) / 1e6;
      const tx = r.fills.find((f) => f.ok && f.tx)?.tx;
      const view = tx ? { action: { label: t("common.viewTx"), onClick: () => window.open(solscanTx(tx), "_blank") } } : {};
      if (r.status === "filled") toast.success(t("book.filled", { n: fmtUsd(filled) }), { id, ...view });
      else if (r.status === "partial") toast.success(t("book.partial", { n: fmtUsd(filled), rest: fmtUsd(Number(r.rested) / 1e6) }), { id, ...view });
      else if (r.status === "resting") toast.success(t("book.resting", { price: lp }), { id });
      else toast.error(t("book.notFilled", { reason: r.fills.find((f) => f.error)?.error ?? "" }), { id });
      setAmount("");
      setLimitShares("");
      onDone?.();
    } catch (e) {
      const msg = e instanceof ApiError ? t(`book.err.${e.message}`, { defaultValue: e.message }) : t(`trade.errors.${txErrorMessage(e)}`, { defaultValue: txErrorMessage(e) });
      toast.error(msg, { id });
    } finally {
      setBusy(false);
      refresh();
    }
  }

  async function submitAmm() {
    if (!acc.client) return acc.openConnect();
    if (!quote || !m.pda) return;
    setBusy(true);
    const id = toast.loading(t("trade.processing"));
    try {
      const sig = await acc.client.send.swap(new PublicKey(m.pda), quote.dir, Math.floor(n * 1e6), minOutput(quote.q));
      toast.success(t("trade.success"), { id, action: { label: t("common.viewTx"), onClick: () => window.open(solscanTx(sig), "_blank") } });
      setAmount("");
      await api("/trades", { method: "POST", json: { sig, marketId: m.id } }).catch(() => {});
      onDone?.();
    } catch (e) {
      const code = txErrorMessage(e);
      toast.error(t(`trade.errors.${code}`, { defaultValue: code }), { id });
    } finally {
      setBusy(false);
      refresh();
    }
  }

  // ------------------------------------------------------------ settled / closed
  if (m.status === "resolved" && state?.resolved) return <ClaimBox m={m} />;
  if (m.status === "pending")
    return (
      <div className="glass rounded-[26px] p-5 text-sm text-fg-2">
        <div className="mb-1 flex items-center gap-2 font-semibold text-fg">
          <span className="size-2 rounded-full bg-warn live-dot" /> {t("status.pending")}
        </div>
        {t("detail.pending")}
      </div>
    );
  if (m.status === "voting" || m.status === "voiding" || m.status === "voided")
    return (
      <div className="space-y-4">
        <div className="glass rounded-[26px] p-5 ring-1 ring-warn/40">
          <div className="mb-1 flex items-center gap-2 font-semibold">
            <Lock className="size-4 text-warn" /> {t(`trade.paused.${m.status}`)}
          </div>
          <p className="text-sm text-fg-2">{t(`trade.pausedSub.${m.status}`)}</p>
        </div>
        <PositionBox m={m} price={yesPrice} />
      </div>
    );
  if (!tradable && acct)
    return (
      <div className="space-y-4">
        <div className="glass rounded-[26px] p-5">
          <div className="mb-1 flex items-center gap-2 font-semibold">
            <Lock className="size-4" /> {t("trade.closed")}
          </div>
          <p className="text-sm text-fg-2">{t("trade.closedSub")}</p>
        </div>
        <PositionBox m={m} price={yesPrice} />
      </div>
    );

  const sideBtn = (s: "yes" | "no") => {
    const best = clobOn ? depth(book.data, s === "yes" ? "YES" : "NO")[mode === "buy" ? "asks" : "bids"][0]?.price : undefined;
    const p = best !== undefined ? best / 100 : s === "yes" ? yesPrice : 1 - yesPrice;
    const active = side === s;
    return (
      <button
        onClick={() => setSide(s)}
        aria-pressed={active}
        className={cx("lg flex h-12 flex-1 items-center justify-center gap-1.5 rounded-full text-base font-bold", s === "yes" ? "lg-yes" : "lg-no", active && "is-on")}
      >
        {t(`trade.${s}`)} <span className="tabular">{fmtCents(p)}</span>
      </button>
    );
  };

  const isLimit = clobOn && kind === "limit";
  const canSubmit = isLimit ? limitValid && !error : clobOn ? !!fill && !error : !!quote && !error;

  return (
    <div className="space-y-4">
      <div className="glass rounded-[26px] p-4">
        <div className="mb-4 flex items-center justify-between gap-2">
          <Tabs
            value={mode}
            onChange={(v) => {
              setMode(v);
              setAmount("");
            }}
            items={[
              { value: "buy", label: t("trade.buy") },
              { value: "sell", label: t("trade.sell") },
            ]}
          />
          {clobOn ? (
            <div role="tablist" className="flex rounded-full bg-surface-2 p-0.5 text-xs font-bold">
              {(["market", "limit"] as const).map((k) => (
                <button key={k} role="tab" aria-selected={kind === k} onClick={() => setKind(k)} className={cx("rounded-full px-3 py-1 transition", kind === k ? "bg-surface-solid text-fg shadow-sm" : "text-fg-2 hover:text-fg")}>
                  {t(`book.${k}`)}
                </button>
              ))}
            </div>
          ) : (
            <span className="text-[11px] font-semibold text-fg-3">{t("trade.devnetOnly")}</span>
          )}
        </div>
        <div className="mb-4 flex gap-2">
          {sideBtn("yes")}
          {sideBtn("no")}
        </div>

        {isLimit ? (
          <>
            <label className="mb-1.5 flex items-center justify-between text-sm">
              <span className="font-semibold">{t("book.limitPrice")}</span>
              <span className="text-xs text-fg-3">{t("book.tick")}</span>
            </label>
            <div className="mb-3 flex items-center gap-2">
              <button className="lg lg-clear grid size-12 place-items-center rounded-xl text-xl font-bold" onClick={() => setLimitPrice(String(Math.max(1, (lp || Math.round(sidePrice * 100)) - 1)))} aria-label="−1¢">
                −
              </button>
              <div className="relative flex-1">
                <input
                  inputMode="numeric"
                  type="number"
                  min={1}
                  max={99}
                  value={limitPrice}
                  onChange={(e) => setLimitPrice(e.target.value)}
                  placeholder={String(Math.round(sidePrice * 100))}
                  aria-label={t("book.limitPrice")}
                  className="h-12 w-full rounded-xl border border-line bg-surface-2 pr-8 text-center text-xl font-bold tabular outline-none focus:border-accent focus:bg-surface"
                />
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 font-bold text-fg-3">¢</span>
              </div>
              <button className="lg lg-clear grid size-12 place-items-center rounded-xl text-xl font-bold" onClick={() => setLimitPrice(String(Math.min(99, (lp || Math.round(sidePrice * 100)) + 1)))} aria-label="+1¢">
                +
              </button>
            </div>
            <label className="mb-1.5 flex items-center justify-between text-sm">
              <span className="font-semibold">{t("trade.shares")}</span>
              <span className="text-xs text-fg-3">{mode === "sell" ? t("trade.holding", { v: fmtUsd(held) }) : acc.balances ? t("trade.balance", { v: fmtUsd(acc.balances.usdc) }) : ""}</span>
            </label>
            <input
              inputMode="decimal"
              type="number"
              min="1"
              step="any"
              value={limitShares}
              onChange={(e) => setLimitShares(e.target.value)}
              placeholder="0"
              aria-label={t("trade.shares")}
              className="mb-2 h-12 w-full rounded-xl border border-line bg-surface-2 px-4 text-right text-xl font-bold tabular outline-none focus:border-accent focus:bg-surface"
            />
            <div className="mb-3 flex gap-1.5">
              {(mode === "sell" ? [0.25, 0.5, 1] : [10, 50, 100]).map((v) => (
                <button
                  key={v}
                  onClick={() => setLimitShares(String(mode === "sell" ? Math.floor(held * v * 1e6) / 1e6 : (Number(limitShares) || 0) + v))}
                  className="lg lg-clear flex-1 rounded-full py-1.5 text-xs font-semibold text-fg-2"
                >
                  {mode === "sell" ? (v === 1 ? t("trade.max") : `${v * 100}%`) : `+${v}`}
                </button>
              ))}
            </div>
            <div className="mb-3 flex items-center justify-between gap-2 text-sm">
              <select
                value={expiryKey}
                onChange={(e) => setExpiryKey(e.target.value as ExpiryKey)}
                className="h-9 rounded-full border border-line bg-surface-2 px-3 text-xs font-semibold outline-none"
                aria-label={t("book.expiry")}
              >
                {(Object.keys(EXPIRY) as ExpiryKey[]).map((k) => (
                  <option key={k} value={k}>
                    {t(`book.exp.${k}`)}
                  </option>
                ))}
              </select>
              <label className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-fg-2">
                <input type="checkbox" checked={postOnly} onChange={(e) => setPostOnly(e.target.checked)} className="accent-[var(--accent)]" />
                {t("book.postOnly")}
              </label>
            </div>
            {limitValid && (
              <dl className="mb-4 space-y-1.5 text-sm">
                <Row k={mode === "buy" ? t("book.total") : t("trade.receive")} v={`$${fmtUsd(limitCost)}`} />
                {mode === "buy" && (
                  <div className="flex items-center justify-between pt-1">
                    <dt className="font-semibold">{t("trade.toWin")}</dt>
                    <dd className="text-xl font-extrabold text-yes tabular">${fmtUsd(ls)}</dd>
                  </div>
                )}
              </dl>
            )}
          </>
        ) : (
          <>
            <label className="mb-1.5 flex items-center justify-between text-sm">
              <span className="font-semibold">{mode === "buy" ? t("trade.amount") : t("trade.shares")}</span>
              <span className="text-xs text-fg-3">{mode === "buy" ? (acc.balances ? t("trade.balance", { v: fmtUsd(acc.balances.usdc) }) : "") : t("trade.holding", { v: fmtUsd(held) })}</span>
            </label>
            <div className="relative mb-2">
              {mode === "buy" && <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-2xl font-bold text-fg-3">$</span>}
              <input
                inputMode="decimal"
                type="number"
                min="0"
                step="any"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0"
                aria-label={mode === "buy" ? t("trade.amount") : t("trade.shares")}
                className={cx(
                  "h-14 w-full rounded-xl border border-line bg-surface-2 pr-4 text-right text-2xl font-bold tabular outline-none focus:border-accent focus:bg-surface",
                  mode === "buy" ? "pl-9" : "pl-4",
                )}
              />
            </div>
            <div className="mb-4 flex gap-1.5">
              {mode === "buy"
                ? QUICK_BUY.map((v) => (
                    <button key={v} onClick={() => setAmount(String((Number(amount) || 0) + v))} className="lg lg-clear flex-1 rounded-full py-1.5 text-xs font-semibold text-fg-2">
                      +${v}
                    </button>
                  ))
                : [0.25, 0.5, 1].map((f) => (
                    <button key={f} onClick={() => setAmount(String(Math.floor(held * f * 1e6) / 1e6))} className="lg lg-clear flex-1 rounded-full py-1.5 text-xs font-semibold text-fg-2">
                      {f === 1 ? t("trade.max") : `${f * 100}%`}
                    </button>
                  ))}
              {mode === "buy" && acc.balances && (
                <button onClick={() => setAmount(String(Math.floor(Math.min(acc.balances!.usdc, 250) * 100) / 100))} className="lg lg-clear flex-1 rounded-full py-1.5 text-xs font-semibold text-fg-2">
                  {t("trade.max")}
                </button>
              )}
            </div>

            {clobOn && fill && (
              <dl className="mb-4 space-y-1.5 text-sm">
                <Row k={t("trade.avgPrice")} v={`${fill.avg.toFixed(1)}¢`} />
                <Row k={t("book.worst")} v={`${fill.worst}¢`} />
                {mode === "buy" && <Row k={t("trade.estShares")} v={fmtUsd(fill.shares)} />}
                <Row k={t("book.fees")} v={`$${fmtUsd(fill.fee)}`} />
                <div className="flex items-center justify-between pt-1">
                  <dt className="font-semibold">{mode === "buy" ? t("trade.toWin") : t("trade.receive")}</dt>
                  <dd className={cx("text-xl font-extrabold tabular", mode === "buy" && "text-yes")}>${fmtUsd(mode === "buy" ? fill.shares : fill.usdc - fill.fee)}</dd>
                </div>
              </dl>
            )}
            {!clobOn && quote && (
              <dl className="mb-4 space-y-1.5 text-sm">
                <Row k={t("trade.avgPrice")} v={fmtCents(mode === "buy" ? n / Math.max(quote.out, 1e-9) : quote.out / Math.max(n, 1e-9))} />
                {mode === "buy" && <Row k={t("trade.estShares")} v={fmtUsd(quote.out)} />}
                <Row k={t("trade.fee")} v={`$${fmtUsd(quote.fee)}`} />
                <div className="flex items-center justify-between pt-1">
                  <dt className="font-semibold">{mode === "buy" ? t("trade.toWin") : t("trade.receive")}</dt>
                  <dd className="text-xl font-extrabold tabular">${fmtUsd(quote.out)}</dd>
                </div>
              </dl>
            )}
          </>
        )}

        {error && (
          <p className="mb-3 flex items-center gap-2 text-sm font-medium text-no">
            {error}
            {error === t("trade.insufficient") && (
              <button onClick={openDeposit} className="ml-auto shrink-0 rounded-full bg-accent/10 px-2.5 py-0.5 text-xs font-bold text-accent hover:bg-accent/20">
                {t("deposit.button")}
              </button>
            )}
          </p>
        )}
        {!clobOn && acc.balances && acc.balances.sol < 0.003 && acc.address && <p className="mb-3 text-xs text-warn">{t("trade.lowSol")}</p>}

        {!acc.address ? (
          <Button size="lg" className="w-full" onClick={acc.openConnect}>
            {t("trade.connect")}
          </Button>
        ) : (
          <Button
            size="lg"
            variant={side === "yes" ? "yes" : "no"}
            className="w-full"
            loading={busy}
            disabled={!canSubmit || acc.status !== "ready"}
            onClick={clobOn ? submitClob : submitAmm}
          >
            {isLimit
              ? !limitValid
                ? t("book.enterLimit")
                : t(mode === "buy" ? "book.placeBuy" : "book.placeSell", { side: t(`trade.${side}`), price: lp })
              : n <= 0
                ? t("trade.enterAmount")
                : mode === "buy"
                  ? t("trade.submitBuy", { side: t(`trade.${side}`) })
                  : t("trade.submitSell", { side: t(`trade.${side}`) })}
          </Button>
        )}
        <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-4 text-fg-3">
          <Info className="mt-px size-3 shrink-0" />
          {clobOn ? (isLimit ? t("book.limitNote") : t("book.marketNote")) : `${t("trade.capWarn", { cap: RULES.payoutCapPerWallet })} ${t("trade.slippage")}.`}
        </p>
        <div className="sr-only" aria-live="polite">
          {fmtCents(sidePrice)}
        </div>
      </div>
      {clobOn && <OpenOrders marketId={m.id} />}
      <PositionBox m={m} price={yesPrice} />
    </div>
  );
}

/** The signed-in user's resting orders on this market, with cancel. */
function OpenOrders({ marketId }: { marketId: number }) {
  const { t } = useTranslation();
  const acc = useAccount();
  const qc = useQueryClient();
  const q = useMyOrders(marketId, !!acc.user);
  const [busy, setBusy] = useState<string | null>(null);
  if (!q.data?.length) return null;
  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
      void qc.invalidateQueries({ queryKey: ["my-orders"] });
      void qc.invalidateQueries({ queryKey: ["book", marketId] });
    }
  };
  return (
    <div className="glass rounded-[26px] p-4">
      <div className="mb-3 flex items-center justify-between">
        <div className="text-sm font-bold">{t("book.openOrders", { n: q.data.length })}</div>
        <button className="text-xs font-semibold text-no hover:underline disabled:opacity-50" disabled={busy !== null} onClick={() => run("all", () => cancelAll(marketId))}>
          {t("book.cancelAll")}
        </button>
      </div>
      <ul className="space-y-1.5 text-sm">
        {q.data.map((o) => {
          const left = Number(o.remaining) / 1e6;
          const total = Number(o.size) / 1e6;
          return (
            <li key={o.hash} className="flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2">
              <span className={cx("text-xs font-extrabold", o.side === "BUY" ? "text-yes" : "text-no")}>{t(o.side === "BUY" ? "trade.buy" : "trade.sell")}</span>
              <span className={cx("font-bold", o.outcome === "YES" ? "text-yes" : "text-no")}>{t(`trade.${o.outcome.toLowerCase()}`)}</span>
              <span className="tabular">@{o.price}¢</span>
              <span className="ml-auto text-xs text-fg-2 tabular">
                {fmtUsd(left)}
                {left < total && <span className="text-fg-3"> / {fmtUsd(total)}</span>}
              </span>
              <button
                aria-label={t("book.cancel")}
                className="grid size-7 place-items-center rounded-full text-fg-3 hover:bg-surface hover:text-no disabled:opacity-50"
                disabled={busy !== null}
                onClick={() => run(o.hash, () => cancelOrder(o.hash))}
              >
                <X className="size-4" />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const Row = ({ k, v }: { k: string; v: string }) => (
  <div className="flex items-center justify-between">
    <dt className="text-fg-2">{k}</dt>
    <dd className="font-semibold tabular">{v}</dd>
  </div>
);

function PositionBox({ m, price }: { m: MarketFull; price: number }) {
  const { t } = useTranslation();
  const { address } = useAccount();
  const pos = usePosition(m);
  if (!address || !pos.data) return null;
  const { yes, no } = pos.data;
  if (yes < 1e-6 && no < 1e-6) return null;
  return (
    <div className="glass rounded-[26px] p-4">
      <div className="mb-3 text-sm font-bold">{t("trade.position")}</div>
      <div className="space-y-2 text-sm">
        {yes > 1e-6 && <PosRow side="yes" shares={yes} value={yes * price} />}
        {no > 1e-6 && <PosRow side="no" shares={no} value={no * (1 - price)} />}
      </div>
    </div>
  );
}

function PosRow({ side, shares, value }: { side: "yes" | "no"; shares: number; value: number }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center justify-between rounded-xl bg-surface-2 px-3 py-2">
      <span className={cx("font-bold", side === "yes" ? "text-yes" : "text-no")}>
        {fmtUsd(shares)} {t(`trade.${side}`)}
      </span>
      <span className="text-fg-2">
        {t("trade.value")} <span className="font-semibold text-fg tabular">${fmtUsd(value)}</span>
      </span>
    </div>
  );
}

function ClaimBox({ m }: { m: MarketFull }) {
  const { t } = useTranslation();
  const acc = useAccount();
  const qc = useQueryClient();
  const pos = usePosition(m);
  const [busy, setBusy] = useState(false);
  const winning = m.outcome === "yes" ? pos.data?.yes ?? 0 : pos.data?.no ?? 0;
  return (
    <div className="glass rounded-[26px] p-5">
      <div className={cx("mb-2 flex items-center gap-2 text-lg font-extrabold", m.outcome === "yes" ? "text-yes" : "text-no")}>
        <Trophy className="size-5" />
        {m.outcome === "yes" ? t("detail.resolvedYes") : t("detail.resolvedNo")}
      </div>
      {m.outcomeReason && <p className="mb-4 text-sm text-fg-2">{t(`detail.reason.${m.outcomeReason}`, { defaultValue: m.outcomeReason })}</p>}
      {acc.address && winning > 1e-6 ? (
        <Button
          size="lg"
          variant="yes"
          className="w-full"
          loading={busy}
          onClick={async () => {
            if (!acc.client || !m.pda) return;
            setBusy(true);
            try {
              const sig = await acc.client.send.claimWinnings(new PublicKey(m.pda));
              toast.success(t("trade.claimed"), { action: { label: t("common.viewTx"), onClick: () => window.open(solscanTx(sig), "_blank") } });
              await api("/trades", { method: "POST", json: { sig, marketId: m.id } }).catch(() => {});
            } catch (e) {
              const code = txErrorMessage(e);
              toast.error(t(`trade.errors.${code}`, { defaultValue: code }));
            } finally {
              setBusy(false);
              void acc.refreshBalances();
              void qc.invalidateQueries({ queryKey: ["position", m.pda] });
            }
          }}
        >
          {t("trade.claim", { amount: fmtUsd(winning) })}
        </Button>
      ) : (
        <p className="text-sm text-fg-3">{acc.address ? t("trade.nothingToClaim") : ""}</p>
      )}
    </div>
  );
}
