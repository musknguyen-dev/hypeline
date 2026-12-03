import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

/**
 * Guard rails for production: React hooks must run in the same order on every
 * render (no hooks after an early return, in conditions, loops or callbacks).
 * Breaking this crashes the page with "Should have a queue / Rendered more hooks".
 */
export default tseslint.config(
  { ignores: ["dist", "src/vendor/**"] },
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: { parser: tseslint.parser },
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
);
