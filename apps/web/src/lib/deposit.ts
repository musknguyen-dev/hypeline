import { useSyncExternalStore } from "react";

/** Open/close state of the global Deposit modal (opened from the account menu, balance chip, trade panel…). */
let open = false;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export const openDeposit = () => {
  open = true;
  emit();
};
export const closeDeposit = () => {
  open = false;
  emit();
};
export const useDepositOpen = () =>
  useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => open,
    () => false,
  );

export interface DepositConfig {
  treasury: string;
  mint: string;
  usdcPerSol: number;
  minSol: number;
  maxSol: number;
  available: number;
  freeAmount: number;
  freeAt: number;
}
