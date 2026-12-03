import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAccount } from "./account";
import { api, useMints, type MarketListItem } from "./api";
import { allTokenBalances } from "./solana";

export interface HeldPosition {
  m: MarketListItem;
  side: "yes" | "no";
  shares: number;
  price: number;
  value: number;
  claimable: boolean;
  lost: boolean;
}

/** All YES/NO shares the connected wallet holds, valued at the current price. */
export function useHoldings() {
  const acc = useAccount();
  const mints = useMints();
  const balances = useQuery({
    queryKey: ["balances-all", acc.address],
    queryFn: () => allTokenBalances(acc.publicKey!),
    enabled: !!acc.publicKey,
    refetchInterval: () => (document.visibilityState === "visible" ? 30_000 : false),
  });
  // only the markets this wallet holds shares in (not the whole list on every page)
  const heldIds = useMemo(() => {
    if (!balances.data || !mints.data) return [];
    return mints.data
      .filter((mt) => (balances.data.get(mt.yes) ?? 0) > 1e-6 || (balances.data.get(mt.no) ?? 0) > 1e-6)
      .map((mt) => mt.marketId)
      .sort((a, b) => a - b);
  }, [balances.data, mints.data]);
  const markets = useQuery({
    queryKey: ["markets-by-ids", heldIds.join(",")],
    queryFn: () => (heldIds.length ? api<MarketListItem[]>(`/markets/by-ids?ids=${heldIds.join(",")}`) : Promise.resolve([])),
    enabled: !!balances.data && !!mints.data,
    refetchInterval: () => (document.visibilityState === "visible" ? 20_000 : false),
  });
  const positions = useMemo<HeldPosition[]>(() => {
    if (!balances.data || !mints.data || !markets.data) return [];
    const byId = new Map(markets.data.map((m) => [m.id, m]));
    const out: HeldPosition[] = [];
    for (const mt of mints.data) {
      const m = byId.get(mt.marketId);
      if (!m) continue;
      for (const side of ["yes", "no"] as const) {
        const shares = balances.data.get(side === "yes" ? mt.yes : mt.no) ?? 0;
        if (shares < 1e-6) continue;
        const resolved = m.status === "resolved";
        const price = resolved ? (m.outcome === side ? 1 : 0) : side === "yes" ? m.price : 1 - m.price;
        out.push({ m, side, shares, price, value: shares * price, claimable: resolved && m.outcome === side, lost: resolved && m.outcome !== side });
      }
    }
    return out.sort((a, b) => Number(b.claimable) - Number(a.claimable) || b.value - a.value);
  }, [balances.data, mints.data, markets.data]);
  const value = positions.filter((p) => !p.lost).reduce((a, p) => a + p.value, 0);
  return { positions, value, loading: balances.isLoading || markets.isLoading, refetch: balances.refetch };
}
