import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowUpDown, BarChart3, Clock, ExternalLink, Filter, Percent, SearchX, Sparkles } from "lucide-react";
import { useMarkets, useSearch, type MarketListItem } from "../lib/api";
import { shortAddr } from "../lib/format";
import { useSeo } from "../lib/seo";
import { MarketCard, MarketCardSkeleton, YouTubeMark } from "../components/market";
import { Avatar, Card, cx, Dropdown, EmptyState, UnderlineTabs, WalletAvatar } from "../components/ui";

type Tab = "all" | "markets" | "creators" | "users";
type Status = "any" | "live" | "resolved";
type Sort = "relevance" | "volume" | "newest" | "ending" | "chance";

export function SearchPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const tab = (params.get("tab") as Tab) || "all";
  // links from a market ("all milestones", "more from this creator") search by id but show a readable label
  const label = params.get("label") ?? q;
  const [input, setInput] = useState(label);
  const [status, setStatus] = useState<Status>("any");
  const [sort, setSort] = useState<Sort>("relevance");
  useEffect(() => setInput(label), [label]);
  const res = useSearch(q);
  const popular = useMarkets();
  useSeo({ title: q ? `“${label}” – Search | Hypeline` : "Search | Hypeline", path: "/search", noindex: true });

  const markets = useMemo(() => {
    let xs = [...(res.data?.markets ?? [])];
    if (status === "live") xs = xs.filter((m) => m.status === "live");
    if (status === "resolved") xs = xs.filter((m) => m.status === "resolved");
    const key: Record<Exclude<Sort, "relevance">, (m: MarketListItem) => number> = {
      volume: (m) => -m.volume,
      newest: (m) => -m.timeline.createdTs,
      ending: (m) => m.timeline.closeTs,
      chance: (m) => -m.price,
    };
    if (sort !== "relevance") xs.sort((a, b) => key[sort](a) - key[sort](b));
    return xs;
  }, [res.data, status, sort]);
  const creators = res.data?.creators ?? [];
  const users = res.data?.users ?? [];
  const total = markets.length + creators.length + users.length;
  const setTab = (v: Tab) => {
    const base: Record<string, string> = label !== q ? { q, label } : { q };
    setParams(v === "all" ? base : { ...base, tab: v });
  };

  const marketGrid = (list: MarketListItem[]) => (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {list.map((m, i) => (
        <MarketCard key={m.id} m={m} index={i} />
      ))}
    </div>
  );

  const creatorList = (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {creators.map((c) => (
        <Card key={c.id} className="spot flex items-center gap-3 p-3">
          <Avatar src={c.avatar} name={c.title} size={44} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate font-bold">{c.title}</span>
              <YouTubeMark />
            </div>
            <div className="text-xs text-fg-3">
              {t("search.marketCount", { n: c.markets })} · {t("search.liveCount", { n: c.live })}
            </div>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1 text-xs font-semibold">
            <Link to={`/creator/${c.id}`} className="text-accent hover:underline">
              {t("search.viewMarkets")}
            </Link>
            <a href={`https://www.youtube.com/channel/${c.id}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-fg-3 hover:text-[#ff0033]">
              YouTube <ExternalLink className="size-3" />
            </a>
          </div>
        </Card>
      ))}
    </div>
  );

  const userList = (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {users.map((u) => (
        <Link key={u.wallet} to={`/profile/${u.wallet}`}>
          <Card className="spot flex items-center gap-3 p-3 transition hover:-translate-y-0.5">
            <WalletAvatar address={u.wallet} size={40} />
            <div className="min-w-0 flex-1">
              <div className="truncate font-bold">{u.name ?? shortAddr(u.wallet)}</div>
              <div className="text-xs text-fg-3">
                {shortAddr(u.wallet)} · {t("search.tradesCount", { n: u.trades })}
              </div>
            </div>
          </Card>
        </Link>
      ))}
    </div>
  );

  const section = (title: string, n: number, to: Tab, body: React.ReactNode) =>
    n > 0 && (
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-extrabold">
            {title} <span className="text-fg-3">· {n}</span>
          </h2>
          <button onClick={() => setTab(to)} className="text-sm font-semibold text-accent hover:underline">
            {t("search.seeAllShort")}
          </button>
        </div>
        {body}
      </section>
    );

  return (
    <div className="space-y-6">
      <form
        className="glass rise rounded-[28px] p-4 sm:p-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (input.trim() && input.trim() !== label) setParams({ q: input.trim() });
        }}
      >
        <div className="mb-3 text-sm font-semibold text-fg-3">{t("search.title")}</div>
        <div className="flex gap-2">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={t("nav.search")}
            autoFocus={!q}
            className="h-12 min-w-0 flex-1 rounded-2xl border border-line bg-surface-2 px-4 text-lg font-semibold outline-none focus:border-accent focus:bg-surface-solid focus:shadow-[0_0_0_4px_var(--ring)]"
          />
          <button className="lg lg-primary rounded-full px-6 font-semibold">{t("search.go")}</button>
        </div>
        {q && (
          <p className="mt-3 text-sm text-fg-2">
            {res.isFetching && !res.data ? t("common.loading") : t("search.summary", { n: total, q: label })}
          </p>
        )}
      </form>

      {q && (
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0 flex-1">
            <UnderlineTabs
              value={tab}
              onChange={setTab}
              items={[
                { value: "all", label: t("search.all") },
                { value: "markets", label: `${t("search.markets")} · ${markets.length}` },
                { value: "creators", label: `${t("search.creators")} · ${creators.length}` },
                { value: "users", label: `${t("search.users")} · ${users.length}` },
              ]}
            />
          </div>
          {(tab === "all" || tab === "markets") && (
            <div className="flex gap-2 pb-1">
              <Dropdown
                value={status}
                onChange={setStatus}
                icon={<Filter className="size-3.5" />}
                options={[
                  { value: "any", label: t("search.statusAny") },
                  { value: "live", label: t("status.live") },
                  { value: "resolved", label: t("status.resolved") },
                ]}
              />
              <Dropdown
                value={sort}
                onChange={setSort}
                icon={<ArrowUpDown className="size-3.5" />}
                options={[
                  { value: "relevance", label: t("search.relevance"), icon: <Sparkles className="size-4" /> },
                  { value: "volume", label: t("home.sort.volume"), icon: <BarChart3 className="size-4" /> },
                  { value: "newest", label: t("home.sort.newest"), icon: <Sparkles className="size-4" /> },
                  { value: "ending", label: t("home.sort.ending"), icon: <Clock className="size-4" /> },
                  { value: "chance", label: t("home.sort.chance"), icon: <Percent className="size-4" /> },
                ]}
              />
            </div>
          )}
        </div>
      )}

      {!q ? (
        <section className="space-y-3">
          <h2 className="text-lg font-extrabold">{t("search.popular")}</h2>
          {popular.data ? marketGrid(popular.data.filter((m) => m.status === "live").slice(0, 6)) : null}
        </section>
      ) : res.isLoading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <MarketCardSkeleton key={i} />
          ))}
        </div>
      ) : total === 0 ? (
        <EmptyState icon={<SearchX className="size-8" />} title={t("search.noResults", { q: label })} />
      ) : tab === "all" ? (
        <div className={cx("space-y-8")}>
          {section(t("search.markets"), markets.length, "markets", marketGrid(markets.slice(0, 6)))}
          {section(t("search.creators"), creators.length, "creators", creatorList)}
          {section(t("search.users"), users.length, "users", userList)}
        </div>
      ) : tab === "markets" ? (
        markets.length ? marketGrid(markets) : <EmptyState title={t("search.noResults", { q: label })} />
      ) : tab === "creators" ? (
        creators.length ? creatorList : <EmptyState title={t("search.noResults", { q: label })} />
      ) : users.length ? (
        userList
      ) : (
        <EmptyState title={t("search.noResults", { q: label })} />
      )}
    </div>
  );
}
