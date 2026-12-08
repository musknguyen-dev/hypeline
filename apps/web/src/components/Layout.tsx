import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  BarChart3,
  Check,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  FlaskConical,
  Globe,
  Home,
  Info,
  LogOut,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Sun,
  Trophy,
  Upload,
  User,
  Wallet,
} from "lucide-react";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import { toast } from "sonner";
import { solscanAccount } from "@hypeline/shared";
import { LANGUAGES } from "../i18n";
import { useAccount } from "../lib/account";
import { api, useConfig } from "../lib/api";
import { useTheme, type ThemePref } from "../lib/theme";
import { fmtUsd, shortAddr } from "../lib/format";
import { Aurora, Button, cx, Modal, useSpotlight, WalletAvatar } from "./ui";
import { Header } from "./Header";
import { ErrorBoundary } from "./ErrorBoundary";
import { DepositModal } from "./DepositModal";
import { setNavVisible } from "../lib/navVisibility";
import { ChartFill, HomeFill, TrophyFill, UserFill } from "./NavIcons";
import { CREATE_ENABLED } from "../lib/features";

export function Layout() {
  const { pathname } = useLocation();
  useSpotlight();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return (
    <div className="flex min-h-dvh flex-col">
      <Aurora />
      <Header />
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 pb-24 pt-5 sm:px-6 md:pb-12">
        <ErrorBoundary where="page" resetKey={pathname} fallback={({ error, retry }) => <PageError error={error} retry={retry} />}>
          <Outlet />
        </ErrorBoundary>
      </main>
      <Footer />
      <MobileNav />
      <ConnectModal />
      <DepositModal />
    </div>
  );
}

/** A crash inside one page: the header and tab bar keep working, the user can retry or leave. */
function PageError({ error, retry }: { error: Error; retry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="glass rise mx-auto mt-10 max-w-md rounded-[28px] p-8 text-center">
      <div className="mx-auto mb-4 grid size-12 place-items-center rounded-2xl bg-warn-soft text-warn">
        <AlertTriangle className="size-6" />
      </div>
      <h1 className="mb-1 text-xl font-extrabold">{t("errors.title")}</h1>
      <p className="mb-5 text-sm text-fg-2">{t("errors.sub")}</p>
      {import.meta.env.DEV && <pre className="mb-4 whitespace-pre-wrap rounded-xl bg-surface-2 p-3 text-left text-xs text-fg-3">{error.message}</pre>}
      <div className="flex justify-center gap-2">
        <Button onClick={retry}>{t("errors.retry")}</Button>
        <Link to="/">
          <Button variant="secondary">{t("errors.home")}</Button>
        </Link>
      </div>
    </div>
  );
}

function ConnectModal() {
  const { t } = useTranslation();
  const acc = useAccount();
  const { wallets, select, connect } = useWallet();
  const installed = wallets.filter((w) => w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable);
  const [pending, setPending] = useState<string | null>(null);

  useEffect(() => {
    if (acc.address && acc.connectOpen) acc.closeConnect();
  }, [acc.address]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Modal open={acc.connectOpen} onClose={acc.closeConnect} title={t("account.connectTitle")}>
      <p className="mb-4 text-sm text-fg-2">{t("account.connectSub")}</p>
      <button
        onClick={acc.useGuest}
        className="spot glass mb-4 flex w-full items-center gap-3 rounded-2xl p-4 text-left ring-2 ring-accent/60 transition hover:brightness-105"
      >
        <span className="lg lg-primary grid size-11 place-items-center rounded-2xl">
          <FlaskConical className="size-5" />
        </span>
        <span className="min-w-0">
          <span className="block font-bold">{t("account.guest")}</span>
          <span className="block text-xs text-fg-2">{t("account.guestSub")}</span>
        </span>
      </button>
      <div className="space-y-2">
        {installed.map((w) => (
          <button
            key={w.adapter.name}
            onClick={async () => {
              setPending(w.adapter.name);
              try {
                select(w.adapter.name);
                await new Promise((r) => setTimeout(r, 50));
                await connect().catch(() => w.adapter.connect());
              } catch (e) {
                toast.error((e as Error).message || "Connection failed");
              } finally {
                setPending(null);
              }
            }}
            className="spot glass flex w-full items-center gap-3 rounded-2xl p-3 text-left"
          >
            <img src={w.adapter.icon} alt="" className="size-9 rounded-lg" />
            <span className="flex-1 font-semibold">{w.adapter.name}</span>
            {pending === w.adapter.name ? (
              <RefreshCw className="size-4 animate-spin text-fg-3" />
            ) : (
              <span className="text-xs font-semibold text-yes">{t("account.detected")}</span>
            )}
          </button>
        ))}
        {!installed.length && (
          <div className="rounded-2xl border border-dashed border-line p-4 text-sm text-fg-2">
            <div className="mb-2 flex items-center gap-2 font-semibold text-fg">
              {/* official Phantom mark (from @solana/wallet-adapter-phantom) */}
              <img src="/phantom.svg" alt="Phantom" className="size-6 rounded-md" /> {t("account.noWallets")}
            </div>
            <div className="flex gap-3">
              <a className="text-accent hover:underline" href="https://phantom.com/download" target="_blank" rel="noreferrer">
                {t("account.install")} Phantom
              </a>
              <a className="text-accent hover:underline" href="https://solflare.com/download" target="_blank" rel="noreferrer">
                {t("account.install")} Solflare
              </a>
            </div>
          </div>
        )}
      </div>
      <p className="mt-4 text-xs text-fg-3">{t("account.devnetNote")}</p>
    </Modal>
  );
}

function Footer() {
  const { t } = useTranslation();
  const cfg = useConfig();
  const cols: { title: string; links: { to: string; label: string; ext?: boolean }[] }[] = [
    {
      title: t("footer.product"),
      links: [
        { to: "/", label: t("nav.markets") },
        ...(CREATE_ENABLED ? [{ to: "/create", label: t("nav.create") }] : []),
        { to: "/oracle", label: t("nav.oracle") },
        { to: "/activity", label: t("home.activity") },
        { to: "/leaderboard", label: t("nav.leaderboard") },
      ],
    },
    {
      title: t("footer.trust"),
      links: [
        { to: "/how-it-works", label: t("nav.how") },
        { to: "/transparency", label: t("pages.transparency.nav") },
        { to: "/rewards", label: t("pages.rewards.nav") },
      ],
    },
    {
      title: t("footer.legal"),
      links: [
        { to: "/terms", label: t("legal.terms.title") },
        { to: "/privacy", label: t("legal.privacy.title") },
        ...(cfg.data ? [{ to: solscanAccount(cfg.data.keeper), label: `Oracle ${shortAddr(cfg.data.keeper)}`, ext: true }] : []),
      ],
    },
  ];
  return (
    <footer className="mt-10 border-t border-line backdrop-blur">
      <div className="mx-auto grid max-w-7xl gap-8 px-4 py-8 sm:px-6 md:grid-cols-[1.4fr_repeat(3,1fr)]">
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <img src="/favicon.svg" alt="" className="size-7" />
            <span className="text-lg font-extrabold">Hypeline</span>
          </div>
          <p className="max-w-xs text-sm text-fg-2">{t("footer.tagline")}</p>
          <p className="text-xs text-fg-3">
            {t("common.builtOn")} · {t("common.devnetBanner")}
            {cfg.data?.simulation && <span className="text-warn"> · {t("nav.simulation")}</span>}
          </p>
        </div>
        <div className="col-span-full grid grid-cols-3 gap-4 md:col-span-3">
          {cols.map((c) => (
            <div key={c.title}>
              <div className="mb-2 text-xs font-bold uppercase tracking-wider text-fg-3">{c.title}</div>
              <ul className="space-y-1.5 text-sm">
                {c.links.map((l) => (
                  <li key={l.to}>
                    {l.ext ? (
                      <a href={l.to} target="_blank" rel="noreferrer" className="break-all text-fg-2 hover:text-fg">
                        {l.label}
                      </a>
                    ) : (
                      <Link to={l.to} className="text-fg-2 hover:text-fg">
                        {l.label}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
      <div className="border-t border-line px-4 py-4 text-center text-xs text-fg-3 pb-24 md:pb-4">© 2026 Hypeline · {t("footer.notAdvice")}</div>
    </footer>
  );
}

/**
 * Hide the bottom bar while the user scrolls down to read, bring it back on
 * any scroll up (or near the top / bottom of the page).
 */
function useNavVisible() {
  const [visible, setVisible] = useState(true);
  const { pathname } = useLocation();
  useEffect(() => setVisible(true), [pathname]);
  useEffect(() => {
    let last = window.scrollY;
    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        const y = window.scrollY;
        const dy = y - last;
        const nearBottom = window.innerHeight + y >= document.documentElement.scrollHeight - 40;
        if (y < 60 || nearBottom) setVisible(true);
        else if (dy > 6) setVisible(false);
        else if (dy < -6) setVisible(true);
        if (Math.abs(dy) > 6) last = y;
        ticking = false;
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  useEffect(() => setNavVisible(visible), [visible]);
  return visible;
}

function MobileNav() {
  const { t } = useTranslation();
  const visible = useNavVisible();
  const acc = useAccount();
  const { pathname } = useLocation();
  const slots: { key: string; to?: string; label: string; icon: ReactNode; active: boolean; onClick?: () => void; create?: boolean }[] = [
    { key: "home", to: "/", label: t("nav.home"), icon: <HomeFill className="size-[22px]" />, active: pathname === "/" },
    { key: "lb", to: "/leaderboard", label: t("nav.leaderboard"), icon: <TrophyFill className="size-[22px]" />, active: pathname.startsWith("/leaderboard") },
    ...(CREATE_ENABLED ? [{ key: "create", to: "/create", label: t("nav.create"), icon: <Plus className="size-6" strokeWidth={2.8} />, active: pathname.startsWith("/create"), create: true }] : []),
    { key: "pf", to: "/portfolio", label: t("nav.portfolioShort"), icon: <ChartFill className="size-[22px]" />, active: pathname.startsWith("/portfolio") },
    acc.address
      ? { key: "me", to: `/profile/${acc.address}`, label: t("nav.profile"), icon: <UserFill className="size-[22px]" />, active: pathname === `/profile/${acc.address}` }
      : { key: "me", label: t("nav.profile"), icon: <UserFill className="size-[22px]" />, active: false, onClick: acc.openConnect },
  ];
  const activeIdx = slots.findIndex((s) => s.active && !s.create);
  const [lastIdx, setLastIdx] = useState(Math.max(0, activeIdx));
  useEffect(() => {
    if (activeIdx >= 0) setLastIdx(activeIdx);
  }, [activeIdx]);
  const w = 100 / slots.length;
  return (
    <nav
      aria-label="Main"
      className={cx(
        "lg-nav fixed inset-x-3 bottom-3 z-40 rounded-[26px] pb-[env(safe-area-inset-bottom)] transition-[transform,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform md:hidden",
        visible ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-[calc(100%+20px)] opacity-0",
      )}
    >
      <div className="relative flex h-[62px] items-stretch px-1.5">
        {/* sliding glass pill behind the active tab */}
        <span
          aria-hidden
          className={cx("lg-nav-pill absolute inset-y-1.5 rounded-[20px]", activeIdx < 0 && "opacity-0")}
          style={{ width: `calc((100% - 12px) / ${slots.length})`, left: `calc(6px + ${lastIdx} * (100% - 12px) / ${slots.length})`, transitionProperty: "left, opacity" }}
        />
        {slots.map((s) => {
          const body = s.create ? (
            <span className="lg lg-primary grid size-11 place-items-center rounded-[16px]">{s.icon}</span>
          ) : (
            <>
              <span className={cx("transition-transform duration-300", s.active && "scale-110")}>{s.icon}</span>
              <span className="max-w-full truncate px-0.5 text-[10px] font-bold tracking-tight">{s.label}</span>
            </>
          );
          const cls = cx(
            "relative z-[1] flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 transition-colors duration-200",
            s.active ? "lg-nav-active" : "text-fg-3 active:scale-95",
          );
          return s.to ? (
            <Link key={s.key} to={s.to} aria-label={s.label} aria-current={s.active ? "page" : undefined} className={cls}>
              {body}
            </Link>
          ) : (
            <button key={s.key} onClick={s.onClick} aria-label={s.label} className={cls}>
              {body}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
