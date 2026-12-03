import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { Check, Copy, Loader2, X } from "lucide-react";
import { useTranslation } from "react-i18next";

export const cx = clsx;

type Variant = "primary" | "secondary" | "ghost" | "yes" | "no" | "danger" | "outline";
const variants: Record<Variant, string> = {
  primary: "lg lg-primary",
  secondary: "lg lg-clear",
  ghost: "text-fg-2 hover:text-fg hover:bg-surface-2",
  outline: "lg lg-clear",
  yes: "lg lg-yes is-on",
  no: "lg lg-no is-on",
  danger: "lg lg-no",
};

export function Button({
  variant = "primary",
  size = "md",
  loading,
  className,
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md" | "lg"; loading?: boolean }) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={cx(
        "inline-flex items-center justify-center gap-2 rounded-full font-semibold select-none",
        "disabled:opacity-50 disabled:cursor-not-allowed",
        size === "sm" && "h-8 px-3 text-sm",
        size === "md" && "h-10 px-4 text-sm",
        size === "lg" && "h-12 px-5 text-base",
        variants[variant],
        className,
      )}
    >
      {loading && <Loader2 className="size-4 animate-spin" />}
      {children}
    </button>
  );
}

export function Badge({ tone = "neutral", children, className }: { tone?: "neutral" | "yes" | "no" | "warn" | "accent"; children: ReactNode; className?: string }) {
  const tones = {
    neutral: "bg-surface-2 text-fg-2",
    yes: "bg-yes-soft text-yes",
    no: "bg-no-soft text-no",
    warn: "bg-warn-soft text-warn",
    accent: "bg-accent-soft text-accent",
  };
  return <span className={cx("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold leading-4", tones[tone], className)}>{children}</span>;
}

export const Skeleton = ({ className }: { className?: string }) => <div className={cx("skeleton", className)} />;

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("glass rounded-3xl", className)}>{children}</div>;
}

export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title?: ReactNode; children: ReactNode; wide?: boolean }) {
  const { t } = useTranslation();
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", k);
      document.body.style.overflow = "";
    };
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={onClose} />
      <div className={cx("glass-strong rise relative w-full rounded-t-[28px] sm:rounded-[28px] max-h-[90dvh] overflow-y-auto", wide ? "sm:max-w-2xl" : "sm:max-w-md")}>
        <div className="sticky top-0 z-10 flex items-center justify-between gap-4 px-5 pt-5 pb-3">
          <div className="text-lg font-bold">{title}</div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-fg-3 hover:bg-surface-2 hover:text-fg" aria-label={t("common.close")}>
            <X className="size-5" />
          </button>
        </div>
        <div className="px-5 pb-5">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

export function Tabs<T extends string>({ value, onChange, items, className, size = "md" }: { value: T; onChange: (v: T) => void; items: { value: T; label: ReactNode }[]; className?: string; size?: "sm" | "md" }) {
  return (
    <div role="tablist" className={cx("flex gap-1 overflow-x-auto no-scrollbar", className)}>
      {items.map((i) => (
        <button
          key={i.value}
          role="tab"
          aria-selected={value === i.value}
          onClick={() => onChange(i.value)}
          className={cx(
            "shrink-0 rounded-full font-semibold transition",
            size === "sm" ? "px-2.5 py-1 text-xs" : "px-3 py-1.5 text-sm",
            value === i.value ? "lg lg-dark" : "text-fg-2 hover:bg-surface-2 hover:text-fg",
          )}
        >
          {i.label}
        </button>
      ))}
    </div>
  );
}

export function UnderlineTabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: { value: T; label: ReactNode }[] }) {
  return (
    <div role="tablist" className="flex gap-5 border-b border-line overflow-x-auto no-scrollbar">
      {items.map((i) => (
        <button
          key={i.value}
          role="tab"
          aria-selected={value === i.value}
          onClick={() => onChange(i.value)}
          className={cx(
            "-mb-px shrink-0 border-b-2 pb-2.5 pt-1 text-sm font-semibold transition",
            value === i.value ? "border-fg text-fg" : "border-transparent text-fg-3 hover:text-fg",
          )}
        >
          {i.label}
        </button>
      ))}
    </div>
  );
}

export function Avatar({ src, name, size = 24 }: { src?: string | null; name: string; size?: number }) {
  const [err, setErr] = useState(false);
  const initials = name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  if (src && !err)
    return <img src={src} alt="" width={size} height={size} onError={() => setErr(true)} className="shrink-0 rounded-full object-cover bg-surface-2" style={{ width: size, height: size }} />;
  return (
    <span className="grid shrink-0 place-items-center rounded-full bg-accent-soft text-accent font-bold" style={{ width: size, height: size, fontSize: size * 0.4 }}>
      {initials}
    </span>
  );
}

/** Deterministic gradient avatar for a wallet address. */
export function WalletAvatar({ address, size = 24 }: { address: string; size?: number }) {
  let h = 0;
  for (const c of address) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const a = h % 360;
  const b = (a + 80 + (h % 90)) % 360;
  return <span className="inline-block shrink-0 rounded-full align-middle" style={{ width: size, height: size, background: `linear-gradient(135deg, hsl(${a} 80% 60%), hsl(${b} 75% 45%))` }} />;
}

export function CopyButton({ text, className, label }: { text: string; className?: string; label?: string }) {
  const [done, setDone] = useState(false);
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className={cx("inline-flex items-center gap-1 text-fg-3 hover:text-fg", className)}
      onClick={() => {
        void navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
      aria-label={label ?? t("common.copy")}
      title={label ?? t("common.copy")}
    >
      {done ? <Check className="size-3.5 text-yes" /> : <Copy className="size-3.5" />}
      {label && <span className="text-xs">{done ? t("common.copied") : label}</span>}
    </button>
  );
}

export function EmptyState({ icon, title, action }: { icon?: ReactNode; title: ReactNode; action?: ReactNode }) {
  return (
    <div className="glass flex flex-col items-center justify-center gap-3 rounded-3xl py-14 text-center">
      {icon && <div className="text-fg-3">{icon}</div>}
      <div className="text-sm text-fg-2">{title}</div>
      {action}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cx("size-5 animate-spin text-fg-3", className)} />;
}

/** Re-render every `ms` (for countdowns). */
export function useNow(ms = 1000) {
  const [n, setN] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setN(Math.floor(Date.now() / 1000)), ms);
    return () => clearInterval(id);
  }, [ms]);
  return n;
}

export function Stat({ label, value, sub }: { label: ReactNode; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-xs font-medium text-fg-3">{label}</div>
      <div className="truncate text-sm font-semibold tabular">{value}</div>
      {sub && <div className="text-xs text-fg-3">{sub}</div>}
    </div>
  );
}

/** Fixed animated aurora behind the glass. */
export function Aurora() {
  return (
    <div className="aurora" aria-hidden>
      <span />
      <span />
      <span />
      <span />
    </div>
  );
}

/** One global listener feeds --mx/--my to the hovered `.spot` element (cursor light). */
export function useSpotlight() {
  useEffect(() => {
    let last: HTMLElement | null = null;
    const move = (e: PointerEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.(".spot") as HTMLElement | null;
      if (last && last !== el) last = null;
      if (!el) return;
      const r = el.getBoundingClientRect();
      el.style.setProperty("--mx", `${e.clientX - r.left}px`);
      el.style.setProperty("--my", `${e.clientY - r.top}px`);
      last = el;
    };
    window.addEventListener("pointermove", move, { passive: true });
    return () => window.removeEventListener("pointermove", move);
  }, []);
}

/** Number that eases from its previous value to the new one. */
export function CountUp({ value, format, duration = 900 }: { value: number; format: (n: number) => string; duration?: number }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = performance.now();
    const a = from.current;
    const b = value;
    if (a === b) return;
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / duration);
      const e = 1 - Math.pow(1 - p, 3);
      setShown(a + (b - a) * e);
      if (p < 1) raf = requestAnimationFrame(tick);
      else from.current = b;
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      from.current = b;
    };
  }, [value, duration]);
  return <span className="tabular">{format(shown)}</span>;
}

/**
 * Hypeline "tracked" seal: the stats of this channel are read from the YouTube
 * Data API and hash-chained by the oracle. (Not YouTube's own verification.)
 */
export function VerifiedSeal({ size = 14, title }: { size?: number; title?: string }) {
  return (
    <span className="inline-flex shrink-0" title={title} aria-label={title}>
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
        <defs>
          <linearGradient id="seal-g" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#5fb0ff" />
            <stop offset="1" stopColor="#2f6bff" />
          </linearGradient>
        </defs>
        <path
          fill="url(#seal-g)"
          d="M12 1.6l2.3 1.7 2.8-.3 1.2 2.6 2.6 1.2-.3 2.8 1.7 2.3-1.7 2.3.3 2.8-2.6 1.2-1.2 2.6-2.8-.3L12 22.4l-2.3-1.7-2.8.3-1.2-2.6-2.6-1.2.3-2.8L1.6 12l1.7-2.3-.3-2.8 2.6-1.2L6.9 3l2.8.3z"
        />
        <path d="M7.6 12.3l2.9 2.9 5.9-6.1" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

/** Thumbnail with YouTube fallbacks (maxres → sd → hq) so a real video always shows its own image. */
export function Thumb({ src, className }: { src: string; className?: string }) {
  const [cur, setCur] = useState(src);
  useEffect(() => setCur(src), [src]);
  return (
    <img
      src={cur}
      alt=""
      loading="lazy"
      className={className}
      onError={() => {
        if (cur.includes("maxresdefault")) setCur(cur.replace("maxresdefault", "sddefault"));
        else if (cur.includes("sddefault")) setCur(cur.replace("sddefault", "hqdefault"));
      }}
    />
  );
}

/** Glass dropdown replacing the native <select>: keyboard + click-outside aware. */
export function Dropdown<T extends string>({
  value,
  onChange,
  options,
  label,
  icon,
  align = "right",
  className,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode; icon?: ReactNode }[];
  label?: ReactNode;
  icon?: ReactNode;
  align?: "left" | "right";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const cur = options.find((o) => o.value === value) ?? options[0];
  useEffect(() => {
    if (!open) return;
    setHi(Math.max(0, options.findIndex((o) => o.value === value)));
    const out = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", out);
    return () => document.removeEventListener("mousedown", out);
  }, [open, options, value]);
  return (
    <div ref={ref} className={cx("relative", className)}>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            setOpen(true);
          } else if (open && e.key === "ArrowDown") {
            e.preventDefault();
            setHi((h) => Math.min(options.length - 1, h + 1));
          } else if (open && e.key === "ArrowUp") {
            e.preventDefault();
            setHi((h) => Math.max(0, h - 1));
          } else if (open && e.key === "Enter") {
            e.preventDefault();
            onChange(options[hi].value);
            setOpen(false);
          } else if (e.key === "Escape") setOpen(false);
        }}
        className="lg lg-clear flex h-9 items-center gap-2 rounded-full pl-3.5 pr-2.5 text-sm font-semibold"
      >
        {icon && <span className="text-fg-3">{icon}</span>}
        {label && <span className="text-fg-3">{label}</span>}
        <span>{cur.label}</span>
        <svg width="14" height="14" viewBox="0 0 24 24" className={cx("text-fg-3 transition-transform duration-200", open && "rotate-180")} aria-hidden>
          <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <ul
          role="listbox"
          className={cx("glass-strong rise absolute top-11 z-50 min-w-44 rounded-2xl p-1.5", align === "right" ? "right-0" : "left-0")}
        >
          {options.map((o, i) => (
            <li key={o.value}>
              <button
                type="button"
                role="option"
                aria-selected={o.value === value}
                onMouseEnter={() => setHi(i)}
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
                className={cx(
                  "flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium transition",
                  i === hi ? "bg-surface-2 text-fg" : "text-fg-2",
                )}
              >
                {o.icon && <span className="text-fg-3">{o.icon}</span>}
                <span className="flex-1">{o.label}</span>
                {o.value === value && (
                  <svg width="15" height="15" viewBox="0 0 24 24" className="text-accent" aria-hidden>
                    <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Icon-only chip for busy surfaces (thumbnails). Click / tap reveals its label
 * without navigating the surrounding link; it hides again after a moment.
 */
export function IconChip({ icon, label, tone = "dark", align = "left" }: { icon: ReactNode; label: ReactNode; tone?: "dark" | "warn" | "no" | "yes"; align?: "left" | "right" }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const id = setTimeout(() => setOpen(false), 2600);
    return () => clearTimeout(id);
  }, [open]);
  const tones = {
    dark: "bg-black/45 text-white",
    warn: "bg-warn/90 text-white",
    no: "bg-no/90 text-white",
    yes: "bg-yes/90 text-white",
  };
  return (
    <span className="relative inline-flex">
      <button
        type="button"
        aria-label={typeof label === "string" ? label : undefined}
        title={typeof label === "string" ? label : undefined}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        className={cx("grid size-7 place-items-center rounded-full ring-1 ring-white/25 backdrop-blur-md transition hover:scale-110", tones[tone])}
      >
        {icon}
      </button>
      {open && (
        <span
          className={cx(
            "rise pointer-events-none absolute top-1/2 z-20 -translate-y-1/2 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-white/25 backdrop-blur-md",
            tones[tone],
            align === "left" ? "left-full ml-1.5" : "right-full mr-1.5",
          )}
        >
          {label}
        </span>
      )}
    </span>
  );
}
