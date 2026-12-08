import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertCircle, CalendarClock, CheckCircle2, Eye, Heart, Link2, Loader2, Radio, Repeat2, ShieldCheck, Smartphone, Swords, Tv, UserPlus, Users, X, Youtube } from "lucide-react";
import {
  analyzeX,
  analyzeYouTube,
  canonicalYouTubeUrl,
  DUEL_THRESHOLD,
  FEE_OF_VOLUME,
  MARKET_TYPES,
  modelProbability,
  normalizeThreshold,
  RULES,
  targetKindOf,
  type AnyTarget,
  type MarketType,
  type XMeta,
  type XParseResult,
  type YtParseResult,
} from "@hypeline/shared";
import { XLogo, XThumb, XVerified } from "../components/x";
import { api, ApiError, useConfig, type Preview } from "../lib/api";
import { useAccount } from "../lib/account";
import { bondTransfer, txErrorMessage } from "../lib/solana";
import { fmtCompact, fmtTarget, fmtDate, fmtInt, fmtPct, fmtRelative, fmtUsd, nowSecs } from "../lib/format";
import { isSimTarget, ProgressBar } from "../components/market";
import { Avatar, Badge, Button, Card, cx, Skeleton } from "../components/ui";

const HOUR = 3600;
const DAY = 86_400;
const PRESETS = [
  { key: "2h", secs: 2 * HOUR },
  { key: "1d", secs: DAY },
  { key: "7d", secs: 7 * DAY },
  { key: "30d", secs: 30 * DAY },
  { key: "90d", secs: 90 * DAY },
];

function useDebounced<T>(v: T, ms = 450) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const id = setTimeout(() => setD(v), ms);
    return () => clearTimeout(id);
  }, [v, ms]);
  return d;
}

/** Canonical link of a parsed X input (what is sent to the server). */
const canonicalX = (r: XParseResult) =>
  !r.ok ? "" : r.value.kind === "post" ? `https://x.com/${r.value.handle ?? "i"}/status/${r.value.id}` : `https://x.com/${r.value.handle}`;
const isXType = (t: MarketType) => t.startsWith("x_");
/** Name, avatar and sub line of any target, for the preview. */
function targetFace(t: AnyTarget) {
  if (t.kind === "x_post") return { title: t.text || `@${t.handle}`, name: t.authorName, avatar: t.authorAvatar, handle: `@${t.handle}` };
  if (t.kind === "x_account") return { title: t.name, name: t.name, avatar: t.avatar, handle: `@${t.handle}` };
  if (t.kind === "video") return { title: t.title, name: t.channelTitle, avatar: t.channelAvatar, handle: t.channelTitle };
  return { title: t.title, name: t.title, avatar: t.avatar, handle: t.handle ?? t.title };
}
/** XMeta of a preview target, so the preview draws exactly like the card will. */
function xMetaOf(t: AnyTarget): XMeta | null {
  if (t.kind === "x_post")
    return { kind: "x_post", handle: t.handle, name: t.authorName, avatar: t.authorAvatar, verified: t.verified, text: t.text, media: t.media, quote: t.quote, url: "", publishedAt: t.publishedAt };
  if (t.kind === "x_account")
    return { kind: "x_account", handle: t.handle, name: t.name, avatar: t.avatar, verified: t.verified, text: t.bio, media: [], quote: null, url: "", publishedAt: t.publishedAt, banner: t.banner };
  return null;
}

const toLocalInput = (ts: number) => {
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

export function CreatePage() {
  const { t } = useTranslation();
  const nav = useNavigate();
  const acc = useAccount();
  const cfg = useConfig();
  const [params] = useSearchParams();
  const [input, setInput] = useState(params.get("u") ?? "");
  const [type, setType] = useState<MarketType>(() => {
    const q = params.get("type");
    return (MARKET_TYPES as readonly string[]).includes(q ?? "") ? (q as MarketType) : "video_views";
  });
  const duel = type === "video_duel";
  const onX = isXType(type);
  // head-to-head: video B
  const [versusInput, setVersusInput] = useState(params.get("v") ?? "");
  const [preset, setPreset] = useState<string>("7d");
  const [customTs, setCustomTs] = useState<number>(() => nowSecs() + 14 * DAY);
  const [threshold, setThreshold] = useState<number | null>(null);
  const [customText, setCustomText] = useState("");
  const [stage, setStage] = useState<"idle" | "validating" | "paying" | "creating">("idle");

  // deadline rounded to the minute so the preview query key is stable
  const deadlineTs = useMemo(() => {
    const base = preset === "custom" ? customTs : nowSecs() + PRESETS.find((p) => p.key === preset)!.secs;
    return Math.ceil(base / 60) * 60;
  }, [preset, customTs]);
  // parse locally first: instant feedback, and only clean canonical links reach the server
  const parsedYt: YtParseResult | null = useMemo(() => {
    const raw = input.trim();
    if (!raw || onX) return null;
    if (/^demo_[\w-]+$/.test(raw)) return null; // simulation target
    return analyzeYouTube(raw);
  }, [input, onX]);
  const parsedX: XParseResult | null = useMemo(() => {
    const raw = input.trim();
    return raw && onX ? analyzeX(raw) : null;
  }, [input, onX]);
  const parsed = onX ? parsedX : parsedYt;
  const normalized = parsedX?.ok ? canonicalX(parsedX) : parsedYt?.ok ? canonicalYouTubeUrl(parsedYt.value) : input.trim();
  const dInput = useDebounced(normalized, parsed?.ok ? 150 : 450);
  const parsedB: YtParseResult | null = useMemo(() => {
    const raw = versusInput.trim();
    if (!raw || /^demo_[\w-]+$/.test(raw)) return null;
    return analyzeYouTube(raw);
  }, [versusInput]);
  const normalizedB = parsedB?.ok ? canonicalYouTubeUrl(parsedB.value) : versusInput.trim();
  const dVersus = useDebounced(normalizedB, parsedB?.ok ? 150 : 450);
  const versusReady = !duel || (dVersus.length > 2 && (/^demo_[\w-]+$/.test(dVersus) || !!(parsedB?.ok && parsedB.value.kind === "video" && normalizedB === dVersus)));
  const dDeadline = useDebounced(deadlineTs, 300);
  // show parse errors only once typing pauses
  const settled = useDebounced(input.trim(), 500);
  const parseError = parsed && !parsed.ok && parsed.error !== "empty" && input.trim() === settled ? parsed.error : null;

  // a channel link only makes sense for a channel market, an account link for a followers market
  useEffect(() => {
    if (parsedYt?.ok && parsedYt.value.kind !== "video" && targetKindOf(type) === "video") {
      setType("channel_subs");
      toast.message(t("create.switchedToSubs"));
    }
    if (parsedX?.ok && parsedX.value.kind === "account" && targetKindOf(type) === "x_post") {
      setType("x_followers");
      toast.message(t("x.create.switchedToFollowers"));
    }
  }, [parsedYt, parsedX]); // eslint-disable-line react-hooks/exhaustive-deps

  // pasting a link of the other platform switches platform
  useEffect(() => {
    const raw = input.trim();
    if (!raw || /^@?\w{1,15}$/.test(raw)) return;
    if (!onX && analyzeX(raw).ok && !analyzeYouTube(raw).ok) {
      setType(analyzeX(raw).ok && (analyzeX(raw) as { value: { kind: string } }).value.kind === "account" ? "x_followers" : "x_post_likes");
      setPreset("1d");
    } else if (onX && analyzeYouTube(raw).ok && !analyzeX(raw).ok) setType("video_views");
  }, [input]); // eslint-disable-line react-hooks/exhaustive-deps

  const switchPlatform = (x: boolean) => {
    if (x === onX) return;
    setType(x ? "x_post_likes" : "video_views");
    setInput("");
    setPreset(x ? "1d" : "7d");
  };

  const isSimInput = /^demo_[\w-]+$/.test(dInput);
  const preview = useQuery({
    queryKey: ["preview", dInput, type, dDeadline, duel ? dVersus : ""],
    queryFn: () =>
      api<Preview>(`/preview?input=${encodeURIComponent(dInput)}&type=${type}&deadline=${dDeadline}${duel ? `&versus=${encodeURIComponent(dVersus)}` : ""}`),
    enabled: dInput.length > 2 && (isSimInput || !!(parsed?.ok && normalized === dInput)) && versusReady,
    retry: false,
    staleTime: 30_000,
  });
  const p = preview.data;

  // reset target when the inputs change
  useEffect(() => {
    setThreshold(null);
    setCustomText("");
  }, [dInput, type, dVersus]);
  useEffect(() => {
    if (duel && p) setThreshold(DUEL_THRESHOLD);
    else if (p && threshold === null && p.suggestions[1]) setThreshold(p.suggestions[1].threshold);
    else if (p && threshold === null && p.suggestions[0]) setThreshold(p.suggestions[0].threshold);
  }, [p, threshold, duel]);

  const horizonDays = (deadlineTs - nowSecs()) / DAY;
  const chance = duel ? (p?.probability ?? null) : p && threshold ? modelProbability({ type, current: p.current, perDay: p.perDay, ageDays: p.ageDays }, threshold, horizonDays) : null;
  const target = p?.target;
  const sim = target ? isSimTarget(target.id) : false;
  const tooLow = !!(p && threshold && threshold < p.minThreshold);
  const exists = !!(p && threshold && p.existing.some((e) => (duel || e.threshold === threshold) && Math.abs(e.deadline_ts - deadlineTs) < DAY));
  const durationOk = deadlineTs - nowSecs() >= RULES.minDurationSecs && deadlineTs - nowSecs() <= RULES.maxDurationSecs;
  const canSubmit = !!p && !!threshold && !tooLow && !exists && durationOk && stage === "idle" && !!cfg.data;
  const [boost, setBoost] = useState(0);
  const lowFunds = acc.balances && acc.balances.usdc < RULES.creatorBond + RULES.creationFee + boost;

  const questionText =
    target && threshold
      ? t(`question.${type}`, {
          target: fmtTarget(threshold),
          date: fmtDate(deadlineTs, false),
          channel: target.kind === "video" ? target.channelTitle : target.kind === "x_post" ? target.authorName : target.kind === "x_account" ? target.handle : target.title,
          versus: p?.versus?.target.kind === "video" ? p.versus.target.channelTitle : "",
        })
      : "";

  async function submit() {
    if (!canSubmit || !threshold) return;
    if (!(await acc.ensureSignedIn()) || !acc.publicKey) return toast.error(t("account.signInNeeded"));
    const body = { input: dInput, type, threshold, deadlineTs, ...(duel ? { versusInput: dVersus } : {}) };
    try {
      setStage("validating");
      await api("/markets/validate", { method: "POST", json: body });
      setStage("paying");
      // one transfer: refundable bond + non-refundable creation fee
      const bondTx = await acc.sendTx(bondTransfer(acc.publicKey, cfg.data!.treasury, RULES.creatorBond + RULES.creationFee));
      setStage("creating");
      const { id } = await api<{ id: number }>("/markets", { method: "POST", json: { ...body, bondTx } });
      toast.success(t("create.success"));
      // the pool exists once the keeper lists it on-chain: the market page then offers the boost deposit.
      // Otherwise land on the oracle feed, where the listing shows up at once and its on-chain steps fill in live.
      nav(boost > 0 ? `/market/${id}?boost=${boost}` : `/oracle?new=${id}`);
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : t(`trade.errors.${txErrorMessage(e)}`, { defaultValue: txErrorMessage(e) });
      toast.error(msg);
    } finally {
      setStage("idle");
    }
  }

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="mb-1 text-2xl font-extrabold tracking-tight">{t("create.title")}</h1>
      <p className="mb-6 text-sm text-fg-2">{t("create.sub")}</p>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        {/* ---------------- form ---------------- */}
        <div className="space-y-5">
          <Card className="p-5">
            {/* platform */}
            <div className="mb-4 grid grid-cols-2 gap-1 rounded-2xl bg-surface-2 p-1 ring-1 ring-inset ring-line">
              {[false, true].map((x) => (
                <button
                  key={String(x)}
                  onClick={() => switchPlatform(x)}
                  aria-pressed={onX === x}
                  className={cx(
                    "flex items-center justify-center gap-2 rounded-xl py-2 text-sm font-bold transition",
                    onX === x ? "bg-surface-solid text-fg shadow-[0_2px_10px_-2px_rgba(15,23,42,.25)] ring-1 ring-line" : "text-fg-3 hover:text-fg",
                  )}
                >
                  {x ? <XLogo size={14} /> : <Youtube className="size-4 text-[#ff0033]" />}
                  {x ? "X" : "YouTube"}
                </button>
              ))}
            </div>
            <label className="mb-2 block text-sm font-bold" htmlFor="yt">
              {onX ? t("x.create.link") : t("create.link")}
            </label>
            <div className="relative">
              <Link2 className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-3" />
              <input
                id="yt"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onPaste={(e) => {
                  const text = e.clipboardData.getData("text");
                  if (onX) return;
                  const r = analyzeYouTube(text);
                  if (r.ok) {
                    e.preventDefault();
                    setInput(canonicalYouTubeUrl(r.value));
                  }
                }}
                placeholder={onX ? t("x.create.placeholder") : t("create.linkPlaceholder")}
                aria-invalid={!!parseError || !!preview.error}
                className={cx(
                  "h-12 w-full rounded-xl border bg-surface-2 pl-9 pr-10 text-sm outline-none focus:bg-surface",
                  parseError || preview.error ? "border-no/60 focus:border-no" : "border-line focus:border-accent",
                )}
                autoComplete="off"
                spellCheck={false}
                inputMode="url"
              />
              {input && (
                <button
                  onClick={() => setInput("")}
                  aria-label={t("common.clear")}
                  className="absolute right-2 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-full text-fg-3 hover:bg-surface-2 hover:text-fg"
                >
                  <X className="size-4" />
                </button>
              )}
            </div>
            {onX ? (
              <XLinkStatus parsed={parsedX} fetching={preview.isFetching} resolved={!!p && !preview.isFetching} parseError={parseError} />
            ) : (
              <LinkStatus parsed={parsedYt} fetching={preview.isFetching} resolved={!!p && !preview.isFetching} parseError={parseError} />
            )}
            {preview.error && !parseError && (
              <p className="mt-2 flex items-center gap-1.5 text-sm text-no">
                <AlertCircle className="size-4 shrink-0" />
                {(preview.error as Error).message}
              </p>
            )}
            {onX && <p className="mt-3 text-xs leading-relaxed text-fg-3">{t("x.create.hint")}</p>}
            {cfg.data && !onX && (
              <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-fg-3">{t("create.orTry")}</span>
                {cfg.data.simTargets
                  .filter((s) => s.kind === targetKindOf(type))
                  .slice(0, 4)
                  .map((s) => (
                    <button key={s.id} onClick={() => setInput(s.id)} className="rounded-full border border-line px-2.5 py-1 font-medium text-fg-2 hover:border-accent hover:text-accent">
                      {s.kind === "video" ? s.title.slice(0, 28) + (s.title.length > 28 ? "…" : "") : s.channel}
                    </button>
                  ))}
              </div>
            )}
          </Card>

          {duel && (
            <Card className="p-5">
              <label className="mb-2 flex items-center gap-2 text-sm font-bold" htmlFor="yt-b">
                <span className="rounded bg-[#f97316] px-1.5 text-[11px] font-black text-white">B</span>
                {t("create.versusLink")}
              </label>
              <div className="relative">
                <Swords className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-3" />
                <input
                  id="yt-b"
                  value={versusInput}
                  onChange={(e) => setVersusInput(e.target.value)}
                  onPaste={(e) => {
                    const r = analyzeYouTube(e.clipboardData.getData("text"));
                    if (r.ok) {
                      e.preventDefault();
                      setVersusInput(canonicalYouTubeUrl(r.value));
                    }
                  }}
                  placeholder={t("create.versusPlaceholder")}
                  className="h-12 w-full rounded-xl border border-line bg-surface-2 pl-9 pr-3 text-sm outline-none focus:border-accent focus:bg-surface"
                  autoComplete="off"
                  spellCheck={false}
                  inputMode="url"
                />
              </div>
              {parsedB && !parsedB.ok && parsedB.error !== "empty" && <p className="mt-2 text-xs text-no">{t(`create.parseErr.${parsedB.error}`)}</p>}
              {parsedB?.ok && parsedB.value.kind !== "video" && <p className="mt-2 text-xs text-no">{t("create.versusNeedsVideo")}</p>}
              <p className="mt-2 text-xs text-fg-3">{t("create.versusHint")}</p>
            </Card>
          )}

          <Card className="p-5">
            <div className="mb-2 text-sm font-bold">{t("create.type")}</div>
            <div className="grid grid-cols-2 gap-2">
              {(onX
                ? ([
                    ["x_post_likes", Heart, t("x.create.typeLikes"), t("x.create.typeLikesSub")],
                    ["x_post_reposts", Repeat2, t("x.create.typeReposts"), t("x.create.typeRepostsSub")],
                    ["x_post_views", Eye, t("x.create.typeViews"), t("x.create.typeViewsSub")],
                    ["x_followers", UserPlus, t("x.create.typeFollowers"), t("x.create.typeFollowersSub")],
                  ] as const)
                : ([
                    ["video_views", Eye, t("create.typeViews"), t("create.typeViewsSub")],
                    ["channel_subs", Users, t("create.typeSubs"), t("create.typeSubsSub")],
                    ["channel_views", Tv, t("create.typeChannelViews"), t("create.typeChannelViewsSub")],
                    ["video_duel", Swords, t("create.typeDuel"), t("create.typeDuelSub")],
                  ] as const)
              ).map(([v, Icon, title, sub]) => (
                <button
                  key={v}
                  onClick={() => setType(v)}
                  aria-pressed={type === v}
                  className={cx(
                    "flex items-start gap-3 rounded-xl border-2 p-3 text-left transition",
                    type === v ? "border-accent bg-accent-soft" : "border-line hover:border-line-strong",
                  )}
                >
                  <Icon className={cx("mt-0.5 size-5 shrink-0", type === v ? "text-accent" : "text-fg-3")} />
                  <span>
                    <span className="block text-sm font-bold">{title}</span>
                    <span className="block text-xs text-fg-3">{sub}</span>
                  </span>
                </button>
              ))}
            </div>

            <div className="mb-2 mt-5 text-sm font-bold">{t("create.deadline")}</div>
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map((pr) => (
                <button
                  key={pr.key}
                  onClick={() => setPreset(pr.key)}
                  className={cx(
                    "rounded-lg px-3 py-1.5 text-sm font-semibold",
                    preset === pr.key ? "bg-fg text-bg" : "bg-surface-2 text-fg-2 hover:text-fg",
                  )}
                >
                  {pr.key}
                </button>
              ))}
              <button
                onClick={() => setPreset("custom")}
                className={cx("flex items-center gap-1 rounded-lg px-3 py-1.5 text-sm font-semibold", preset === "custom" ? "bg-fg text-bg" : "bg-surface-2 text-fg-2 hover:text-fg")}
              >
                <CalendarClock className="size-3.5" />
                {t("create.custom")}
              </button>
            </div>
            {preset === "custom" && (
              <input
                type="datetime-local"
                value={toLocalInput(customTs)}
                min={toLocalInput(nowSecs() + RULES.minDurationSecs)}
                onChange={(e) => setCustomTs(Math.floor(new Date(e.target.value).getTime() / 1000))}
                className="mt-2 h-10 rounded-xl border border-line bg-surface-2 px-3 text-sm outline-none focus:border-accent"
              />
            )}
            <p className="mt-2 text-xs text-fg-3">
              {fmtDate(deadlineTs)} · {fmtRelative(deadlineTs)}
              {!durationOk && <span className="ml-2 text-no">15 min – 180 d</span>}
            </p>

            {duel ? (
              <div className="mt-5 rounded-xl bg-surface-2 p-3 text-sm">
                <div className="mb-1 font-bold">{t("create.duelRuleTitle")}</div>
                <p className="text-xs text-fg-2">{t("create.duelRule")}</p>
                {exists && <p className="mt-1 text-xs text-no">{t("create.exists")}</p>}
              </div>
            ) : (
            <>
            <div className="mb-2 mt-5 flex items-center justify-between">
              <span className="text-sm font-bold">{t("create.target")}</span>
              {p && <span className="text-xs text-fg-3">{t("create.min", { v: fmtInt(p.minThreshold) })}</span>}
            </div>
            {preview.isFetching && !p ? (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-16" />
                ))}
              </div>
            ) : p ? (
              <>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {p.suggestions.map((s) => (
                    <button
                      key={s.threshold}
                      onClick={() => {
                        setThreshold(s.threshold);
                        setCustomText("");
                      }}
                      className={cx(
                        "rounded-xl border-2 p-2.5 text-left transition",
                        threshold === s.threshold && !customText ? "border-accent bg-accent-soft" : "border-line hover:border-line-strong",
                      )}
                    >
                      <div className="text-base font-extrabold tabular">{fmtTarget(s.threshold)}</div>
                      <div className="text-xs text-fg-3">{t("create.chance", { p: fmtPct(s.probability) })}</div>
                    </button>
                  ))}
                </div>
                <input
                  inputMode="numeric"
                  value={customText}
                  onChange={(e) => {
                    const raw = e.target.value.replace(/[^\d]/g, "");
                    setCustomText(raw ? fmtInt(Number(raw)) : "");
                    setThreshold(raw ? normalizeThreshold(type, Number(raw)) : null);
                  }}
                  placeholder={t("create.customTarget")}
                  className="mt-2 h-10 w-full rounded-xl border border-line bg-surface-2 px-3 text-sm tabular outline-none focus:border-accent focus:bg-surface"
                />
                {type === "channel_subs" && customText && threshold && <p className="mt-1 text-xs text-fg-3">→ {fmtInt(threshold)} (3 s.f.)</p>}
                {tooLow && <p className="mt-1 text-xs text-no">{t("create.min", { v: fmtInt(p.minThreshold) })}</p>}
                {exists && <p className="mt-1 text-xs text-no">{t("create.exists")}</p>}
                <p className="mt-2 text-xs text-fg-3">{t("create.modelNote")}</p>
              </>
            ) : (
              <p className="rounded-xl bg-surface-2 p-3 text-sm text-fg-3">{t("create.needLink")}</p>
            )}
            </>
            )}
          </Card>
        </div>

        {/* ---------------- preview + submit ---------------- */}
        <div className="lg:sticky lg:top-20 lg:self-start">
          <Card className="overflow-hidden">
            <div className="relative aspect-video bg-surface-2">
              {target && duel && p?.versus ? (
                <div className="relative grid size-full grid-cols-2">
                  <img src={"thumbnail" in target ? target.thumbnail : ""} alt="" className="size-full object-cover" />
                  <img src={p.versus.target.thumbnail} alt="" className="size-full object-cover" />
                  <span className="absolute left-1/2 top-1/2 grid size-9 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-fg text-[11px] font-black italic text-bg ring-2 ring-white/70">VS</span>
                </div>
              ) : target && xMetaOf(target) ? (
                <XThumb m={{ x: xMetaOf(target), thumbnail: "", title: targetFace(target).title, type }} />
              ) : target && "thumbnail" in target ? <img src={target.thumbnail} alt="" className="size-full object-cover" /> : <div className="grid size-full place-items-center text-sm text-fg-3">{preview.isFetching ? t(onX ? "create.loadingX" : "create.loading") : t("create.preview")}</div>}
              {sim && <Badge className="absolute left-2 top-2 !bg-warn !text-white">{t("create.simBadge")}</Badge>}
            </div>
            <div className="space-y-4 p-4">
              {target && p ? (
                <>
                  <div className="flex items-center gap-2">
                    <Avatar src={targetFace(target).avatar} name={targetFace(target).name} size={28} />
                    <div className="min-w-0">
                      <div className="flex min-w-0 items-center gap-1">
                        <span className="truncate text-sm font-bold">{targetFace(target).title}</span>
                        {(target.kind === "x_post" || target.kind === "x_account") && <XVerified kind={target.verified} size={14} />}
                      </div>
                      <div className="truncate text-xs text-fg-3">
                        {targetFace(target).handle} ·{" "}
                        {target.kind === "video" || target.kind === "x_post"
                          ? t(target.kind === "x_post" ? "create.postedAge" : "create.age", { v: fmtRelative(target.publishedAt) })
                          : t("create.since", { v: fmtDate(target.publishedAt, false) })}
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3 rounded-xl bg-surface-2 p-3 text-sm">
                    {duel && p.versus ? (
                      <div>
                        <div className="text-xs text-fg-3">{t("create.duelNow")}</div>
                        <div className="font-bold tabular">
                          <span className="text-accent">{fmtCompact(p.versus.aCurrent)}</span> <span className="text-fg-3">vs</span> <span className="text-[#f97316]">{fmtCompact(p.versus.current)}</span>
                        </div>
                        <div className="text-xs text-fg-3">
                          {t("create.perDay", { v: fmtCompact(p.perDay) })} · {fmtCompact(p.versus.perDay)}
                        </div>
                      </div>
                    ) : (
                    <div>
                      <div className="text-xs text-fg-3">{t("create.current")}</div>
                      <div className="font-bold tabular">{fmtInt(p.current)}</div>
                      <div className="text-xs text-fg-3">{t("create.perDay", { v: fmtCompact(p.perDay) })}</div>
                    </div>
                    )}
                    <div>
                      <div className="text-xs text-fg-3">{t("create.openingChance")}</div>
                      <div className="text-xl font-extrabold tabular">{chance !== null ? fmtPct(chance) : "—"}</div>
                    </div>
                  </div>
                  {threshold && !duel && <ProgressBar current={p.current} target={threshold} />}
                  <div>
                    <div className="mb-1 text-xs font-semibold text-fg-3">{t("create.questionPreview")}</div>
                    <div className="text-[15px] font-bold leading-snug">{questionText || "—"}</div>
                    <p className="mt-1 text-xs text-fg-3">{t("create.rulesPreview")}</p>
                  </div>
                </>
              ) : (
                <p className="text-sm text-fg-3">{t("create.needLink")}</p>
              )}

              <div className="rounded-2xl bg-surface-2 p-3 ring-1 ring-inset ring-line">
                <div className="mb-2 flex items-center gap-2 text-sm font-bold">
                  <ShieldCheck className="size-4 text-accent" />
                  {t("create.costTitle")}
                </div>
                <dl className="space-y-1.5 text-xs">
                  <CostRow label={t("create.feeLine")} hint={t("create.feeHint")} value={`${RULES.creationFee} mUSDC`} />
                  <CostRow label={t("create.bondLine")} hint={t("create.bondHint")} value={`${RULES.creatorBond} mUSDC`} />
                  <div className="flex items-center justify-between border-t border-line pt-1.5 text-sm font-extrabold">
                    <span>{t("create.totalNow")}</span>
                    <span className="tabular">{RULES.creatorBond + RULES.creationFee} mUSDC</span>
                  </div>
                </dl>
                <div className="mt-3 space-y-1 text-[11px] leading-relaxed text-fg-3">
                  <p>• {t("create.seeded", { v: RULES.seedLiquidity })}</p>
                  <p>• {t("create.earnLine", { pct: (FEE_OF_VOLUME.lister * 100).toFixed(1) })}</p>
                  <p>• {t("create.bondSub")}</p>
                </div>
              </div>

              {/* optional: deepen the pool (and the order book) from minute one */}
              <div className="rounded-2xl bg-surface-2 p-3 ring-1 ring-inset ring-line">
                <div className="mb-1 flex items-center justify-between gap-2 text-sm font-bold">
                  <span>{t("create.boostTitle")}</span>
                  <span className="text-xs font-semibold text-fg-3">{t("create.optional")}</span>
                </div>
                <p className="mb-2 text-[11px] leading-relaxed text-fg-3">{t("create.boostSub")}</p>
                <div className="flex gap-1.5">
                  {[0, 10, 25, 50, 100].map((v) => (
                    <button
                      key={v}
                      onClick={() => setBoost(v)}
                      aria-pressed={boost === v}
                      className={cx("flex-1 rounded-full py-1.5 text-xs font-bold transition", boost === v ? "lg lg-dark" : "lg lg-clear text-fg-2")}
                    >
                      {v === 0 ? t("create.boostNone") : `$${v}`}
                    </button>
                  ))}
                </div>
              </div>

              {!acc.address ? (
                <Button size="lg" className="w-full" onClick={acc.openConnect}>
                  {t("account.connect")}
                </Button>
              ) : (
                <Button size="lg" className="w-full" disabled={!canSubmit || !!lowFunds} loading={stage !== "idle"} onClick={submit}>
                  {stage === "validating" ? t("create.validating") : stage === "paying" ? t("create.paying") : stage === "creating" ? t("create.submitting") : t("create.submit")}
                </Button>
              )}
              {lowFunds && (
                <p className="text-center text-xs text-no">
                  {t("trade.insufficient")} · {fmtUsd(acc.balances!.usdc)} mUSDC
                </p>
              )}
              <p className="text-center text-xs text-fg-3">
                <Link to="/how-it-works" className="hover:underline">
                  {t("nav.how")}
                </Link>
              </p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

function CostRow({ label, hint, value }: { label: string; hint: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div>
        <dt className="font-semibold text-fg">{label}</dt>
        <dd className="text-fg-3">{hint}</dd>
      </div>
      <span className="shrink-0 font-bold tabular">{value}</span>
    </div>
  );
}

/** What we understood from a pasted X link. */
function XLinkStatus({ parsed, fetching, resolved, parseError }: { parsed: XParseResult | null; fetching: boolean; resolved: boolean; parseError: string | null }) {
  const { t } = useTranslation();
  if (parseError)
    return (
      <p className="mt-2 flex items-center gap-1.5 text-sm text-no">
        <AlertCircle className="size-4 shrink-0" />
        {t(`x.create.parseErr.${parseError}`)}
      </p>
    );
  if (!parsed?.ok) return null;
  const v = parsed.value;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
      <span className="inline-flex items-center gap-1.5 rounded-full bg-fg px-2.5 py-1 font-semibold text-bg">
        <XLogo size={11} />
        {v.kind === "post" ? t("x.create.detectedPost") : t("x.create.detectedAccount")}
      </span>
      <span className="font-mono text-fg-3">{v.kind === "post" ? v.id : `@${v.handle}`}</span>
      {fetching ? (
        <span className="inline-flex items-center gap-1 text-fg-3">
          <Loader2 className="size-3.5 animate-spin" />
          {t("create.detected.checking")}
        </span>
      ) : resolved ? (
        <span className="inline-flex items-center gap-1 font-semibold text-yes">
          <CheckCircle2 className="size-3.5" />
          {t("create.detected.found")}
        </span>
      ) : null}
    </div>
  );
}

/** What we understood from the pasted link, before and after the server resolves it. */
function LinkStatus({ parsed, fetching, resolved, parseError }: { parsed: YtParseResult | null; fetching: boolean; resolved: boolean; parseError: string | null }) {
  const { t } = useTranslation();
  if (parseError)
    return (
      <p className="mt-2 flex items-center gap-1.5 text-sm text-no">
        <AlertCircle className="size-4 shrink-0" />
        {t(`create.parseErr.${parseError}`)}
      </p>
    );
  if (!parsed?.ok) return null;
  const v = parsed.value;
  const icon =
    v.kind === "video" ? (v.format === "short" ? <Smartphone className="size-3.5" /> : v.format === "live" ? <Radio className="size-3.5" /> : <Youtube className="size-3.5" />) : <Users className="size-3.5" />;
  const label =
    v.kind === "video"
      ? t(`create.detected.${v.format}`)
      : v.kind === "handle"
        ? t("create.detected.channel")
        : t("create.detected.channel");
  const ident = v.kind === "video" ? v.id : v.kind === "handle" ? `@${v.handle}` : v.kind === "channel" ? v.id : `/${v.path}`;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
      <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-2.5 py-1 font-semibold text-accent">
        {icon}
        {label}
      </span>
      <span className="font-mono text-fg-3">{ident}</span>
      {fetching ? (
        <span className="inline-flex items-center gap-1 text-fg-3">
          <Loader2 className="size-3.5 animate-spin" />
          {t("create.detected.checking")}
        </span>
      ) : resolved ? (
        <span className="inline-flex items-center gap-1 font-semibold text-yes">
          <CheckCircle2 className="size-3.5" />
          {t("create.detected.found")}
        </span>
      ) : null}
    </div>
  );
}
