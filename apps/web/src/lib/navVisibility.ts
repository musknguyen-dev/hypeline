import { useSyncExternalStore } from "react";

/**
 * Whether the mobile bottom tab bar is currently shown. The tab bar hides while
 * the user scrolls down; anything docked above it (e.g. the market's Buy bar)
 * reads this to slide down into the freed space and back up in sync.
 */
let visible = true;
const subs = new Set<() => void>();

export function setNavVisible(v: boolean) {
  if (v === visible) return;
  visible = v;
  for (const f of subs) f();
}

export const useNavVisibleState = () =>
  useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => visible,
    () => true,
  );
