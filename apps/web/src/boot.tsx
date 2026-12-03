import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./i18n";
import { App } from "./App";
import { ErrorBoundary, isRecoverable, reloadOnce, reportError } from "./components/ErrorBoundary";

// A deploy replaced the JS chunks this tab was built against: reload once to get the new build.
window.addEventListener("vite:preloadError", (e) => {
  e.preventDefault();
  reloadOnce("vite:preloadError");
});
// Errors outside React rendering (event handlers, timers, promises) go to the server log too.
window.addEventListener("error", (e) => {
  if (isRecoverable(e.error ?? e.message) && reloadOnce(String(e.message))) return;
  reportError(e.error ?? e.message, "window");
});
window.addEventListener("unhandledrejection", (e) => {
  if (isRecoverable(e.reason) && reloadOnce(String((e.reason as Error)?.message ?? e.reason))) return;
  reportError(e.reason, "promise");
});

/** Last line of defence: only reached if the app shell itself (header, providers) crashes. */
function RootFallback({ error }: { error: Error }) {
  return (
    <div style={{ maxWidth: 520, margin: "18vh auto", padding: 24, fontFamily: "Inter, system-ui, sans-serif", textAlign: "center" }}>
      <img src="/favicon.svg" alt="" width={48} height={48} style={{ margin: "0 auto 16px" }} />
      <h1 style={{ fontSize: 22, fontWeight: 800, marginBottom: 8 }}>Something went wrong</h1>
      <p style={{ fontSize: 14, opacity: 0.7, marginBottom: 20 }}>The page hit an unexpected error. Reloading usually fixes it.</p>
      {import.meta.env.DEV && <pre style={{ whiteSpace: "pre-wrap", fontSize: 12, opacity: 0.6, textAlign: "left" }}>{error.message}</pre>}
      <button
        style={{ marginTop: 8, padding: "10px 18px", borderRadius: 999, border: "1px solid #cbd5e1", fontWeight: 700, background: "#fff", cursor: "pointer" }}
        onClick={() => window.location.reload()}
      >
        Reload
      </button>
    </div>
  );
}

createRoot(document.getElementById("root")!, {
  onUncaughtError: (e) => console.error("[uncaught]", e),
}).render(
  <StrictMode>
    <ErrorBoundary where="root" fallback={({ error }) => <RootFallback error={error} />}>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
