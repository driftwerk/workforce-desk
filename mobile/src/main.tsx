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
import { listenToModels } from "./speech";
import { listenToTalk } from "./talking";
import { restoreTheme } from "./theme";
import { listenToThrough } from "./through";
import { listenToWorkspaces } from "./workspaces";
import "./styles.css";

const loud = (what: string) => (e: unknown) => console.error(`${what} failed:`, e);

restoreTheme();
followDesks();
followKeyboard();
listenToComputers().catch(loud("following the computers"));
listenToWorkspaces().catch(loud("following the workspaces"));
listenToThrough().catch(loud("following a computer’s workspaces"));
listenToModels().catch(loud("following the speech models"));
listenToTalk().catch(loud("following the spoken conversation"));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Failed>
      <App />
    </Failed>
  </StrictMode>,
);
