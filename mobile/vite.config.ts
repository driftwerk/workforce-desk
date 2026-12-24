import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  root: here("."),
  plugins: [react()],
  clearScreen: false,
  cacheDir: here("../.vite/mobile"),
  resolve: { dedupe: ["react", "react-dom"] },
  server: {
    port: 5193,
    strictPort: true,
    host: process.env.TAURI_DEV_HOST || false,
    fs: { allow: [here(".."), here("../../workforce-public-desk/packages/rich")] },
  },
  build: { target: "safari16", outDir: "dist", emptyOutDir: true },
});
