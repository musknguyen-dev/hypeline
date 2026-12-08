import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowUpDown, BarChart3, ChevronDown, ChevronLeft, ChevronRight, Clock, Hourglass, LayoutGrid, Percent, Sparkles } from "lucide-react";
import { PAGE_SIZE, useFeatured, useMarket, useMarketPages, type MarketListItem } from "../lib/api";
import { MarketCard, MarketCardSkeleton, useQuestion } from "../components/market";
import { HeroCarousel } from "../components/Hero";
import { TradePanel } from "../components/TradePanel";
import { Button, cx, Dropdown, EmptyState, Modal, Spinner } from "../components/ui";
import { CREATE_ENABLED } from "../lib/features";
import { useSeo } from "../lib/seo";
import { XLogo } from "../components/x";

type Filter = "all" | "trending" | "new" | "ending" | "views" | "subs" | "channel_views" | "duel" | "x" | "resolved";
type Sort = "upcoming" | "volume" | "newest" | "ending" | "chance";

const SCROLLING: Filter[] = ["trending", "new", "ending", "x", "views", "duel", "subs", "channel_views", "resolved"];

export function HomePage() {
  const { t } = useTranslation();
  useSeo({ path: "/" });
  const featured = useFeatured();
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("upcoming");
  const [quick, setQuick] = useState<{ id: number; side: "yes" | "no" } | null>(null);
  const pages = useMarketPages(filter, sort);

  // pages can shift while live data refreshes: never render the same market twice
  const list = useMemo(() => {
    const seen = new Set<number>();
    const out: MarketListItem[] = [];
    for (const p of pages.data?.pages ?? []) for (const m of p.items) if (!seen.has(m.id)) (seen.add(m.id), out.push(m));
    return out;
  }, [pages.data]);
  const total = pages.data?.pages[0]?.total ?? 0;
  const switching = pages.isPlaceholderData; // filter/sort changed, new data on its way

  return (
    <div className="space-y-6">
      {featured.data ? (
        <HeroCarousel markets={featured.data} onTrade={(m, side) => setQuick({ id: m.id, side })} />
      ) : (
        <div className="skeleton h-[300px] !rounded-[32px]" />
      )}

      <div id="markets" className="flex items-center gap-2">
        {/* "All" is pinned; the other categories scroll / swipe horizontally */}
        <button
          onClick={() => setFilter("all")}
          className={cx("lg inline-flex shrink-0 items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-semibold", filter === "all" ? "lg-dark" : "lg-clear text-fg-2")}
        >
          <LayoutGrid className="size-4" />
          {t("home.filters.all")}
        </button>
        <span className="h-6 w-px shrink-0 bg-line" aria-hidden />
        <CategoryScroller value={filter} onChange={setFilter} />
        <Dropdown
          value={sort}
          onChange={setSort}
          className="shrink-0"
          label={<span className="hidden sm:inline">{t("home.sort.label")}</span>}
          icon={<ArrowUpDown className="size-3.5" />}
          options={[
            { value: "upcoming", label: t("home.sort.upcoming"), icon: <Hourglass className="size-4" /> },
            { value: "volume", label: t("home.sort.volume"), icon: <BarChart3 className="size-4" /> },
            { value: "newest", label: t("home.sort.newest"), icon: <Sparkles className="size-4" /> },
            { value: "ending", label: t("home.sort.ending"), icon: <Clock className="size-4" /> },
            { value: "chance", label: t("home.sort.chance"), icon: <Percent className="size-4" /> },
          ]}
        />
      </div>

      {pages.isLoading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <MarketCardSkeleton key={i} />
          ))}
        </div>
      ) : list.length === 0 ? (
        <EmptyState
          title={t("home.empty")}
          action={
            CREATE_ENABLED ? (
              <Link to="/create">
                <Button variant="secondary">{t("home.emptyCta")}</Button>
              </Link>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className={cx("grid grid-cols-1 gap-4 transition-opacity sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4", switching && "opacity-60")}>
            {list.map((m, i) => (
              // animate only the cards of the page just added, not the whole grid again
              <MarketCard key={m.id} m={m} index={i % PAGE_SIZE} onQuickTrade={(mm, side) => setQuick({ id: mm.id, side })} />
            ))}
            {pages.isFetchingNextPage && Array.from({ length: Math.min(PAGE_SIZE, total - list.length) }).map((_, i) => <MarketCardSkeleton key={`s${i}`} />)}
          </div>
          <div className="flex flex-col items-center gap-2 pt-2">
            {pages.hasNextPage ? (
              <button
                onClick={() => void pages.fetchNextPage()}
                disabled={pages.isFetchingNextPage}
                className="lg lg-clear inline-flex h-11 min-w-48 items-center justify-center gap-2 rounded-full px-6 text-sm font-bold disabled:opacity-70"
              >
                {pages.isFetchingNextPage ? <Spinner className="size-4" /> : <ChevronDown className="size-4" />}
                {pages.isFetchingNextPage ? t("home.loading") : t("home.loadMore")}
              </button>
            ) : null}
            <span className="text-xs text-fg-3">{t("home.showing", { n: list.length, total })}</span>
          </div>
        </>
      )}

      <QuickTradeModal quick={quick} onClose={() => setQuick(null)} />
    </div>
  );
}

/** Horizontally scrollable category chips with fade edges and arrow buttons on desktop. */
function CategoryScroller({ value, onChange }: { value: Filter; onChange: (f: Filter) => void }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const update = () => {
    const el = ref.current;
    if (!el) return;
    setEdges({ left: el.scrollLeft > 4, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4 });
  };
  useEffect(() => {
    update();
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // keep the selected chip in view
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>(`[data-f="${value}"]`)?.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
  }, [value]);
  const nudge = (dir: 1 | -1) => ref.current?.scrollBy({ left: dir * 220, behavior: "smooth" });
  return (
    <div className="relative min-w-0 flex-1">
      <div
        ref={ref}
        onScroll={update}
        className="-my-2 flex snap-x gap-1.5 overflow-x-auto scroll-smooth px-1 py-2 no-scrollbar"
        style={{
          WebkitMaskImage: `linear-gradient(90deg, ${edges.left ? "transparent" : "#000"} 0, #000 28px, #000 calc(100% - 28px), ${edges.right ? "transparent" : "#000"} 100%)`,
          maskImage: `linear-gradient(90deg, ${edges.left ? "transparent" : "#000"} 0, #000 28px, #000 calc(100% - 28px), ${edges.right ? "transparent" : "#000"} 100%)`,
        }}
      >
        {SCROLLING.map((f) => (
          <button
            key={f}
            data-f={f}
            onClick={() => onChange(f)}
            className={cx("lg shrink-0 snap-start rounded-full px-4 py-1.5 text-sm font-semibold", value === f ? "lg-dark" : "lg-clear text-fg-2")}
          >
            {f === "x" ? (
              <span className="inline-flex items-center gap-1.5">
                <XLogo size={12} />
                {t("home.filters.x")}
              </span>
            ) : (
              t(`home.filters.${f}`)
            )}
          </button>
        ))}
      </div>
      {edges.left && (
        <button onClick={() => nudge(-1)} aria-label="Scroll left" className="lg lg-clear absolute left-0 top-1/2 hidden size-8 -translate-y-1/2 place-items-center rounded-full sm:grid">
          <ChevronLeft className="size-4" />
        </button>
      )}
      {edges.right && (
        <button onClick={() => nudge(1)} aria-label="Scroll right" className="lg lg-clear absolute right-0 top-1/2 hidden size-8 -translate-y-1/2 place-items-center rounded-full sm:grid">
          <ChevronRight className="size-4" />
        </button>
      )}
    </div>
  );
}

function QuickTradeModal({ quick, onClose }: { quick: { id: number; side: "yes" | "no" } | null; onClose: () => void }) {
  const m = useMarket(quick?.id ?? 0);
  const question = useQuestion();
  return (
    <Modal open={!!quick} onClose={onClose} title={m.data ? <span className="line-clamp-2 text-base">{question(m.data)}</span> : ""}>
      {!m.data ? (
        <div className="grid h-40 place-items-center">
          <Spinner />
        </div>
      ) : (
        <TradePanel m={m.data} initialSide={quick!.side} onDone={onClose} />
      )}
    </Modal>
  );
}
