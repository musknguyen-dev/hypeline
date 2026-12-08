import i18n from "../i18n";

const loc = () => {
  const l = i18n.resolvedLanguage ?? "en";
  return l === "zh" ? "zh-CN" : l === "pt" ? "pt-BR" : l;
};

export const fmtCompact = (n: number) =>
  new Intl.NumberFormat(loc(), { notation: "compact", maximumFractionDigits: n >= 1000 ? 1 : 0 }).format(n);

const unitOf = (n: number) => (Math.abs(n) >= 1e9 ? 1e9 : Math.abs(n) >= 1e6 ? 1e6 : Math.abs(n) >= 1e3 ? 1e3 : 1);

/** Fraction digits needed to write `n` exactly in compact notation (41,950,000 → 2: "41.95M"). */
const exactDigits = (n: number) => {
  const u = unitOf(n);
  let d = 0;
  while (d < 3 && Math.round((n / u) * 10 ** d) / 10 ** d !== n / u) d++;
  return d;
};

/** A target, shown exactly: 41,950,000 → "41.95M" (never rounded to "42M"). */
export const fmtTarget = (n: number) => new Intl.NumberFormat(loc(), { notation: "compact", maximumFractionDigits: exactDigits(n) }).format(n);

/**
 * A live count, rounded DOWN so it never looks like it reached a target it has
 * not (99,960 → "99.9K", not "100K"), with as many decimals as the target it is
 * compared to (41,893,000 vs 41.95M → "41.89M").
 */
export const fmtCount = (n: number, target?: number) => {
  const u = unitOf(n);
  if (u === 1) return fmtInt(n);
  const d = Math.max(1, target && unitOf(target) === u ? exactDigits(target) : 1);
  const v = (Math.floor((n / u) * 10 ** d) / 10 ** d) * u;
  return new Intl.NumberFormat(loc(), { notation: "compact", maximumFractionDigits: d }).format(v);
};

export const fmtInt = (n: number) => new Intl.NumberFormat(loc(), { maximumFractionDigits: 0 }).format(n);

export const fmtUsd = (n: number, digits = 2) =>
  new Intl.NumberFormat(loc(), { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);

/** Market volume style: $12.3K */
export const fmtMoney = (n: number) =>
  "$" + new Intl.NumberFormat(loc(), { notation: n >= 10_000 ? "compact" : "standard", maximumFractionDigits: n >= 10_000 ? 1 : 0 }).format(n);

export const fmtPct = (p: number) => {
  const v = p * 100;
  if (v > 0 && v < 1) return "<1%";
  if (v < 100 && v > 99) return ">99%";
  return `${Math.round(v)}%`;
};

export const fmtCents = (p: number) => `${(p * 100).toFixed(1)}¢`;

export const fmtDate = (ts: number, withTime = true) =>
  new Intl.DateTimeFormat(loc(), {
    month: "short",
    day: "numeric",
    year: new Date(ts * 1000).getFullYear() !== new Date().getFullYear() ? "numeric" : undefined,
    ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
  }).format(new Date(ts * 1000));

export function fmtRelative(ts: number, nowSecs = Math.floor(Date.now() / 1000)) {
  const diff = ts - nowSecs;
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat(loc(), { numeric: "auto", style: "short" });
  if (abs < 60) return rtf.format(Math.round(diff), "second");
  if (abs < 3600) return rtf.format(Math.round(diff / 60), "minute");
  if (abs < 86_400) return rtf.format(Math.round(diff / 3600), "hour");
  return rtf.format(Math.round(diff / 86_400), "day");
}

/** "2d 4h", "3h 12m", "45m", "30s" */
export function fmtDuration(secs: number) {
  const s = Math.max(0, Math.floor(secs));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

export const shortAddr = (a: string) => (a.length > 12 ? `${a.slice(0, 5)}…${a.slice(-5)}` : a);

export const nowSecs = () => Math.floor(Date.now() / 1000);
