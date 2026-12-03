import { Component, type ErrorInfo, type ReactNode } from "react";

/**
 * Errors that a fresh page load fixes:
 * - stale chunks after a deploy (the open tab asks for JS files that no longer exist)
 * - dev hot-reload changing a component's hook count under a mounted page
 */
const RECOVERABLE = [
  /Failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /Importing a module script failed/i,
  /ChunkLoadError|Loading chunk [\w-]+ failed/i,
  /Should have a queue/i,
  /Rendered (more|fewer) hooks than/i,
];
export const isRecoverable = (e: unknown) => RECOVERABLE.some((r) => r.test(String((e as Error)?.message ?? e)));

/** Reload once; if the same error comes back within a minute, stop and show the fallback. */
export function reloadOnce(reason: string): boolean {
  const KEY = "hl:auto-reload";
  try {
    const last = Number(sessionStorage.getItem(KEY) ?? 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    /* storage blocked: still allow one reload */
  }
  console.warn("[recover] reloading:", reason);
  window.location.reload();
  return true;
}

let reported = 0;
/** Fire-and-forget crash report to the server log (capped per page load). */
export function reportError(error: unknown, where: string, extra?: string) {
  if (reported++ >= 5) return;
  const e = error as Error;
  const body = JSON.stringify({
    where,
    message: String(e?.message ?? error).slice(0, 500),
    stack: String(e?.stack ?? "").slice(0, 2000),
    component: extra?.slice(0, 1000),
    url: window.location.pathname,
    ua: navigator.userAgent.slice(0, 200),
  });
  try {
    navigator.sendBeacon?.("/api/client-error", new Blob([body], { type: "application/json" })) ||
      void fetch("/api/client-error", { method: "POST", body, headers: { "content-type": "application/json" }, keepalive: true });
  } catch {
    /* never let reporting throw */
  }
}

interface Props {
  children: ReactNode;
  /** Change this (e.g. the route path) to clear the error and retry. */
  resetKey?: string;
  fallback: (p: { error: Error; retry: () => void }) => ReactNode;
  where: string;
}

export class ErrorBoundary extends Component<Props, { error: Error | null; key?: string }> {
  state: { error: Error | null; key?: string } = { error: null, key: this.props.resetKey };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  static getDerivedStateFromProps(p: Props, s: { error: Error | null; key?: string }) {
    // navigating elsewhere clears a page-level crash
    if (p.resetKey !== s.key) return { error: null, key: p.resetKey };
    return null;
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (isRecoverable(error) && reloadOnce(error.message)) return;
    console.error(`[${this.props.where}]`, error, info.componentStack);
    reportError(error, this.props.where, info.componentStack ?? undefined);
  }

  retry = () => this.setState({ error: null });

  render() {
    if (!this.state.error) return this.props.children;
    return this.props.fallback({ error: this.state.error, retry: this.retry });
  }
}
