import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Activity as ActivityIcon } from "lucide-react";
import { marketPath, solscanTx } from "@hypeline/shared";
import { useActivity } from "../lib/api";
import { fmtCompact, fmtRelative, fmtUsd, shortAddr } from "../lib/format";
import { useSeo } from "../lib/seo";
import { Card, cx, EmptyState, Skeleton, Thumb, WalletAvatar } from "../components/ui";

export function ActivityPage() {
  const { t } = useTranslation();
  useSeo({ title: "Live activity | Hypeline", path: "/activity" });
  const act = useActivity();
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-extrabold">
          <ActivityIcon className="size-6 text-no" />
          {t("home.activity")}
          <span className="size-2 rounded-full bg-no live-dot" />
        </h1>
        <p className="text-sm text-fg-2">{t("pages.activity.sub")}</p>
      </div>
      {act.isLoading ? (
        <Skeleton className="h-80" />
      ) : !act.data?.length ? (
        <EmptyState title={t("home.noActivity")} />
      ) : (
        <Card className="divide-y divide-line">
          {act.data.map((a) => {
            const yes = a.direction.endsWith("yes");
            const buy = a.direction.startsWith("buy");
            return (
              <div key={a.sig} className="flex items-center gap-3 p-3 sm:p-4">
                <Link to={marketPath({ id: a.marketId, title: a.title })} className="shrink-0">
                  <Thumb src={a.thumbnail} className="aspect-video w-20 rounded-lg object-cover sm:w-24" />
                </Link>
                <div className="min-w-0 flex-1 text-sm">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <WalletAvatar address={a.wallet} size={16} />
                    <Link to={`/profile/${a.wallet}`} className="font-semibold hover:text-accent hover:underline">
                      {a.name ?? shortAddr(a.wallet)}
                    </Link>
                    <span className="text-fg-2">{a.direction === "claim" ? t("activity.claimed") : buy ? t("activity.bought") : t("activity.sold")}</span>
                    {a.direction !== "claim" && <span className={cx("font-bold", yes ? "text-yes" : "text-no")}>{yes ? t("common.yes") : t("common.no")}</span>}
                    <span className="font-semibold tabular">${fmtUsd(Math.abs(a.usdc))}</span>
                  </div>
                  <Link to={marketPath({ id: a.marketId, title: a.title })} className="line-clamp-1 text-xs text-fg-3 hover:underline">
                    {a.type === "video_duel" ? t("type.video_duel") : `${fmtCompact(a.threshold)} ${a.type === "channel_subs" ? t("card.subs") : t("card.views")}`} · {a.title}
                  </Link>
                </div>
                <a href={solscanTx(a.sig)} target="_blank" rel="noreferrer" className="shrink-0 text-xs text-fg-3 hover:text-accent">
                  {fmtRelative(a.ts)}
                </a>
              </div>
            );
          })}
        </Card>
      )}
    </div>
  );
}
