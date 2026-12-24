import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/figtree";
import "@fontsource-variable/geist-mono";
import "@workforce/rich/styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { listenToComputers } from "./computers";
import { followKeyboard } from "./keyboard";
import { followDesks } from "./live";
import { Failed } from "./Failed";
import { cameForward } from "./native";
import { restoreTheme } from "./theme";
import "./styles.css";

const loud = (what: string) => (e: unknown) => console.error(`${what} failed:`, e);

restoreTheme();
followDesks();
followKeyboard();
listenToComputers().catch(loud("following the computers"));
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") cameForward().catch(loud("coming back"));
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Failed>
      <App />
    </Failed>
  </StrictMode>,
);
