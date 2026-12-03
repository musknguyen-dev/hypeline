import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PublicKey } from "@solana/web3.js";
import { toast } from "sonner";
import { Wallet } from "lucide-react";
import { marketPath, solscanTx } from "@hypeline/shared";
import { api, useMarkets, useMints, useProfile, type MarketListItem } from "../lib/api";
import { useAccount } from "../lib/account";
import { allTokenBalances, txErrorMessage } from "../lib/solana";
import { fmtCents, fmtDate, fmtUsd, shortAddr } from "../lib/format";
import { StatusBadge, useQuestion } from "../components/market";
import { TxLink } from "../components/MarketTabs";
import { Badge, Button, Card, cx, EmptyState, Skeleton, Thumb, UnderlineTabs, WalletAvatar } from "../components/ui";
import { CREATE_ENABLED } from "../lib/features";
import { cancelAll, cancelOrder, useMyOrders, type OpenOrder } from "../lib/orders";

interface Position {
  m: MarketListItem;
  side: "yes" | "no";
  shares: number;
  avg: number | null;
  price: number;
  value: number;
  claimable: boolean;
  lost: boolean;
}

export function PortfolioPage() {
  const { t } = useTranslation();
  const acc = useAccount();
  const qc = useQueryClient();
  const question = useQuestion();
  const markets = useMarkets(true);
  const mints = useMints();
  const profile = useProfile(acc.address);
  const [tab, setTab] = useState<"positions" | "orders" | "history" | "created" | "disputes">("positions");
  const myOrders = useMyOrders(undefined, !!acc.user);
  const [claiming, setClaiming] = useState<number | "all" | null>(null);

  const balances = useQuery({
    queryKey: ["balances-all", acc.address],
    queryFn: () => allTokenBalances(acc.publicKey!),
    enabled: !!acc.publicKey,
    refetchInterval: 30_000,
  });

  const positions = useMemo<Position[]>(() => {
    if (!balances.data || !mints.data || !markets.data) return [];
    const byId = new Map(markets.data.map((m) => [m.id, m]));
    const out: Position[] = [];
    for (const mt of mints.data) {
      const m = byId.get(mt.marketId);
      if (!m) continue;
      for (const side of ["yes", "no"] as const) {
        const shares = balances.data.get(side === "yes" ? mt.yes : mt.no) ?? 0;
        if (shares < 1e-6) continue;
        const buys = (profile.data?.trades ?? []).filter((x) => x.marketId === m.id && x.direction === `buy_${side}`);
        const cost = buys.reduce((a, b) => a + b.usdc, 0);
        const qty = buys.reduce((a, b) => a + b.tokens, 0);
        const resolved = m.status === "resolved";
        const price = resolved ? (m.outcome === side ? 1 : 0) : side === "yes" ? m.price : 1 - m.price;
        out.push({
          m,
          side,
          shares,
          avg: qty > 0 ? cost / qty : null,
          price,
          value: shares * price,
          claimable: resolved && m.outcome === side,
          lost: resolved && m.outcome !== side,
        });
      }
    }
    return out.sort((a, b) => Number(b.claimable) - Number(a.claimable) || b.value - a.value);
  }, [balances.data, mints.data, markets.data, profile.data]);

  if (!acc.address)
    return (
      <EmptyState
        icon={<Wallet className="size-8" />}
        title={t("portfolio.connect")}
        action={<Button onClick={acc.openConnect}>{t("account.connect")}</Button>}
      />
    );

  const totalValue = positions.filter((p) => !p.lost).reduce((a, p) => a + p.value, 0);
  const claimables = positions.filter((p) => p.claimable);
  const realized = (() => {
    const tr = profile.data?.trades ?? [];
    let pnl = 0;
    for (const m of markets.data ?? []) {
      if (m.status !== "resolved") continue;
      const mine = tr.filter((x) => x.marketId === m.id);
      if (!mine.length) continue;
      pnl -= mine.reduce((a, x) => a + x.usdc, 0);
    }
    return pnl;
  })();

  async function claim(p: Position) {
    if (!acc.client || !p.m.pda) return;
    const sig = await acc.client.send.claimWinnings(new PublicKey(p.m.pda));
    await api("/trades", { method: "POST", json: { sig, marketId: p.m.id } }).catch(() => {});
    return sig;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-4">
        <WalletAvatar address={acc.address} size={48} />
        <div>
          <h1 className="text-2xl font-extrabold">{acc.user?.name ?? t("portfolio.title")}</h1>
          <div className="text-sm text-fg-3">
            {acc.kind === "burner" ? t("account.guestWallet") : t("account.wallet")} · {shortAddr(acc.address)}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Card className="p-4">
          <div className="text-xs font-medium text-fg-3">{t("portfolio.value")}</div>
          <div className="text-2xl font-extrabold tabular">${fmtUsd(totalValue)}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs font-medium text-fg-3">{t("portfolio.cash")}</div>
          <div className="text-2xl font-extrabold tabular">${acc.balances ? fmtUsd(acc.balances.usdc) : "…"}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs font-medium text-fg-3">{t("portfolio.pnl")}</div>
          <div className={cx("text-2xl font-extrabold tabular", realized > 0 ? "text-yes" : realized < 0 ? "text-no" : "")}>
            {realized >= 0 ? "+" : "−"}${fmtUsd(Math.abs(realized))}
          </div>
        </Card>
      </div>

      <UnderlineTabs
        value={tab}
        onChange={setTab}
        items={[
          { value: "positions", label: t("portfolio.positions") },
          { value: "orders", label: <span className="inline-flex items-center gap-1.5">{t("portfolio.orders")}{(myOrders.data?.length ?? 0) > 0 && <span className="rounded-full bg-accent-soft px-1.5 text-[11px] font-bold text-accent">{myOrders.data!.length}</span>}</span> },
          { value: "history", label: t("portfolio.history") },
          { value: "created", label: t("portfolio.created") },
          { value: "disputes", label: t("portfolio.disputes") },
        ]}
      />

      {tab === "positions" &&
        (balances.isLoading || markets.isLoading ? (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-16" />
            ))}
          </div>
        ) : positions.length === 0 ? (
          <EmptyState
            title={t("portfolio.empty")}
            action={
              <Link to="/">
                <Button variant="secondary">{t("portfolio.emptyCta")}</Button>
              </Link>
            }
          />
        ) : (
          <div className="space-y-3">
            {claimables.length > 1 && (
              <div className="flex justify-end">
                <Button
                  variant="yes"
                  loading={claiming === "all"}
                  onClick={async () => {
                    setClaiming("all");
                    try {
                      for (const p of claimables) await claim(p);
                      toast.success(t("trade.claimed"));
                    } catch (e) {
                      toast.error(txErrorMessage(e));
                    } finally {
                      setClaiming(null);
                      void qc.invalidateQueries({ queryKey: ["balances-all"] });
                      void acc.refreshBalances();
                    }
                  }}
                >
                  {t("portfolio.claimAll")}
                </Button>
              </div>
            )}
            {positions.map((p) => (
              <Card key={`${p.m.id}-${p.side}`} className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center">
                <Link to={`/market/${p.m.id}`} className="flex min-w-0 flex-1 items-center gap-3">
                  <img src={p.m.thumbnail} alt="" className="aspect-video w-24 shrink-0 rounded-lg object-cover" />
                  <div className="min-w-0">
                    <div className="line-clamp-2 text-sm font-semibold">{question(p.m)}</div>
                    <div className="mt-1 flex items-center gap-2">
                      <Badge tone={p.side === "yes" ? "yes" : "no"}>
                        {fmtUsd(p.shares)} {t(`trade.${p.side}`)}
                      </Badge>
                      <StatusBadge status={p.m.status} outcome={p.m.outcome} />
                    </div>
                  </div>
                </Link>
                <div className="grid grid-cols-3 gap-4 text-right text-sm sm:w-72">
                  <div>
                    <div className="text-xs text-fg-3">{t("portfolio.avg")}</div>
                    <div className="font-semibold tabular">{p.avg !== null ? fmtCents(p.avg) : "—"}</div>
                  </div>
                  <div>
                    <div className="text-xs text-fg-3">{t("portfolio.now")}</div>
                    <div className="font-semibold tabular">{fmtCents(p.price)}</div>
                  </div>
                  <div>
                    <div className="text-xs text-fg-3">{t("trade.value")}</div>
                    <div className={cx("font-bold tabular", p.lost && "text-no line-through")}>${fmtUsd(p.value)}</div>
                  </div>
                </div>
                {p.claimable && (
                  <Button
                    variant="yes"
                    size="sm"
                    loading={claiming === p.m.id}
                    onClick={async () => {
                      setClaiming(p.m.id);
                      try {
                        const sig = await claim(p);
                        toast.success(t("trade.claimed"), sig ? { action: { label: t("common.viewTx"), onClick: () => window.open(solscanTx(sig), "_blank") } } : undefined);
                      } catch (e) {
                        toast.error(txErrorMessage(e));
                      } finally {
                        setClaiming(null);
                        void qc.invalidateQueries({ queryKey: ["balances-all"] });
                        void acc.refreshBalances();
                      }
                    }}
                  >
                    {t("portfolio.claim")}
                  </Button>
                )}
              </Card>
            ))}
          </div>
        ))}

      {tab === "orders" && <OpenOrdersList orders={myOrders.data ?? []} loading={myOrders.isLoading} markets={markets.data ?? []} />}

      {tab === "history" &&
        (!profile.data?.trades.length ? (
          <EmptyState title={t("activity.empty")} />
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="text-left text-xs text-fg-3">
                <tr>
                  <th className="px-4 py-3 font-medium">{t("portfolio.market")}</th>
                  <th className="px-4 py-3 font-medium">{t("activity.side")}</th>
                  <th className="px-4 py-3 text-right font-medium">{t("activity.amount")}</th>
                  <th className="px-4 py-3 text-right font-medium">{t("activity.price")}</th>
                  <th className="px-4 py-3 text-right font-medium">{t("activity.time")}</th>
                </tr>
              </thead>
              <tbody>
                {profile.data.trades.map((x) => {
                  const m = markets.data?.find((mm) => mm.id === x.marketId);
                  return (
                    <tr key={x.sig} className="border-t border-line">
                      <td className="max-w-xs px-4 py-2.5">
                        <Link to={`/market/${x.marketId}`} className="line-clamp-1 font-medium hover:underline">
                          {m ? question(m) : `#${x.marketId}`}
                        </Link>
                      </td>
                      <td className="px-4 py-2.5">
                        <Badge tone={x.direction.endsWith("yes") ? "yes" : x.direction.endsWith("no") ? "no" : "neutral"}>{x.direction.replace("_", " ")}</Badge>
                      </td>
                      <td className="px-4 py-2.5 text-right tabular">${fmtUsd(Math.abs(x.usdc))}</td>
                      <td className="px-4 py-2.5 text-right tabular">{fmtCents(x.price)}</td>
                      <td className="px-4 py-2.5 text-right">
                        <TxLink sig={x.sig} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        ))}

      {tab === "created" &&
        (!profile.data?.created.length ? (
          <EmptyState
            title={t("portfolio.noCreated")}
            action={
              CREATE_ENABLED ? (
                <Link to="/create">
                  <Button variant="secondary">{t("nav.create")}</Button>
                </Link>
              ) : undefined
            }
          />
        ) : (
          <div className="space-y-2">
            {profile.data.created.map((c) => (
              <Card key={c.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
                <Link to={`/market/${c.id}`} className="min-w-0 flex-1 font-semibold hover:underline">
                  #{c.id} · {c.title}
                </Link>
                <StatusBadge status={c.status as MarketListItem["status"]} outcome={c.outcome as "yes" | "no" | null} />
                <span className="text-xs text-fg-3">
                  {t("detail.bond")}: {c.bond_status ? t(`detail.bondStatus.${c.bond_status}`) : "—"}
                </span>
                {c.bond_settle_tx && <TxLink sig={c.bond_settle_tx} />}
              </Card>
            ))}
          </div>
        ))}

      {tab === "disputes" &&
        (!profile.data?.disputes.length ? (
          <EmptyState title={t("portfolio.noDisputes")} />
        ) : (
          <div className="space-y-2">
            {profile.data.disputes.map((d) => (
              <Card key={d.id} className="p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Link to={`/market/${d.market_id}`} className="font-semibold hover:underline">
                    {d.title}
                  </Link>
                  <Badge tone={d.status === "upheld" ? "yes" : d.status === "rejected" ? "no" : "warn"}>{d.status}</Badge>
                </div>
                <p className="mt-1 text-fg-2">{d.reason}</p>
                <div className="mt-1 text-xs text-fg-3">{fmtDate(d.ts)}</div>
              </Card>
            ))}
          </div>
        ))}
    </div>
  );
}

/** Resting order-book orders across every market, with cancel / cancel all. */
function OpenOrdersList({ orders, loading, markets }: { orders: OpenOrder[]; loading: boolean; markets: MarketListItem[] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const question = useQuestion();
  const [busy, setBusy] = useState<string | null>(null);
  const acc = useAccount();
  const byId = useMemo(() => new Map(markets.map((m) => [m.id, m])), [markets]);
  if (loading) return <Skeleton className="h-40" />;
  if (!orders.length) return <EmptyState title={t("portfolio.noOrders")} />;
  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
      void qc.invalidateQueries({ queryKey: ["my-orders"] });
    }
  };
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <span className="text-sm font-bold">{t("book.openOrders", { n: orders.length })}</span>
        <button className="text-xs font-semibold text-no hover:underline disabled:opacity-50" disabled={busy !== null} onClick={() => run("all", () => cancelAll(undefined, acc))}>
          {t("book.cancelAll")}
        </button>
      </div>
      <ul className="divide-y divide-line">
        {orders.map((o) => {
          const m = byId.get(o.market_id);
          const left = Number(o.remaining) / 1e6;
          const total = Number(o.size) / 1e6;
          return (
            <li key={o.hash} className="flex items-center gap-3 px-4 py-3 text-sm">
              {m && <Thumb src={m.thumbnail} className="aspect-video w-16 shrink-0 rounded-lg object-cover" />}
              <div className="min-w-0 flex-1">
                {m ? (
                  <Link to={marketPath(m)} className="line-clamp-1 font-semibold hover:text-accent">
                    {question(m)}
                  </Link>
                ) : (
                  <span className="font-semibold">#{o.market_id}</span>
                )}
                <div className="flex flex-wrap items-center gap-x-2 text-xs text-fg-2">
                  <span className={cx("font-extrabold", o.side === "BUY" ? "text-yes" : "text-no")}>{t(o.side === "BUY" ? "trade.buy" : "trade.sell")}</span>
                  <span className={cx("font-bold", o.outcome === "YES" ? "text-yes" : "text-no")}>{t(`trade.${o.outcome.toLowerCase()}`)}</span>
                  <span className="tabular">@{o.price}¢</span>
                  <span className="tabular">
                    {fmtUsd(left)}
                    {left < total && ` / ${fmtUsd(total)}`} {t("book.shares").toLowerCase()}
                  </span>
                  <span className="text-fg-3">· {t("portfolio.expires", { date: fmtDate(o.expiry) })}</span>
                </div>
              </div>
              <Button size="sm" variant="secondary" loading={busy === o.hash} disabled={busy !== null} onClick={() => run(o.hash, () => cancelOrder(o.hash))}>
                {t("book.cancel")}
              </Button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
