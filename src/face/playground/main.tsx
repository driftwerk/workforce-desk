import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { NIGHT } from "../../theme/builtin";
import { applyTheme } from "../../theme/store";
import { derive } from "../../theme/tokens";
import { Playground } from "./Playground";
import "./playground.css";

applyTheme(derive(NIGHT));
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Playground />
  </StrictMode>,
);
