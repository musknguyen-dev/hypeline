import { useMemo, useState } from "react";
import { useOutcome } from "../lib/outcomeSync";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import { BookOpen, ChevronDown, Droplets, Info, Plus } from "lucide-react";
import type { MarketFull } from "../lib/api";
import { LiquidityCard } from "./LiquidityCard";
import { depth, useBook, type Level, type Outcome } from "../lib/orders";
import { fmtUsd } from "../lib/format";
import { cx } from "./ui";

const ROWS = 5;
const OPEN_KEY = "hl-book-open";

export interface PricePick {
  outcome: Outcome;
  side: "BUY" | "SELL";
  price: number;
}
let lastPick: (PricePick & { at: number }) | null = null;
/** A pick made just before the trade panel mounted (mobile: the sheet opens after the click). */
export const recentPick = () => (lastPick && Date.now() - lastPick.at < 3000 ? lastPick : null);

/** Tell the trade panel to prefill a limit order (clicked a price level). */
export function pickPrice(detail: PricePick) {
  lastPick = { ...detail, at: Date.now() };
  window.dispatchEvent(new CustomEvent("hl:pick-price", { detail }));
}

export function OrderBook({ m }: { m: MarketFull }) {
  const marketId = m.id;
  const { t } = useTranslation();
  const q = useBook(marketId);
  // YES/NO is shared with the trade panel: switching either switches both
  const [side, setSide] = useOutcome(marketId);
  const o: Outcome = side === "yes" ? "YES" : "NO";
  const setO = (x: Outcome) => setSide(x === "YES" ? "yes" : "no");
  // liquidity lives in this card; it opens straight away when arriving from Create with ?boost=
  const [params] = useSearchParams();
  const [lpOpen, setLpOpen] = useState(() => Number(params.get("boost")) > 0);
  // compact by default: a one-line summary; the full ladder opens on demand (remembered)
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(OPEN_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggle = () =>
    setOpen((v) => {
      try {
        localStorage.setItem(OPEN_KEY, v ? "0" : "1");
      } catch {
        /* private mode */
      }
      return !v;
    });
  const d = useMemo(() => depth(q.data, o), [q.data, o]);

  const asks = d.asks.slice(0, ROWS);
  const bids = d.bids.slice(0, ROWS);
  const cum = (ls: Level[]) => ls.reduce<number[]>((acc, l) => [...acc, (acc.at(-1) ?? 0) + l.size], []);
  const askCum = cum(asks);
  const bidCum = cum(bids);
  const max = Math.max(askCum.at(-1) ?? 0, bidCum.at(-1) ?? 0, 1);
  const bestAsk = asks[0]?.price;
  const bestBid = bids[0]?.price;
  const last = q.data?.last && q.data.last.outcome === o ? q.data.last.price : q.data?.last ? 100 - q.data.last.price : null;
  const mid = q.data?.amm ? Math.round((o === "YES" ? q.data.amm.price : 1 - q.data.amm.price) * 100) : null;

  return (
    <div className="glass rounded-[22px] px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <button onClick={toggle} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <BookOpen className="size-4 shrink-0 text-accent" />
          <span className="text-sm font-bold">{t("book.title")}</span>
          {/* one-line summary: best bid / best ask / spread */}
          <span className="ml-1 hidden min-w-0 items-center gap-2 truncate text-xs tabular sm:flex">
            <span className="font-semibold text-yes">{bestBid !== undefined ? `${bestBid}¢` : "—"}</span>
            <span className="text-fg-3">/</span>
            <span className="font-semibold text-no">{bestAsk !== undefined ? `${bestAsk}¢` : "—"}</span>
            <span className="text-fg-3">· {t("book.spread")} {bestAsk !== undefined && bestBid !== undefined ? `${Math.max(0, bestAsk - bestBid)}¢` : "—"}</span>
          </span>
          <ChevronDown className={cx("ml-auto size-4 shrink-0 text-fg-3 transition-transform duration-300", open && "rotate-180")} />
        </button>
        <button
          onClick={() => setLpOpen((v) => !v)}
          aria-expanded={lpOpen}
          aria-label={t("lp.add")}
          title={t("lp.add")}
          className={cx(
            "relative grid size-7 shrink-0 place-items-center rounded-full transition",
            lpOpen ? "bg-accent text-white" : "bg-accent-soft text-accent hover:bg-accent hover:text-white",
          )}
        >
          <Droplets className="size-3.5" />
          <Plus className="absolute -right-0.5 -top-0.5 size-3 rounded-full bg-surface-solid p-px text-accent" strokeWidth={3} />
        </button>
        <div role="tablist" className="flex rounded-full bg-surface-2 p-0.5 text-xs font-bold">
          {(["YES", "NO"] as const).map((x) => (
            <button
              key={x}
              role="tab"
              aria-selected={o === x}
              onClick={() => setO(x)}
              className={cx("rounded-full px-3 py-1 transition", o === x ? (x === "YES" ? "bg-yes text-white" : "bg-no text-white") : "text-fg-2 hover:text-fg")}
            >
              {t(`trade.${x.toLowerCase()}`)}
            </button>
          ))}
        </div>
      </div>

      {/* mobile summary line (the header has no room) */}
      <div className="mt-1 flex items-center gap-2 text-xs tabular sm:hidden">
        <span className="font-semibold text-yes">{bestBid !== undefined ? `${bestBid}¢` : "—"}</span>
        <span className="text-fg-3">/</span>
        <span className="font-semibold text-no">{bestAsk !== undefined ? `${bestAsk}¢` : "—"}</span>
        <span className="text-fg-3">· {t("book.spread")} {bestAsk !== undefined && bestBid !== undefined ? `${Math.max(0, bestAsk - bestBid)}¢` : "—"}</span>
      </div>

      <div className={cx("grid transition-[grid-template-rows,opacity] duration-300 ease-out", open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")}>
      <div className="min-h-0 overflow-hidden">
      <div className="mt-3 grid grid-cols-[1fr_1fr_1fr] px-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-fg-3">
        <span>{t("book.price")}</span>
        <span className="text-right">{t("book.shares")}</span>
        <span className="text-right">{t("book.total")}</span>
      </div>

      {q.isLoading ? (
        <div className="skeleton h-48 rounded-xl" />
      ) : !asks.length && !bids.length ? (
        <p className="py-10 text-center text-sm text-fg-3">{t("book.empty")}</p>
      ) : (
        <div className="text-[13px] tabular">
          {/* asks: highest first, best ask right above the spread */}
          <div className="flex flex-col-reverse">
            {asks.map((l, i) => (
              <Row key={`a${l.price}`} l={l} cum={askCum[i]} max={max} tone="ask" onClick={() => pickPrice({ outcome: o, side: "BUY", price: l.price })} />
            ))}
          </div>
          <div className="my-0.5 flex items-center justify-between rounded-lg bg-surface-2 px-2 py-1 text-xs">
            <span className="text-fg-2">
              {t("book.last")} <span className="font-bold text-fg">{last !== null ? `${last}¢` : mid !== null ? `${mid}¢` : "—"}</span>
            </span>
            <span className="text-fg-2">
              {t("book.spread")} <span className="font-bold text-fg">{bestAsk && bestBid ? `${Math.max(0, bestAsk - bestBid)}¢` : "—"}</span>
            </span>
          </div>
          {bids.map((l, i) => (
            <Row key={`b${l.price}`} l={l} cum={bidCum[i]} max={max} tone="bid" onClick={() => pickPrice({ outcome: o, side: "SELL", price: l.price })} />
          ))}
        </div>
      )}

      <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-4 text-fg-3">
        <Info className="mt-px size-3 shrink-0" />
        {t("book.ammNote")}
      </p>
      </div>
      </div>
      {lpOpen && <LiquidityCard m={m} embedded onClose={() => setLpOpen(false)} />}
    </div>
  );
}

function Row({ l, cum, max, tone, onClick }: { l: Level; cum: number; max: number; tone: "ask" | "bid"; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      onClick={onClick}
      className="relative grid w-full grid-cols-[1fr_1fr_1fr] items-center rounded-md px-2 py-[3px] text-left transition hover:bg-surface-2"
      title={l.amm > 0 ? t("book.ammTip", { amm: fmtUsd(l.amm), book: fmtUsd(l.book) }) : undefined}
    >
      <span
        aria-hidden
        className={cx("absolute inset-y-0.5 right-0 rounded-md opacity-[0.14]", tone === "ask" ? "bg-no" : "bg-yes")}
        style={{ width: `${(cum / max) * 100}%` }}
      />
      <span className={cx("relative flex items-center gap-1.5 font-bold", tone === "ask" ? "text-no" : "text-yes")}>
        {l.price}¢
        {l.amm > 0 && (
          <span className={cx("rounded px-1 text-[9px] font-extrabold tracking-wide", l.book > 0 ? "bg-accent-soft text-accent" : "bg-surface-2 text-fg-3")}>AMM</span>
        )}
      </span>
      <span className="relative text-right font-semibold">{fmtUsd(l.size)}</span>
      <span className="relative text-right text-fg-2">${fmtUsd((l.size * l.price) / 100)}</span>
    </button>
  );
}
