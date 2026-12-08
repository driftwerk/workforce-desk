import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo } from "react";
import { agentTally, type AgentTally } from "../chat/turnStatus";
import { useChat } from "../chat/store";
import { useNow } from "../chat/WorkingRow";
import { inApp } from "../platform";
import { useTheme } from "../theme/store";
import { needsYou } from "../ui/Badge";
import type { Palette } from "../theme/tokens";
import { countLabel, type Badge } from "./badges";
import { useTotal } from "./Marks";

// The app's icon and window title say what's for you and what your agents
// are doing, from the main window only: macOS shows the mark on the dock
// icon, Linux the count on its launcher entry, Windows an overlay drawn
// here. It's drawn on every system and used only on Windows, so this side
// needs no check of which it's on; the title is the app's to write.

/** The overlay's side, in pixels. */
export const OVERLAY_PX = 32;

/** What the icon shows: its text (none for a dot) in a status's tone. */
export interface IconMark {
  text: string | null;
  tone: "signal" | "blocked" | "working";
}

/** The icon's mark: what's for you as a count; with nothing counted, the
 *  agents that look stuck or wait on you, else those at work, else a dot
 *  for something new; none with nothing to say. */
export const iconMark = (unread: Badge, agents: AgentTally): IconMark | null => {
  const pressing = agents.needsYou + agents.stuck;
  if (unread.count) return { text: countLabel(unread.count), tone: "signal" };
  if (pressing) return { text: `!${countLabel(pressing)}`, tone: "blocked" };
  if (agents.working) return { text: `▸${countLabel(agents.working)}`, tone: "working" };
  return unread.dot ? { text: null, tone: "signal" } : null;
};

/** The agents' part of the window title: "1 needs you · 2 working"; none
 *  while they're all idle. */
export const agentsLine = (agents: AgentTally): string | null =>
  [agents.needsYou && needsYou(agents.needsYou), agents.stuck && `${agents.stuck} stuck`, agents.working && `${agents.working} working`]
    .filter(Boolean)
    .join(" · ") || null;

/** A mark's fill and the text on it, from the theme. */
const inks = (tone: IconMark["tone"], c: Palette): { fill: string; ink: string } =>
  tone === "blocked" ? { fill: c.blocked, ink: c.onBlocked } : tone === "working" ? { fill: c.working, ink: c.bg } : { fill: c.signal, ink: c.onSignal };

/** Windows' taskbar overlay: the mark's text on a `fill` disc in `ink`, or
 *  a dot, as 32×32 RGBA; none with no mark or when the canvas can't draw. */
export const overlayFor = (
  mark: IconMark | null,
  fill: string,
  ink: string,
  canvas: HTMLCanvasElement = document.createElement("canvas"),
): number[] | null => {
  if (!mark) return null;
  // WebKit's InvalidStateError from getImageData once its canvas is gone.
  try {
    return drawOverlay(mark.text, fill, ink, canvas);
  } catch (e) {
    console.warn("unread overlay:", e);
    return null;
  }
};

const drawOverlay = (text: string | null, fill: string, ink: string, canvas: HTMLCanvasElement): number[] | null => {
  canvas.width = OVERLAY_PX;
  canvas.height = OVERLAY_PX;
  const g = canvas.getContext("2d");
  if (!g) return null;
  const mid = OVERLAY_PX / 2;
  g.clearRect(0, 0, OVERLAY_PX, OVERLAY_PX);
  g.fillStyle = fill;
  g.beginPath();
  g.arc(mid, mid, text ? mid : mid / 2, 0, Math.PI * 2);
  g.fill();
  if (text) {
    g.fillStyle = ink;
    g.font = `700 ${text.length > 2 ? 13 : text.length > 1 ? 17 : 21}px system-ui, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(text, mid, mid + 1);
  }
  return Array.from(g.getImageData(0, 0, OVERLAY_PX, OVERLAY_PX).data);
};

/** How many agents are at work, stuck and waiting on you, now: the clock
 *  runs only while a turn does, as only a running turn goes quiet. */
const useAgentTally = (): AgentTally => {
  const conversations = useChat((s) => s.conversations);
  const paused = useChat((s) => s.paused);
  const now = useNow(Object.values(conversations).some((c) => c.working));
  const { needsYou, stuck, working } = agentTally(conversations, paused, now);
  return useMemo(() => ({ needsYou, stuck, working }), [needsYou, stuck, working]);
};

/** Keeps the app's icon and title on what's for you and what your agents
 *  are doing, in the theme's tokens, redrawn when either changes. */
export function useAppBadge(): void {
  const { count, dot } = useTotal();
  const tally = useAgentTally();
  const colors = useTheme().colors;
  const mark = useMemo(() => iconMark({ count, dot }, tally), [count, dot, tally]);
  const agents = agentsLine(tally);
  const { fill, ink } = inks(mark?.tone ?? "signal", colors);
  useEffect(() => {
    if (!inApp) return;
    void invoke("set_unread_badge", {
      count,
      dot,
      label: mark && (mark.text ?? "•"),
      agents,
      overlay: overlayFor(mark, fill, ink),
    }).catch((e: unknown) => console.warn("unread badge:", e));
  }, [count, dot, mark, agents, fill, ink]);
}
