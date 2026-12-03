import type { Timeline } from "./types";

const H = 3600;

/**
 * Proportional timeline so long markets get the full safety windows and short
 * demo markets still resolve quickly.
 *   close   = deadline − min(24h, 10% of duration)   (no last-minute pump & bet)
 *   audit   = deadline + min(48h, 20% of duration)   (YouTube purges fake views)
 *   dispute = audit    + min(24h, 10% of duration)
 * Every window is at least 5 minutes (pm-AMM markets need ≥ 300 s).
 */
export function computeTimeline(createdTs: number, deadlineTs: number): Timeline {
  const duration = Math.max(deadlineTs - createdTs, 1);
  const closeGap = Math.max(120, Math.min(24 * H, Math.round(duration * 0.1)));
  const audit = Math.max(120, Math.min(48 * H, Math.round(duration * 0.2)));
  const dispute = Math.max(120, Math.min(24 * H, Math.round(duration * 0.1)));
  return {
    createdTs,
    closeTs: deadlineTs - closeGap,
    deadlineTs,
    auditEndTs: deadlineTs + audit,
    disputeEndTs: deadlineTs + audit + dispute,
  };
}

export type Phase = "open" | "closed" | "audit" | "dispute" | "final";

export function phaseAt(t: Timeline, now: number): Phase {
  if (now < t.closeTs) return "open";
  if (now < t.deadlineTs) return "closed";
  if (now < t.auditEndTs) return "audit";
  if (now < t.disputeEndTs) return "dispute";
  return "final";
}
