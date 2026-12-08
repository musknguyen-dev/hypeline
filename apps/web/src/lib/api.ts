import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type {
  CommentDTO,
  MarketDetailDTO,
  MarketDTO,
  MarketType,
  RULES,
  TradeDTO,
  UserDTO,
  YtTarget, AnyTarget,
} from "@hypeline/shared";

export class ApiError extends Error {
  constructor(public status: number, msg: string, public data: Record<string, unknown> | null = null) {
    super(msg);
  }
}

export async function api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(`/api${path}`, {
    credentials: "include",
    // live data: never reuse a browser-cached response (the CDN may stretch max-age to hours)
    cache: "no-store",
    ...init,
    headers: { ...(init?.json !== undefined ? { "content-type": "application/json" } : {}), ...init?.headers },
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`, data);
  return data as T;
}

export type MarketListItem = MarketDTO & {
  spark: number[];
  /** home grid: other milestones / deadlines of the same question, shown in one card */
  options?: MarketListItem[];
  /** index of this (leading) market inside `options` */
  optionIndex?: number;
  /** open integrity vote (status "voting") */
  vote?: { endsTs: number; triggerScore: number; continueWeight: number; refundWeight: number; voters: number };
};
export type MarketEvent = { ts: number; kind: string; data: string | null };
export interface MissionDTO {
  marketId: number;
  result: "hit" | "miss" | "flagged";
  escrow: number;
  tier: string;
  multiplier: number;
  earned: number;
  bonus: number;
  ts: number;
}
export interface TierDTO {
  key: "rookie" | "rising" | "star" | "legend";
  multiplier: number;
  hits: number;
  rate: number;
  window: number;
  streak: number;
  next: { key: string; multiplier: number; minHits: number; minRate: number; minStreak: number } | null;
}
export interface MarketFees {
  trades: number;
  volume: number;
  fee: number;
  protocol: number;
  authority: number;
  creator: number;
  lister: number;
  treasury: number;
  mission: { result: "hit" | "miss" | "flagged"; escrow: number; earned: number; bonus: number; multiplier: number; tier: string; to_pool: number; to_treasury: number } | null;
}
export interface CreatorSummary {
  tier: TierDTO;
  owner: { wallet: string; verifiedTs: number; method: string } | null;
  earnings: { earned: number; claimed: number; claimable: number; pending: number };
  totals: { missions: number; hits: number; misses: number; flagged: number };
  suspendedUntil: number | null;
}
export interface CreatorProfile extends CreatorSummary {
  channel: { id: string; title: string; avatar: string | null; simulation: boolean };
  ownerName: string | null;
  strikes: number;
  pool: number;
  missions: MissionDTO[];
  marketIds: number[];
}
export interface VoteView {
  id: number;
  status: "open" | "closed";
  openedTs: number;
  endsTs: number;
  triggerScore: number;
  signals: { key: string; severity: number; value: number; baseline: number; ts: number | null }[];
  result: "continue" | "refund" | null;
  basis: "majority" | "tie" | "no_quorum" | null;
  tally: {
    continueWeight: number;
    refundWeight: number;
    continueVoters: number;
    refundVoters: number;
    eligibleWeight: number;
    eligibleVoters: number;
    participation: number;
    quorumMet: boolean;
    result: "continue" | "refund";
    basis: "majority" | "tie" | "no_quorum";
  };
  ballots: { wallet: string; choice: "continue" | "refund"; weight: number; ts: number }[];
  me: { eligible: boolean; weight: number; volume: number; choice: "continue" | "refund" | null } | null;
  refunds: { wallet: string; cost: number; shares: number; amount: number; tx: string | null }[];
}
export type MarketFull = MarketDetailDTO & { events: MarketEvent[]; mints: { yes: string; no: string } | null; fees: MarketFees; creator: CreatorSummary; vote: VoteView | null };

export const useCreator = (channelId: string) =>
  useQuery({ queryKey: ["creator", channelId], queryFn: () => api<CreatorProfile>(`/creators/${channelId}`), enabled: !!channelId, refetchInterval: visibleInterval(30_000) });

export interface AppConfig {
  keeper: string;
  treasury: string;
  rules: typeof RULES;
  simulation: boolean;
  simTargets: { id: string; kind: "video" | "channel"; title: string; channel: string }[];
  rpc: string;
}

export interface Preview {
  target: AnyTarget;
  current: number;
  perDay: number;
  ageDays: number;
  minThreshold: number;
  /** head-to-head: video B and the opening chance that A out-views it */
  versus: { target: YtTarget; current: number; perDay: number; ageDays: number; aCurrent: number } | null;
  probability?: number;
  suggestions: { threshold: number; probability: number }[];
  existing: { id: number; threshold: number; deadline_ts: number; status: string }[];
}

export type ActivityItem = TradeDTO & { title: string; thumbnail: string; type: MarketType; threshold: number; name: string | null };

export interface UserProfile {
  wallet: string;
  isHouse: boolean;
  stats: { trades: number; volume: number; markets: number };
  name: string | null;
  createdTs: number | null;
  trades: TradeDTO[];
  created: {
    id: number;
    title: string;
    type: MarketType;
    threshold: number;
    status: string;
    outcome: string | null;
    bond_status: string | null;
    bond_tx: string | null;
    bond_settle_tx: string | null;
    created_ts: number;
  }[];
  disputes: { id: number; market_id: number; title: string; status: string; reason: string; ts: number; bond_tx: string; settle_tx: string | null }[];
}

export interface LeaderRow {
  wallet: string;
  name: string | null;
  pnl: number;
  volume: number;
  markets: number;
  wins: number;
}

const visibleInterval = (ms: number) => () => (document.visibilityState === "visible" ? ms : false);

export const useConfig = () => useQuery({ queryKey: ["config"], queryFn: () => api<AppConfig>("/config"), staleTime: Infinity });
export const useMarkets = (sim = false) =>
  useQuery({ queryKey: ["markets", sim], queryFn: () => api<MarketListItem[]>(`/markets${sim ? "?sim=1" : ""}`), refetchInterval: visibleInterval(20_000) });

export interface SearchResult {
  q: string;
  markets: MarketListItem[];
  creators: { id: string; title: string; avatar: string | null; markets: number; live: number }[];
  users: { wallet: string; name: string | null; trades: number; created: number }[];
}
export const useSearch = (q: string) =>
  useQuery({
    queryKey: ["search", q],
    queryFn: () => api<SearchResult>(`/search?q=${encodeURIComponent(q)}`),
    enabled: q.trim().length > 0,
    staleTime: 10_000,
    placeholderData: (prev) => prev,
  });
export const useMarket = (id: number) =>
  useQuery({
    queryKey: ["market", id],
    queryFn: () => api<MarketFull>(`/markets/${id}`),
    refetchInterval: visibleInterval(15_000),
    enabled: id > 0,
  });
export const useTrades = (id: number) =>
  useQuery({ queryKey: ["trades", id], queryFn: () => api<TradeDTO[]>(`/markets/${id}/trades`), refetchInterval: visibleInterval(15_000) });
export const useComments = (id: number) =>
  useQuery({ queryKey: ["comments", id], queryFn: () => api<CommentDTO[]>(`/markets/${id}/comments`), refetchInterval: visibleInterval(30_000) });
export const useActivity = () =>
  useQuery({ queryKey: ["activity"], queryFn: () => api<ActivityItem[]>("/activity"), refetchInterval: visibleInterval(20_000) });
export const useMe = () => useQuery({ queryKey: ["me"], queryFn: () => api<UserDTO | null>("/me") });
export const useProfile = (wallet: string | null) =>
  useQuery({ queryKey: ["user", wallet], queryFn: () => api<UserProfile>(`/users/${wallet}`), enabled: !!wallet });
export const useLeaderboard = () =>
  useQuery({ queryKey: ["leaderboard"], queryFn: () => api<{ pnl: LeaderRow[]; volume: LeaderRow[] }>("/leaderboard") });
export const useMints = () =>
  useQuery({ queryKey: ["mints"], queryFn: () => api<{ marketId: number; pda: string; yes: string; no: string }[]>("/mints"), staleTime: 60_000 });

// ---------------------------------------------------------------- home grid (paged)

export const PAGE_SIZE = 12;
export type MarketFilterKey = "all" | "trending" | "new" | "ending" | "views" | "subs" | "channel_views" | "duel" | "x" | "resolved";
export type MarketSortKey = "upcoming" | "volume" | "newest" | "ending" | "chance";
export interface MarketPage {
  items: MarketListItem[];
  total: number;
  nextOffset: number | null;
}

/** Home grid: 12 markets per page, more on demand ("Load more"), filtered and sorted server-side. */
export const useMarketPages = (filter: MarketFilterKey, sort: MarketSortKey) =>
  useInfiniteQuery({
    queryKey: ["market-pages", filter, sort],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api<MarketPage>(`/markets/page?filter=${filter}&sort=${sort}&offset=${pageParam}&limit=${PAGE_SIZE}`),
    getNextPageParam: (last) => last.nextOffset ?? undefined,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    refetchInterval: visibleInterval(30_000),
  });

/** Hero carousel slides only (a handful of markets, not the whole list). */
export const useFeatured = () =>
  useQuery({ queryKey: ["featured"], queryFn: () => api<MarketListItem[]>("/markets/featured?n=5"), staleTime: 15_000, refetchInterval: visibleInterval(30_000) });
