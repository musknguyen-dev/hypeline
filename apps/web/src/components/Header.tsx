import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ArrowRight,
  BarChart3,
  Check,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  Globe,
  LogOut,
  Menu as MenuIcon,
  Monitor,
  Moon,
  Palette,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Settings2,
  Sun,
  Upload,
  User,
  UserRound,
  Wallet,
  X,
  ArrowDownToLine,
} from "lucide-react";
import { marketPath, solscanAccount } from "@hypeline/shared";
import { LANGUAGES } from "../i18n";
import { useAccount } from "../lib/account";
import { api, useSearch } from "../lib/api";
import { CREATE_ENABLED } from "../lib/features";
import { openDeposit } from "../lib/deposit";
import { fmtPct, fmtUsd, shortAddr } from "../lib/format";
import { useHoldings } from "../lib/portfolio";
import { useTheme, type ThemePref } from "../lib/theme";
import { useQuestion } from "./market";
import { Avatar, Button, cx, Modal, Spinner, Thumb, WalletAvatar } from "./ui";

// ------------------------------------------------------------------ helpers

function useClickOutside(onOut: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && onOut();
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [onOut]);
  return ref;
}

function useDebounced<T>(v: T, ms = 220) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const id = setTimeout(() => setD(v), ms);
    return () => clearTimeout(id);
  }, [v, ms]);
  return d;
}

const MenuItem = ({ onClick, children, active, danger }: { onClick?: () => void; children: ReactNode; active?: boolean; danger?: boolean }) => (
  <button
    onClick={onClick}
    className={cx(
      "flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium transition hover:bg-surface-2",
      danger ? "text-no" : "text-fg",
    )}
  >
    {children}
    {active && <Check className="ml-auto size-4 text-accent" />}
  </button>
);

export function Logo() {
  return (
    <Link to="/" className="flex shrink-0 items-center gap-2" aria-label="Hypeline">
      <img src="/favicon.svg" alt="" className="size-8" />
      <span className="hidden text-[17px] font-extrabold tracking-tight sm:inline">Hypeline</span>
    </Link>
  );
}

function DevnetPill() {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-warn-soft px-2 py-0.5 text-[11px] font-bold text-warn">
      <span className="size-1.5 rounded-full bg-warn live-dot" />
      {t("nav.devnet")}
    </span>
  );
}

// ------------------------------------------------------------------ search

export function SearchBox({ className, autoFocus, onDone }: { className?: string; autoFocus?: boolean; onDone?: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const question = useQuestion();
  const [q, setQ] = useState(() => (pathname === "/search" ? new URLSearchParams(search).get("q") ?? "" : ""));
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(-1);
  const dq = useDebounced(q.trim());
  const res = useSearch(dq);
  const ref = useClickOutside(() => setOpen(false));
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (pathname === "/search") setQ(new URLSearchParams(search).get("q") ?? "");
  }, [pathname, search]);

  // "/" focuses search like most trading apps
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "/" && !/input|textarea/i.test((e.target as HTMLElement).tagName)) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  const markets = (res.data?.markets ?? []).slice(0, 5);
  const creators = (res.data?.creators ?? []).slice(0, 3);
  const go = (to: string) => {
    setOpen(false);
    onDone?.();
    navigate(to);
  };
  const submit = () => {
    if (hi >= 0 && hi < markets.length) return go(marketPath(markets[hi]));
    if (q.trim()) go(`/search?q=${encodeURIComponent(q.trim())}`);
  };

  return (
    <div ref={ref} className={cx("relative", className)}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-fg-3" />
        <input
          ref={inputRef}
          value={q}
          autoFocus={autoFocus}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
            setHi(-1);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setHi((h) => Math.min(markets.length - 1, h + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setHi((h) => Math.max(-1, h - 1));
            } else if (e.key === "Escape") setOpen(false);
          }}
          placeholder={t("nav.search")}
          className="h-10 w-full rounded-full border border-line bg-surface-2 pl-10 pr-10 text-sm outline-none transition placeholder:text-fg-3 focus:border-accent focus:bg-surface-solid focus:shadow-[0_0_0_4px_var(--ring)]"
          aria-label={t("nav.search")}
        />
        {q ? (
          <button type="button" aria-label={t("common.close")} onClick={() => setQ("")} className="absolute right-3 top-1/2 -translate-y-1/2 text-fg-3 hover:text-fg">
            <X className="size-4" />
          </button>
        ) : (
          <kbd className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded-md border border-line px-1.5 text-[10px] font-semibold text-fg-3 lg:block">/</kbd>
        )}
      </form>

      {open && q.trim() && (
        <div className="glass-strong rise absolute inset-x-0 top-12 z-50 overflow-hidden rounded-2xl p-1.5">
          {res.isFetching && !res.data ? (
            <div className="grid h-24 place-items-center">
              <Spinner />
            </div>
          ) : markets.length === 0 && creators.length === 0 ? (
            <p className="px-3 py-4 text-sm text-fg-3">{t("search.noResults", { q })}</p>
          ) : (
            <>
              {markets.length > 0 && <div className="px-3 pb-1 pt-2 text-[11px] font-bold uppercase tracking-wide text-fg-3">{t("search.markets")}</div>}
              {markets.map((m, i) => (
                <button
                  key={m.id}
                  onMouseEnter={() => setHi(i)}
                  onClick={() => go(marketPath(m))}
                  className={cx("flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition", hi === i && "bg-surface-2")}
                >
                  <Thumb src={m.thumbnail} className="aspect-video w-14 shrink-0 rounded-lg object-cover" />
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-1 text-sm font-semibold">{question(m)}</span>
                    <span className="line-clamp-1 text-xs text-fg-3">{m.channelTitle}</span>
                  </span>
                  <span className="shrink-0 text-sm font-bold tabular">{fmtPct(m.price)}</span>
                </button>
              ))}
              {creators.length > 0 && <div className="px-3 pb-1 pt-2 text-[11px] font-bold uppercase tracking-wide text-fg-3">{t("search.creators")}</div>}
              {creators.map((c) => (
                <button
                  key={c.id}
                  onClick={() => go(`/search?q=${encodeURIComponent(c.title)}&tab=creators`)}
                  className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition hover:bg-surface-2"
                >
                  <Avatar src={c.avatar} name={c.title} size={28} />
                  <span className="flex-1 truncate text-sm font-semibold">{c.title}</span>
                  <span className="text-xs text-fg-3">{t("search.marketCount", { n: c.markets })}</span>
                </button>
              ))}
              <button
                onClick={() => go(`/search?q=${encodeURIComponent(q.trim())}`)}
                className="mt-1 flex w-full items-center justify-center gap-1.5 rounded-xl border-t border-line px-3 py-2.5 text-sm font-semibold text-accent hover:bg-surface-2"
              >
                {t("search.seeAll", { q: q.trim() })}
                <ArrowRight className="size-4" />
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ settings rows (inside menus)

function SettingsRows() {
  const { t, i18n } = useTranslation();
  const { pref, setPref } = useTheme();
  const themes: { v: ThemePref; icon: ReactNode }[] = [
    { v: "light", icon: <Sun className="size-4" /> },
    { v: "dark", icon: <Moon className="size-4" /> },
    { v: "system", icon: <Monitor className="size-4" /> },
  ];
  return (
    <div className="space-y-2.5 px-3 py-2">
      <div>
        <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-fg-3">
          <Globe className="size-3.5" />
          {t("common.language")}
        </div>
        <div className="grid grid-cols-5 gap-1 rounded-xl bg-surface-2 p-1">
          {LANGUAGES.map((l) => (
            <button
              key={l.code}
              title={l.label}
              onClick={() => void i18n.changeLanguage(l.code)}
              className={cx(
                "rounded-lg py-1.5 text-[11px] font-bold transition",
                i18n.resolvedLanguage === l.code ? "bg-surface-solid text-fg shadow-card" : "text-fg-3 hover:text-fg",
              )}
            >
              {l.code.toUpperCase()}
            </button>
          ))}
        </div>
      </div>
      <div>
        <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-fg-3">
          <Palette className="size-3.5" />
          {t("common.theme")}
        </div>
        <div className="grid grid-cols-3 gap-1 rounded-xl bg-surface-2 p-1">
          {themes.map((o) => (
            <button
              key={o.v}
              onClick={() => setPref(o.v)}
              className={cx(
                "flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-semibold transition",
                pref === o.v ? "bg-surface-solid text-fg shadow-card" : "text-fg-3 hover:text-fg",
              )}
            >
              {o.icon}
              {t(`theme.${o.v}`)}
            </button>
          ))}
        </div>
      </div>
      <div className="flex items-center justify-between text-xs text-fg-3">
        <span>{t("account.network")}</span>
        <DevnetPill />
      </div>
    </div>
  );
}

function Dropdown({ button, children, label, width = "w-80" }: { button: ReactNode; children: (close: () => void) => ReactNode; label: string; width?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useClickOutside(() => setOpen(false));
  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-label={label}
        aria-expanded={open}
        className={cx("flex h-10 items-center gap-1.5 rounded-full px-1.5 transition hover:bg-surface-2", open && "bg-surface-2")}
      >
        {button}
      </button>
      {open && <div className={cx("glass-strong rise absolute right-0 top-12 z-50 rounded-2xl p-1.5", width)}>{children(() => setOpen(false))}</div>}
    </div>
  );
}

/** Settings menu for visitors who have not connected yet. */
function GuestMenu() {
  const { t } = useTranslation();
  const acc = useAccount();
  return (
    <Dropdown label={t("account.settings")} width="w-72" button={<span className="grid size-8 place-items-center text-fg-2"><MenuIcon className="size-5" /></span>}>
      {() => (
        <>
          <SettingsRows />
          <div className="my-1 h-px bg-line" />
          <Link to="/oracle">
            <MenuItem>
              <Radio className="size-4" />
              {t("nav.oracle")}
            </MenuItem>
          </Link>
          <Link to="/how-it-works">
            <MenuItem>
              <Settings2 className="size-4" />
              {t("nav.how")}
            </MenuItem>
          </Link>
          <MenuItem onClick={acc.openConnect}>
            <Wallet className="size-4" />
            {t("account.connect")}
          </MenuItem>
        </>
      )}
    </Dropdown>
  );
}

// ------------------------------------------------------------------ account

function BalanceBox() {
  const { t } = useTranslation();
  const acc = useAccount();
  const holdings = useHoldings();
  // nothing to trade with yet: veil the figures and put Deposit right on top of them
  const empty = !!acc.balances && !holdings.loading && acc.balances.usdc < 0.01 && holdings.value < 0.01;
  return (
    <div className="relative hidden md:block">
      <Link
        to="/portfolio"
        tabIndex={empty ? -1 : undefined}
        aria-hidden={empty || undefined}
        className={cx("flex items-center gap-1 rounded-full px-2 py-1 transition hover:bg-surface-2", empty && "pointer-events-none select-none blur-[2.5px]")}
      >
        <Figure label={t("nav.portfolioShort")} value={holdings.loading ? null : holdings.value} tone="yes" />
        <Figure label={t("nav.cash")} value={acc.balances ? acc.balances.usdc : null} />
      </Link>
      {empty && (
        <button
          onClick={openDeposit}
          aria-label={t("deposit.button")}
          className="group absolute inset-0 flex items-center justify-center rounded-full bg-surface/30 ring-1 ring-inset ring-line backdrop-blur-[2px] transition hover:bg-surface/10"
        >
          <span className="inline-flex h-7 items-center gap-1 rounded-full bg-accent px-3 text-xs font-bold text-white shadow-[0_6px_16px_-6px_var(--color-accent)] transition group-hover:brightness-110 group-active:scale-[0.97]">
            <ArrowDownToLine className="size-3.5" />
            {t("deposit.button")}
          </span>
        </button>
      )}
    </div>
  );
}

/** Mobile: one compact balance chip; tap to see cash, positions and gas. */
function BalanceChip() {
  const { t } = useTranslation();
  const acc = useAccount();
  const holdings = useHoldings();
  const cash = acc.balances?.usdc ?? null;
  const total = cash === null ? null : cash + holdings.value;
  const rows: { label: string; value: string; tone?: string }[] = [
    { label: t("nav.cash"), value: cash === null ? "…" : `$${fmtUsd(cash)}` },
    { label: t("nav.portfolioShort"), value: holdings.loading ? "…" : `$${fmtUsd(holdings.value)}`, tone: "text-yes" },
    { label: "SOL", value: acc.balances ? acc.balances.sol.toFixed(3) : "…" },
  ];
  const empty = !!acc.balances && !holdings.loading && (cash ?? 0) < 0.01 && holdings.value < 0.01;
  if (empty)
    return (
      <button
        onClick={openDeposit}
        className="relative flex h-8 items-center overflow-hidden rounded-full bg-surface-2 ring-1 ring-inset ring-line md:hidden"
      >
        <span className="px-2.5 text-sm font-extrabold tabular opacity-50 blur-[3px]">$0.00</span>
        <span className="absolute inset-0 flex items-center justify-center gap-1 bg-accent text-xs font-bold text-white">
          <ArrowDownToLine className="size-3.5" />
          {t("deposit.button")}
        </span>
      </button>
    );
  return (
    <div className="md:hidden">
      <Dropdown
        label={t("account.total")}
        width="w-64"
        button={
          <span className="flex h-8 items-center gap-1.5 rounded-full bg-surface-2 pl-2.5 pr-2 ring-1 ring-inset ring-line">
            <Wallet className="size-3.5 text-accent" />
            <span className="text-sm font-extrabold tabular">{total === null ? "…" : `$${fmtUsd(total)}`}</span>
            <ChevronDown className="size-3.5 text-fg-3" />
          </span>
        }
      >
        {(close) => (
          <div className="p-1.5">
            <div className="px-2 pb-2 pt-1">
              <div className="text-[11px] font-semibold text-fg-3">{t("account.total")}</div>
              <div className="text-2xl font-extrabold tabular">{total === null ? "…" : `$${fmtUsd(total)}`}</div>
            </div>
            <div className="divide-y divide-line rounded-xl bg-surface-2 px-3">
              {rows.map((r) => (
                <div key={r.label} className="flex items-center justify-between py-2 text-sm">
                  <span className="text-fg-2">{r.label}</span>
                  <span className={cx("font-bold tabular", r.tone)}>{r.value}</span>
                </div>
              ))}
            </div>
            <Button
              size="sm"
              className="mt-2 w-full"
              onClick={() => {
                close();
                openDeposit();
              }}
            >
              <ArrowDownToLine className="size-3.5" />
              {t("deposit.button")}
            </Button>
            <Link to="/portfolio" onClick={close} className="mt-1 block rounded-xl px-2 py-2 text-center text-sm font-semibold text-accent hover:bg-surface-2">
              {t("nav.portfolio")} →
            </Link>
          </div>
        )}
      </Dropdown>
    </div>
  );
}

const Figure = ({ label, value, tone }: { label: string; value: number | null; tone?: "yes" }) => (
  <span className="px-2 text-center leading-tight">
    <span className="block text-[10px] font-semibold text-fg-3">{label}</span>
    <span className={cx("block text-sm font-extrabold tabular", tone === "yes" && "text-yes")}>{value === null ? "…" : `$${fmtUsd(value)}`}</span>
  </span>
);

function AccountMenu() {
  const { t } = useTranslation();
  const acc = useAccount();
  const qc = useQueryClient();
  const holdings = useHoldings();
  const [funding, setFunding] = useState(false);
  const [keyOpen, setKeyOpen] = useState(false);
  const [nameOpen, setNameOpen] = useState(false);
  const addr = acc.address!;
  const total = (acc.balances?.usdc ?? 0) + holdings.value;
  return (
    <>
      <Dropdown
        label={t("account.wallet")}
        button={
          <span className="flex items-center gap-1.5">
            <span className="rounded-full bg-gradient-to-br from-accent to-accent-2 p-[1.5px]">
              <span className="block rounded-full bg-surface-solid p-[1px]">
                <WalletAvatar address={addr} size={28} />
              </span>
            </span>
            <ChevronDown className="size-4 text-fg-3" />
          </span>
        }
      >
        {(close) => (
          <>
            <div className="flex items-center gap-3 px-3 pb-2 pt-2.5">
              <WalletAvatar address={addr} size={42} />
              <div className="min-w-0 flex-1">
                <div className="truncate font-bold">{acc.user?.name ?? shortAddr(addr)}</div>
                <button
                  className="flex max-w-full items-center gap-1 truncate whitespace-nowrap text-xs text-fg-3 hover:text-fg"
                  onClick={() => {
                    void navigator.clipboard.writeText(addr);
                    toast.success(t("account.copied"));
                  }}
                >
                  {acc.kind === "burner" ? t("account.guestWallet") : t("account.wallet")} · {shortAddr(addr)}
                  <Copy className="size-3" />
                </button>
              </div>
              <DevnetPill />
            </div>

            <div className="mx-2 mb-2 rounded-2xl bg-surface-2 p-3">
              <div className="mb-2 flex items-end justify-between">
                <div>
                  <div className="text-[11px] font-semibold text-fg-3">{t("account.total")}</div>
                  <div className="text-2xl font-extrabold tabular">${fmtUsd(total)}</div>
                </div>
                <Link to="/portfolio" onClick={close} className="text-xs font-semibold text-accent hover:underline">
                  {t("nav.portfolio")} →
                </Link>
              </div>
              <div className="grid grid-cols-3 gap-2 text-sm">
                <Mini label={t("nav.portfolioShort")} value={`$${fmtUsd(holdings.value)}`} />
                <Mini label={t("nav.cash")} value={acc.balances ? `$${fmtUsd(acc.balances.usdc)}` : "…"} />
                <Mini label="SOL" value={acc.balances ? acc.balances.sol.toFixed(3) : "…"} />
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Button
                  size="sm"
                  onClick={() => {
                    close();
                    openDeposit();
                  }}
                >
                  <ArrowDownToLine className="size-3.5" />
                  {t("deposit.button")}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  loading={funding}
                  onClick={async () => {
                    setFunding(true);
                    const r = await acc.requestFunds();
                    setFunding(false);
                    if (r.ok) toast.success(t("account.funded"));
                    else toast.error(t(`deposit.errors.${r.reason}`, { defaultValue: t("account.fundError", { reason: r.reason }) }));
                  }}
                >
                  <RefreshCw className="size-3.5" />
                  {t("account.getFundsShort")}
                </Button>
              </div>
            </div>

            <Link to={`/profile/${addr}`} onClick={close}>
              <MenuItem>
                <UserRound className="size-4" />
                {t("account.profile")}
              </MenuItem>
            </Link>
            <Link to="/portfolio" onClick={close}>
              <MenuItem>
                <BarChart3 className="size-4" />
                {t("nav.portfolio")}
              </MenuItem>
            </Link>
            <Link to="/oracle" onClick={close}>
              <MenuItem>
                <Radio className="size-4" />
                {t("nav.oracle")}
              </MenuItem>
            </Link>
            {acc.signedIn && (
              <MenuItem
                onClick={() => {
                  setNameOpen(true);
                  close();
                }}
              >
                <User className="size-4" />
                {t("account.setName")}
              </MenuItem>
            )}
            <a href={solscanAccount(addr)} target="_blank" rel="noreferrer">
              <MenuItem>
                <ExternalLink className="size-4" />
                {t("account.explorer")}
              </MenuItem>
            </a>
            {acc.kind === "burner" && (
              <MenuItem
                onClick={() => {
                  setKeyOpen(true);
                  close();
                }}
              >
                <Download className="size-4" />
                {t("account.exportKey")}
              </MenuItem>
            )}
            <div className="my-1 h-px bg-line" />
            <SettingsRows />
            <div className="my-1 h-px bg-line" />
            <MenuItem
              danger
              onClick={() => {
                void acc.disconnect().then(() => qc.invalidateQueries());
                close();
              }}
            >
              <LogOut className="size-4" />
              {t("account.disconnect")}
            </MenuItem>
          </>
        )}
      </Dropdown>
      <GuestKeyModal open={keyOpen} onClose={() => setKeyOpen(false)} />
      <NameModal open={nameOpen} onClose={() => setNameOpen(false)} />
    </>
  );
}

const Mini = ({ label, value }: { label: string; value: string }) => (
  <div className="rounded-xl bg-surface-solid/70 px-2 py-1.5">
    <div className="text-[10px] font-semibold text-fg-3">{label}</div>
    <div className="truncate font-bold tabular">{value}</div>
  </div>
);

// ------------------------------------------------------------------ header

export function Header() {
  const { t } = useTranslation();
  const acc = useAccount();
  const [mobileSearch, setMobileSearch] = useState(false);
  const navLink = ({ isActive }: { isActive: boolean }) =>
    cx("rounded-full px-3 py-1.5 text-sm font-semibold transition", isActive ? "bg-surface-2 text-fg" : "text-fg-2 hover:text-fg");
  return (
    <header className="sticky top-0 z-40 px-2 pt-2 sm:px-4">
      <div className="glass mx-auto max-w-7xl rounded-[22px]">
        <div className="flex h-14 items-center gap-2 px-3 sm:gap-3 sm:px-4">
          <Logo />
          <SearchBox className="mx-1 hidden max-w-md flex-1 md:block" />
          <nav className="hidden items-center gap-0.5 xl:flex">
            <NavLink to="/" end className={navLink}>
              {t("nav.markets")}
            </NavLink>
            <NavLink to="/oracle" className={navLink}>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-1.5 rounded-full bg-no live-dot" />
                {t("nav.oracle")}
              </span>
            </NavLink>
            <NavLink to="/leaderboard" className={navLink}>
              {t("nav.leaderboard")}
            </NavLink>
            <NavLink to="/how-it-works" className={navLink}>
              {t("nav.how")}
            </NavLink>
          </nav>
          <div className="ml-auto flex items-center gap-1 sm:gap-1.5">
            <button
              className="grid size-10 place-items-center rounded-full text-fg-2 hover:bg-surface-2 md:hidden"
              onClick={() => setMobileSearch(true)}
              aria-label={t("nav.search")}
            >
              <Search className="size-5" />
            </button>
            {CREATE_ENABLED && (
              <Link
                to="/create"
                className="lg lg-white hidden h-10 items-center rounded-full px-5 text-sm font-bold md:inline-flex"
              >
                {t("nav.createShort")}
              </Link>
            )}
            {acc.address ? (
              <>
                <BalanceBox />
                <BalanceChip />
                <AccountMenu />
              </>
            ) : (
              <>
                <Button variant="secondary" className="!rounded-full" onClick={acc.openConnect}>
                  {t("account.connect")}
                </Button>
                <GuestMenu />
              </>
            )}
          </div>
        </div>
      </div>
      <Modal open={mobileSearch} onClose={() => setMobileSearch(false)} title={t("nav.search")}>
        <SearchBox autoFocus onDone={() => setMobileSearch(false)} />
        <div className="h-72" />
      </Modal>
    </header>
  );
}

// ------------------------------------------------------------------ modals

function NameModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const acc = useAccount();
  const qc = useQueryClient();
  const [name, setName] = useState(acc.user?.name ?? "");
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onClose={onClose} title={t("account.displayName")}>
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            const u = await api("/me", { method: "PATCH", json: { name } });
            qc.setQueryData(["me"], u);
            onClose();
          } catch (err) {
            toast.error((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <input
          value={name}
          maxLength={24}
          onChange={(e) => setName(e.target.value)}
          className="h-11 w-full rounded-xl border border-line bg-surface-2 px-3 outline-none focus:border-accent"
          autoFocus
        />
        <Button className="w-full" loading={busy} disabled={name.trim().length < 2}>
          {t("account.save")}
        </Button>
      </form>
    </Modal>
  );
}

function GuestKeyModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const acc = useAccount();
  const [show, setShow] = useState(false);
  const [imp, setImp] = useState("");
  const key = open ? acc.exportGuestKey() : null;
  return (
    <Modal
      open={open}
      onClose={() => {
        setShow(false);
        onClose();
      }}
      title={t("account.exportKey")}
    >
      <p className="mb-3 rounded-xl bg-warn-soft p-3 text-sm text-warn">{t("account.exportWarn")}</p>
      <div className="mb-4 break-all rounded-xl bg-surface-2 p-3 font-mono text-xs">{show ? key : "•".repeat(60)}</div>
      <div className="mb-6 flex gap-2">
        <Button variant="secondary" onClick={() => setShow((s) => !s)}>
          {show ? t("account.hide") : t("account.reveal")}
        </Button>
        <Button variant="secondary" onClick={() => key && navigator.clipboard.writeText(key).then(() => toast.success(t("common.copied")))}>
          <Copy className="size-4" /> {t("common.copy")}
        </Button>
      </div>
      <div className="mb-2 text-sm font-semibold">{t("account.importKey")}</div>
      <div className="flex gap-2">
        <input
          value={imp}
          onChange={(e) => setImp(e.target.value)}
          placeholder={t("account.importPlaceholder")}
          className="h-10 min-w-0 flex-1 rounded-xl border border-line bg-surface-2 px-3 font-mono text-xs outline-none focus:border-accent"
        />
        <Button
          variant="secondary"
          disabled={!imp}
          onClick={() => {
            try {
              acc.importGuestKey(imp);
              setImp("");
              onClose();
            } catch (e) {
              toast.error((e as Error).message);
            }
          }}
        >
          <Upload className="size-4" />
        </Button>
      </div>
      <button
        className="mt-5 text-sm font-semibold text-no hover:underline"
        onClick={() => {
          acc.resetGuest();
          onClose();
        }}
      >
        {t("account.resetGuest")}
      </button>
    </Modal>
  );
}
