import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { packageLicences } from "./scripts/licence-plugin.mjs";

const here = (path: string): string => decodeURIComponent(new URL(path, import.meta.url).pathname);

const NOTHING = "\0nothing";

/** Leaves out of the app what only Desk's browser preview loads. */
const withoutPreview: Plugin = {
  name: "without-preview",
  apply: "build",
  enforce: "pre",
  resolveId: (id) => (id.endsWith("/devBridge") ? NOTHING : null),
  load: (id) => (id === NOTHING ? "export {};" : null),
};

export default defineConfig(({ mode }) => ({
  root: here("."),
  plugins: [react(), withoutPreview, packageLicences()],
  clearScreen: false,
  cacheDir: here("../.vite/mobile"),
  resolve: { dedupe: ["react", "react-dom"] },
  server: {
    port: 5193,
    strictPort: true,
    host: loadEnv(mode, here("."), "TAURI_").TAURI_DEV_HOST || false,
    fs: { allow: [here(".."), here("../../workforce-public-desk/packages/rich")] },
  },
  build: { target: "safari16", outDir: "dist", emptyOutDir: true },
}));
