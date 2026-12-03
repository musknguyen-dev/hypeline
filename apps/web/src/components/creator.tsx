import { useTranslation } from "react-i18next";
import { Crown, Flame, Sprout, Star } from "lucide-react";
import { cx } from "./ui";

const TIER_STYLE: Record<string, { icon: React.ReactNode; cls: string }> = {
  rookie: { icon: <Sprout className="size-3.5" />, cls: "bg-surface-2 text-fg-2 ring-line" },
  rising: { icon: <Flame className="size-3.5" />, cls: "bg-warn-soft text-warn ring-warn/30" },
  star: { icon: <Star className="size-3.5" />, cls: "bg-accent-soft text-accent ring-accent/30" },
  legend: { icon: <Crown className="size-3.5" />, cls: "bg-gradient-to-r from-amber-300/30 to-fuchsia-400/30 text-amber-600 ring-amber-400/40 dark:text-amber-300" },
};

export function TierBadge({ tier, multiplier, size = "sm" }: { tier: string; multiplier: number; size?: "sm" | "lg" }) {
  const { t } = useTranslation();
  const s = TIER_STYLE[tier] ?? TIER_STYLE.rookie;
  return (
    <span className={cx("inline-flex items-center gap-1 rounded-full font-bold ring-1 ring-inset", s.cls, size === "lg" ? "px-3 py-1 text-sm" : "px-2 py-0.5 text-[11px]")}>
      {s.icon}
      {t(`creator.tier.${tier}`)} · {multiplier}x
    </span>
  );
}
