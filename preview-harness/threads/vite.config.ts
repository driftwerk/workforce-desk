import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
  root: fileURLToPath(new URL("../..", import.meta.url)),
  plugins: [react()],
  cacheDir: ".vite/threads-harness",
  resolve: { dedupe: ["react", "react-dom"] },
  server: { port: 5207, strictPort: true, host: "127.0.0.1", fs: { allow: [fileURLToPath(new URL("../../..", import.meta.url))] }, watch: { ignored: ["**/target/**", "**/node_modules/**", "**/preview-harness/**/shots/**"] } },
  optimizeDeps: { entries: ["preview-harness/threads/index.html"] },
});
