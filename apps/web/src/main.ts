// Buffer must exist before any Solana/Anchor module evaluates: polyfill first,
// then load the app dynamically (static imports would be hoisted above it).
import "./polyfills";
import "@fontsource-variable/inter";
import "./index.css";

void import("./boot");
