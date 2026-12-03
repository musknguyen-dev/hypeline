import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: { "process.env": {} },
  resolve: { dedupe: ["@solana/web3.js", "@anchor-lang/core", "react", "react-dom"] },
  optimizeDeps: { include: ["buffer", "@pm-amm/sdk", "@anchor-lang/core", "@solana/web3.js", "@solana/spl-token", "bs58", "tweetnacl"] },
  server: {
    port: 5195,
    strictPort: true,
    proxy: {
      "/api": { target: "http://localhost:8795", changeOrigin: false },
      "/sitemap.xml": { target: "http://localhost:8795" },
      "/robots.txt": { target: "http://localhost:8795" },
      "/og": { target: "http://localhost:8795" },
    },
  },
  build: { target: "es2022", chunkSizeWarningLimit: 2500 },
});
