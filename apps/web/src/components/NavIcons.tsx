/** Filled icon set for the mobile tab bar (24×24, currentColor). */
type P = { className?: string };
const Svg = ({ className, children }: P & { children: React.ReactNode }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={className}>
    {children}
  </svg>
);

export const HomeFill = (p: P) => (
  <Svg {...p}>
    <path d="M11.3 2.6a1 1 0 0 1 1.4 0l8.6 7.9c.5.5.2 1.3-.5 1.3H19v7.7a2.5 2.5 0 0 1-2.5 2.5H15a1 1 0 0 1-1-1v-4.5a2 2 0 0 0-4 0V21a1 1 0 0 1-1 1H7.5A2.5 2.5 0 0 1 5 19.5v-7.7H3.2c-.7 0-1-.8-.5-1.3z" />
  </Svg>
);

export const TrophyFill = (p: P) => (
  <Svg {...p}>
    <path d="M7 2.5h10a1 1 0 0 1 1 1V5h2a1 1 0 0 1 1 1v1.5a4.5 4.5 0 0 1-3.9 4.46A5.5 5.5 0 0 1 13 15.4V18h2.5a1.5 1.5 0 0 1 1.5 1.5V21a.5.5 0 0 1-.5.5h-9A.5.5 0 0 1 7 21v-1.5A1.5 1.5 0 0 1 8.5 18H11v-2.6a5.5 5.5 0 0 1-4.1-3.44A4.5 4.5 0 0 1 3 7.5V6a1 1 0 0 1 1-1h2V3.5a1 1 0 0 1 1-1M6 7H5v.5a2.5 2.5 0 0 0 1.14 2.1A5.6 5.6 0 0 1 6 8.5zm12 0v1.5q0 .56-.14 1.1A2.5 2.5 0 0 0 19 7.5V7z" />
  </Svg>
);

export const ChartFill = (p: P) => (
  <Svg {...p}>
    <rect x="3" y="12" width="4.6" height="9.5" rx="1.6" />
    <rect x="9.7" y="7" width="4.6" height="14.5" rx="1.6" />
    <rect x="16.4" y="2.5" width="4.6" height="19" rx="1.6" />
  </Svg>
);

export const UserFill = (p: P) => (
  <Svg {...p}>
    <circle cx="12" cy="7.5" r="4.5" />
    <path d="M3.3 20.3C4.2 16.3 7.7 13.8 12 13.8s7.8 2.5 8.7 6.5c.12.6-.33 1.2-.95 1.2H4.25c-.62 0-1.07-.6-.95-1.2" />
  </Svg>
);
