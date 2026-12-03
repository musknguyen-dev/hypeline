import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  BadgeCheck,
  Coins,
  Database,
  Eye,
  Fingerprint,
  Gavel,
  HandCoins,
  Hash,
  LineChart,
  Link2,
  MousePointerClick,
  Plus,
  Search,
  ShieldAlert,
  Timer,
  Trophy,
  Wallet,
  Zap,
} from "lucide-react";
import { INTEGRITY_LEVELS, RULES } from "@hypeline/shared";
import { CREATE_ENABLED } from "../lib/features";
import { fmtUsd } from "../lib/format";
import { useSeo } from "../lib/seo";
import { Button, Card, cx } from "../components/ui";

const Section = ({ id, kicker, title, sub, children }: { id?: string; kicker: string; title: string; sub?: string; children: ReactNode }) => (
  <section id={id} className="scroll-mt-24 space-y-5">
    <div className="max-w-2xl">
      <div className="mb-1 text-xs font-bold uppercase tracking-[0.14em] text-accent">{kicker}</div>
      <h2 className="text-2xl font-extrabold tracking-tight sm:text-3xl">{title}</h2>
      {sub && <p className="mt-2 text-fg-2">{sub}</p>}
    </div>
    {children}
  </section>
);

const IconTile = ({ children, tone = "accent" }: { children: ReactNode; tone?: "accent" | "yes" | "no" | "warn" }) => (
  <span
    className={cx(
      "grid size-11 shrink-0 place-items-center rounded-2xl",
      tone === "accent" && "bg-accent-soft text-accent",
      tone === "yes" && "bg-yes-soft text-yes",
      tone === "no" && "bg-no-soft text-no",
      tone === "warn" && "bg-warn-soft text-warn",
    )}
  >
    {children}
  </span>
);

/** Interactive example: what happens to $X bought at a given chance. */
function PayoutCalculator() {
  const { t } = useTranslation();
  const [amount, setAmount] = useState(10);
  const [price, setPrice] = useState(25);
  const r = useMemo(() => {
    const fee = amount * (RULES.swapFeeBps / 10_000);
    const shares = (amount - fee) / (price / 100); // flat-price approximation for the example
    return { fee, shares, win: shares, profit: shares - amount };
  }, [amount, price]);
  return (
    <Card className="grid gap-6 p-5 sm:p-6 lg:grid-cols-[1fr_1.1fr]">
      <div className="space-y-5">
        <label className="block">
          <div className="mb-2 flex items-center justify-between text-sm font-semibold">
            <span>{t("how.calc.amount")}</span>
            <span className="tabular text-lg font-extrabold">${amount}</span>
          </div>
          <input type="range" min={1} max={200} value={amount} onChange={(e) => setAmount(Number(e.target.value))} className="w-full accent-[var(--accent)]" />
        </label>
        <label className="block">
          <div className="mb-2 flex items-center justify-between text-sm font-semibold">
            <span>{t("how.calc.price")}</span>
            <span className="tabular text-lg font-extrabold text-yes">{price}¢</span>
          </div>
          <input type="range" min={3} max={97} value={price} onChange={(e) => setPrice(Number(e.target.value))} className="w-full accent-[var(--yes)]" />
          <p className="mt-1 text-xs text-fg-3">{t("how.calc.priceHint", { p: price })}</p>
        </label>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-2xl bg-surface-2 p-4">
          <div className="text-xs font-semibold text-fg-3">{t("how.calc.shares")}</div>
          <div className="text-2xl font-extrabold tabular">{fmtUsd(r.shares)}</div>
          <div className="text-xs text-fg-3">{t("how.calc.fee", { fee: fmtUsd(r.fee) })}</div>
        </div>
        <div className="rounded-2xl bg-surface-2 p-4">
          <div className="text-xs font-semibold text-fg-3">{t("how.calc.cost")}</div>
          <div className="text-2xl font-extrabold tabular">${fmtUsd(amount)}</div>
          <div className="text-xs text-fg-3">{t("how.calc.maxLoss")}</div>
        </div>
        <div className="rounded-2xl bg-yes-soft p-4 ring-1 ring-inset ring-yes/25">
          <div className="text-xs font-semibold text-yes">{t("how.calc.ifYes")}</div>
          <div className="text-2xl font-extrabold tabular text-yes">${fmtUsd(r.win)}</div>
          <div className="text-xs font-semibold text-yes">+${fmtUsd(r.profit)}</div>
        </div>
        <div className="rounded-2xl bg-no-soft p-4 ring-1 ring-inset ring-no/25">
          <div className="text-xs font-semibold text-no">{t("how.calc.ifNo")}</div>
          <div className="text-2xl font-extrabold tabular text-no">$0.00</div>
          <div className="text-xs font-semibold text-no">−${fmtUsd(amount)}</div>
        </div>
        <p className="col-span-2 text-xs text-fg-3">{t("how.calc.note")}</p>
      </div>
    </Card>
  );
}

export function HowPage() {
  const { t } = useTranslation();
  useSeo({
    title: "How Hypeline works – YouTube creator prediction markets explained",
    description:
      "Learn how to trade YES/NO on YouTube video views and subscriber milestones, how prices work, how the Hypeline oracle reads YouTube data and catches fake views, and how markets resolve.",
    path: "/how-it-works",
  });

  const steps = [
    { icon: <Search className="size-5" />, k: "1" },
    { icon: <MousePointerClick className="size-5" />, k: "2" },
    { icon: <Eye className="size-5" />, k: "3" },
    { icon: <HandCoins className="size-5" />, k: "4" },
  ];
  const lifecycle = [
    { icon: <LineChart className="size-4" />, k: "open" },
    { icon: <Timer className="size-4" />, k: "close" },
    { icon: <Eye className="size-4" />, k: "measure" },
    { icon: <ShieldAlert className="size-4" />, k: "audit" },
    { icon: <Gavel className="size-4" />, k: "dispute" },
    { icon: <Trophy className="size-4" />, k: "resolved" },
  ];
  const oracle = [
    { icon: <Database className="size-5" />, k: "source" },
    { icon: <Timer className="size-5" />, k: "snapshots" },
    { icon: <Hash className="size-5" />, k: "chain" },
    { icon: <Fingerprint className="size-5" />, k: "engine" },
    { icon: <ShieldAlert className="size-5" />, k: "rule", tone: "no" as const },
    { icon: <Gavel className="size-5" />, k: "disputes" },
  ];
  const glossary = ["chance", "share", "musdc", "devnet", "oracle", "bond", "integrity", "resolve"];

  return (
    <div className="mx-auto max-w-5xl space-y-16">
      {/* hero */}
      <section className="glass rise relative overflow-hidden rounded-[32px] p-6 text-center sm:p-10">
        <div className="pointer-events-none absolute -top-24 left-1/2 size-80 -translate-x-1/2 rounded-full bg-accent/20 blur-3xl" />
        <div className="relative">
          <div className="mb-3 inline-flex items-center gap-2 rounded-full bg-accent-soft px-3 py-1 text-xs font-bold text-accent">
            <Zap className="size-3.5" />
            {t("how.badge")}
          </div>
          <h1 className="mx-auto mb-3 max-w-3xl text-3xl font-extrabold tracking-tight sm:text-5xl">{t("how.title")}</h1>
          <p className="mx-auto max-w-2xl text-fg-2 sm:text-lg">{t("how.sub")}</p>
          <div className="mx-auto mt-6 grid max-w-3xl gap-3 text-left sm:grid-cols-3">
            {(["q1", "q2", "q3"] as const).map((k) => (
              <div key={k} className="rounded-2xl bg-surface-2 p-4 text-sm">
                <div className="mb-1 font-bold">{t(`how.tldr.${k}t`)}</div>
                <div className="text-fg-2">{t(`how.tldr.${k}`)}</div>
              </div>
            ))}
          </div>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            <Link to="/">
              <Button size="lg">{t("home.ctaTrade")}</Button>
            </Link>
            <a href="#oracle">
              <Button size="lg" variant="secondary">
                {t("how.oracleCta")}
              </Button>
            </a>
          </div>
        </div>
      </section>

      {/* 4 steps */}
      <Section kicker={t("how.stepsKicker")} title={t("how.stepsTitle")}>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {steps.map((s) => (
            <Card key={s.k} className="spot rise relative p-5">
              <span className="absolute right-4 top-3 text-5xl font-extrabold text-fg/5">{s.k}</span>
              <IconTile>{s.icon}</IconTile>
              <h3 className="mb-1 mt-4 font-bold">{t(`how.step.${s.k}t`)}</h3>
              <p className="text-sm text-fg-2">{t(`how.step.${s.k}`)}</p>
            </Card>
          ))}
        </div>
      </Section>

      {/* example */}
      <Section kicker={t("how.exampleKicker")} title={t("how.exampleTitle")} sub={t("how.exampleSub")}>
        <PayoutCalculator />
      </Section>

      {/* lifecycle */}
      <Section kicker={t("how.lifeKicker")} title={t("how.lifeTitle")} sub={t("how.lifeSub")}>
        <Card className="p-5 sm:p-6">
          <ol className="relative grid gap-5 sm:grid-cols-3 lg:grid-cols-6">
            {lifecycle.map((s, i) => (
              <li key={s.k} className="relative">
                <div className="mb-2 flex items-center gap-2">
                  <span className="grid size-8 place-items-center rounded-full bg-accent text-white shadow-[0_6px_16px_-6px_var(--accent)]">{s.icon}</span>
                  <span className="text-xs font-bold text-fg-3">{String(i + 1).padStart(2, "0")}</span>
                </div>
                <div className="text-sm font-bold">{t(`how.life.${s.k}t`)}</div>
                <p className="text-xs text-fg-2">{t(`how.life.${s.k}`)}</p>
              </li>
            ))}
          </ol>
        </Card>
      </Section>

      {/* oracle */}
      <Section id="oracle" kicker={t("how.oracleKicker")} title={t("how.oracleTitle")} sub={t("how.oracleSub")}>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {oracle.map((o) => (
            <Card key={o.k} className="spot p-5">
              <IconTile tone={o.tone ?? "accent"}>{o.icon}</IconTile>
              <h3 className="mb-1 mt-4 font-bold">{t(`how.oracle.${o.k}t`)}</h3>
              <p className="text-sm text-fg-2">{t(`how.oracle.${o.k}`, { flagged: INTEGRITY_LEVELS.flagged, bond: RULES.disputeBond, reward: RULES.disputeReward })}</p>
            </Card>
          ))}
        </div>
        <Card className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
          <IconTile tone="yes">
            <BadgeCheck className="size-5" />
          </IconTile>
          <p className="flex-1 text-sm text-fg-2">{t("how.oracleVerify")}</p>
          <Link to="/">
            <Button variant="secondary">
              <Link2 className="size-4" />
              {t("how.openMarket")}
            </Button>
          </Link>
        </Card>
      </Section>

      {/* create */}
      <Section kicker={t("how.createKicker")} title={t("how.createTitle")} sub={t("how.createSub", { bond: RULES.creatorBond, seed: RULES.seedLiquidity })}>
        <div className="grid gap-4 sm:grid-cols-3">
          {(["1", "2", "3"] as const).map((k) => (
            <Card key={k} className="p-5">
              <div className="mb-2 text-xs font-bold text-accent">{t("how.createStep", { n: k })}</div>
              <h3 className="mb-1 font-bold">{t(`how.create.${k}t`)}</h3>
              <p className="text-sm text-fg-2">{t(`how.create.${k}`, { bond: RULES.creatorBond })}</p>
            </Card>
          ))}
        </div>
        {CREATE_ENABLED && (
          <Link to="/create">
            <Button size="lg">
              <Plus className="size-4" />
              {t("nav.create")}
            </Button>
          </Link>
        )}
      </Section>

      {/* glossary */}
      <Section kicker={t("how.glossaryKicker")} title={t("how.glossaryTitle")}>
        <div className="grid gap-3 sm:grid-cols-2">
          {glossary.map((g) => (
            <div key={g} className="glass rounded-2xl p-4">
              <div className="mb-0.5 font-bold">{t(`how.gloss.${g}t`)}</div>
              <div className="text-sm text-fg-2">{t(`how.gloss.${g}`)}</div>
            </div>
          ))}
        </div>
      </Section>

      {/* faq */}
      <Section kicker="FAQ" title={t("how.faq")}>
        <div className="space-y-2">
          {[1, 2, 3, 4, 5, 6, 7].map((i) => (
            <details key={i} className="group glass rounded-2xl p-4 open:shadow-pop">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 font-semibold marker:hidden">
                {t(`how.q${i}`)}
                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-surface-2 text-fg-3 transition group-open:rotate-45">+</span>
              </summary>
              <p className="mt-2 text-sm text-fg-2">{t(`how.a${i}`)}</p>
            </details>
          ))}
        </div>
      </Section>

      <Card className="flex flex-col items-center gap-3 p-8 text-center">
        <Coins className="size-8 text-accent" />
        <h2 className="text-2xl font-extrabold">{t("how.ctaTitle")}</h2>
        <p className="max-w-lg text-fg-2">{t("how.ctaSub")}</p>
        <div className="flex gap-2">
          <Link to="/">
            <Button size="lg">{t("home.ctaTrade")}</Button>
          </Link>
          <Button size="lg" variant="secondary" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}>
            <Wallet className="size-4" />
            {t("how.backTop")}
          </Button>
        </div>
      </Card>
    </div>
  );
}
