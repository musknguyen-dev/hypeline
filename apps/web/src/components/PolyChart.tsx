/**
 * Polymarket-style line chart in plain SVG:
 * multi-series, step or smooth lines, gradient area, draw-in animation,
 * pulsing live dot, and a hover crosshair with a value pill per series.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { fmtDate } from "../lib/format";

export interface Series {
  key: string;
  label: string;
  color: string;
  points: { ts: number; v: number }[];
  area?: boolean;
}

interface Props {
  series: Series[];
  height?: number;
  yDomain?: [number, number];
  yTicks?: number[];
  yFormat: (v: number) => string;
  xDomain?: [number, number];
  step?: boolean;
  refY?: { v: number; label: string; color: string }[];
  refX?: { ts: number; label: string; color: string }[];
  animateKey?: string;
}

const PAD = { top: 14, right: 52, bottom: 26, left: 4 };

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return { ref, w };
}

function niceTicks(min: number, max: number, count = 4) {
  const span = max - min || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(v);
  return out;
}

/** Value of a series at time ts (last point at or before ts). */
function valueAt(points: { ts: number; v: number }[], ts: number) {
  let lo = 0;
  let hi = points.length - 1;
  if (hi < 0 || ts < points[0].ts) return null;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (points[mid].ts <= ts) lo = mid;
    else hi = mid - 1;
  }
  return points[lo];
}

export function PolyChart({ series, height = 300, yDomain, yTicks, yFormat, xDomain, step, refY = [], refX = [], animateKey }: Props) {
  const uid = useId().replace(/:/g, "");
  const { ref, w } = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const innerW = w - PAD.left - PAD.right;
  const innerH = height - PAD.top - PAD.bottom;

  const all = series.flatMap((s) => s.points);
  const x0 = xDomain?.[0] ?? Math.min(...all.map((p) => p.ts));
  const x1 = Math.max(xDomain?.[1] ?? Math.max(...all.map((p) => p.ts)), x0 + 60);
  let [y0, y1] = yDomain ?? [Math.min(...all.map((p) => p.v), ...refY.map((r) => r.v)), Math.max(...all.map((p) => p.v), ...refY.map((r) => r.v))];
  if (!yDomain) {
    const pad = (y1 - y0 || Math.abs(y1) || 1) * 0.08;
    y0 = Math.max(0, y0 - pad);
    y1 = y1 + pad;
  }
  const sx = (ts: number) => PAD.left + ((ts - x0) / (x1 - x0)) * innerW;
  const sy = (v: number) => PAD.top + (1 - (v - y0) / (y1 - y0 || 1)) * innerH;
  const ticks = yTicks ?? niceTicks(y0, y1, 4);

  const paths = useMemo(
    () =>
      series.map((s) => {
        const pts = s.points.filter((p) => p.ts >= x0 - 1);
        if (!pts.length) return { d: "", area: "", last: null as null | { x: number; y: number } };
        let d = `M${sx(pts[0].ts)},${sy(pts[0].v)}`;
        for (let i = 1; i < pts.length; i++) {
          const x = sx(pts[i].ts);
          const y = sy(pts[i].v);
          if (step) d += `H${x}V${y}`;
          else {
            const px = sx(pts[i - 1].ts);
            const py = sy(pts[i - 1].v);
            const cx = (px + x) / 2;
            d += `C${cx},${py} ${cx},${y} ${x},${y}`;
          }
        }
        const last = { x: sx(pts[pts.length - 1].ts), y: sy(pts[pts.length - 1].v) };
        const area = `${d}V${PAD.top + innerH}H${sx(pts[0].ts)}Z`;
        return { d, area, last };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [series, w, height, x0, x1, y0, y1, step],
  );

  // x ticks
  const span = x1 - x0;
  const xFmt = (ts: number) =>
    span <= 2 * 86_400
      ? new Date(ts * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      : new Date(ts * 1000).toLocaleDateString([], { month: "short", day: "numeric" });
  const nTicks = Math.max(2, Math.min(6, Math.floor(innerW / 110)));
  const xTicks: number[] = Array.from({ length: nTicks }, (_, i) => x0 + (span * i) / (nTicks - 1));

  // redraw animation when the data window changes
  const [drawId, setDrawId] = useState(0);
  useEffect(() => setDrawId((n) => n + 1), [animateKey]);

  const hoverTs = hover !== null ? x0 + ((hover - PAD.left) / innerW) * span : null;
  const hoverVals =
    hoverTs !== null
      ? series
          .map((s) => ({ s, p: valueAt(s.points, hoverTs) }))
          .filter((x): x is { s: Series; p: { ts: number; v: number } } => !!x.p)
      : [];
  // keep hover pills from overlapping
  const pills = [...hoverVals].sort((a, b) => sy(a.p.v) - sy(b.p.v));
  let lastY = -Infinity;
  const pillYs = pills.map((h) => {
    const y = Math.max(sy(h.p.v), lastY + 22);
    lastY = y;
    return y;
  });
  const flip = hover !== null && hover > PAD.left + innerW * 0.72;

  return (
    <div ref={ref} className="relative w-full select-none" style={{ height }}>
      <svg
        width={w}
        height={height}
        className="overflow-visible"
        onPointerMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const x = e.clientX - r.left;
          setHover(x >= PAD.left && x <= PAD.left + innerW ? x : null);
        }}
        onPointerLeave={() => setHover(null)}
      >
        <defs>
          {series.map((s) => (
            <linearGradient key={s.key} id={`${uid}-g-${s.key}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={s.color} stopOpacity={0.28} />
              <stop offset="100%" stopColor={s.color} stopOpacity={0} />
            </linearGradient>
          ))}
          <filter id={`${uid}-glow`} x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="3" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* grid */}
        {ticks.map((v) => (
          <g key={v}>
            <line x1={PAD.left} x2={PAD.left + innerW} y1={sy(v)} y2={sy(v)} stroke="var(--border)" strokeDasharray="3 5" />
            <text x={PAD.left + innerW + 8} y={sy(v)} dy="0.32em" fontSize="11" fill="var(--text-3)" className="tabular">
              {yFormat(v)}
            </text>
          </g>
        ))}
        {xTicks.map((ts, i) => (
          <text key={i} x={sx(ts)} y={height - 6} fontSize="11" fill="var(--text-3)" textAnchor={i === 0 ? "start" : i === xTicks.length - 1 ? "end" : "middle"}>
            {xFmt(ts)}
          </text>
        ))}

        {/* reference lines */}
        {refY.map((r) => (
          <g key={r.label}>
            <line x1={PAD.left} x2={PAD.left + innerW} y1={sy(r.v)} y2={sy(r.v)} stroke={r.color} strokeDasharray="6 5" strokeWidth={1.5} />
            <rect x={PAD.left + 6} y={sy(r.v) - 19} rx={6} height={16} width={r.label.length * 6.4 + 12} fill={r.color} opacity={0.14} />
            <text x={PAD.left + 12} y={sy(r.v) - 8} fontSize="10.5" fontWeight={700} fill={r.color}>
              {r.label}
            </text>
          </g>
        ))}
        {refX
          .filter((r) => r.ts >= x0 && r.ts <= x1)
          .map((r) => (
            <g key={r.label}>
              <line x1={sx(r.ts)} x2={sx(r.ts)} y1={PAD.top} y2={PAD.top + innerH} stroke={r.color} strokeDasharray="4 4" />
              <text x={sx(r.ts) - 6} y={PAD.top + 10} fontSize="10.5" fontWeight={700} fill={r.color} textAnchor="end">
                {r.label}
              </text>
            </g>
          ))}

        {/* series */}
        <g key={drawId}>
          {series.map((s, i) =>
            s.area && paths[i].area ? (
              <path key={`a-${s.key}`} d={paths[i].area} fill={`url(#${uid}-g-${s.key})`} style={{ animation: "rise 0.9s ease both" }} />
            ) : null,
          )}
          {series.map((s, i) => (
            <path
              key={s.key}
              d={paths[i].d}
              fill="none"
              stroke={s.color}
              strokeWidth={2.4}
              strokeLinejoin="round"
              strokeLinecap="round"
              pathLength={1}
              filter={`url(#${uid}-glow)`}
              style={{ strokeDasharray: 1, ["--len" as string]: 1, animation: "draw 1.3s cubic-bezier(.22,1,.36,1) both", animationDelay: `${i * 120}ms` }}
            />
          ))}
        </g>

        {/* live end dots */}
        {hover === null &&
          series.map((s, i) =>
            paths[i].last ? (
              <g key={`d-${s.key}`} transform={`translate(${paths[i].last!.x},${paths[i].last!.y})`}>
                <circle r={4} fill={s.color} style={{ transformBox: "fill-box", transformOrigin: "center", animation: "ping-ring 1.8s ease-out infinite" }} />
                <circle r={4} fill={s.color} stroke="var(--surface-solid)" strokeWidth={2} />
              </g>
            ) : null,
          )}

        {/* hover crosshair */}
        {hover !== null && hoverTs !== null && (
          <g pointerEvents="none">
            <line x1={hover} x2={hover} y1={PAD.top} y2={PAD.top + innerH} stroke="var(--text-3)" strokeDasharray="3 3" />
            {hoverVals.map((h) => (
              <circle key={h.s.key} cx={hover} cy={sy(h.p.v)} r={4.5} fill={h.s.color} stroke="var(--surface-solid)" strokeWidth={2} />
            ))}
          </g>
        )}
      </svg>

      {/* hover pills (HTML for crisp text) */}
      {hover !== null && hoverTs !== null && (
        <>
          <div
            className="pointer-events-none absolute -top-1 rounded-lg bg-surface-solid px-2 py-0.5 text-[11px] font-semibold text-fg-2 shadow-pop ring-1 ring-line"
            style={{ left: hover, transform: "translateX(-50%)" }}
          >
            {fmtDate(Math.round(hoverTs))}
          </div>
          {pills.map((h, i) => (
            <div
              key={h.s.key}
              className="pointer-events-none absolute whitespace-nowrap rounded-lg px-2 py-0.5 text-xs font-bold text-white shadow-lg"
              style={{
                left: flip ? hover - 10 : hover + 10,
                top: pillYs[i] - 11,
                transform: flip ? "translateX(-100%)" : undefined,
                background: h.s.color,
              }}
            >
              {h.s.label} {yFormat(h.p.v)}
            </div>
          ))}
        </>
      )}
    </div>
  );
}
