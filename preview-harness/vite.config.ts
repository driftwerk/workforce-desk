import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
  root: fileURLToPath(new URL("..", import.meta.url)),
  plugins: [react()],
  cacheDir: ".vite-harness",
  resolve: { dedupe: ["react", "react-dom"] },
  server: { port: 5199, strictPort: true, host: "127.0.0.1", watch: { ignored: ["**/target/**", "**/node_modules/**", "**/preview-harness/shots/**", "**/preview-harness/rich/node_modules/**"] } },
  optimizeDeps: { entries: ["preview-harness/index.html"] },
});
