import { useCallback, useSyncExternalStore } from "react";

/**
 * Which outcome (YES / NO) the user is looking at on a market page. The order
 * book and the trade panel(s) read and write the same value, so switching the
 * tab in one switches the other: the book always shows the side being traded.
 */
export type Side = "yes" | "no";

const picked = new Map<number, Side>();
const subs = new Set<() => void>();

export function setOutcome(marketId: number, side: Side) {
  if (picked.get(marketId) === side) return;
  picked.set(marketId, side);
  for (const f of subs) f();
}

export function useOutcome(marketId: number): [Side, (s: Side) => void] {
  const side = useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => picked.get(marketId) ?? "yes",
    () => "yes" as Side,
  );
  const set = useCallback((s: Side) => setOutcome(marketId, s), [marketId]);
  return [side, set];
}
