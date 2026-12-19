import { createContext, useContext } from "react";
import { useUi } from "../shell/ui";

// Where a boss's work channel picked shows: in the grid's pane it's picked
// in, which keeps its own; anywhere else, in Rooms, which keeps one per
// boss.

/** A pane's own pick of its boss `base`'s channel (`hub/agent`): `anchor`
 *  shown (null: main), and how to show another. */
export interface PanePick {
  base: string;
  anchor: string | null;
  open: (anchor: string | null) => void;
}

/** Opens boss `agent`'s work channel on `anchor` in its DM's place, main
 *  for null, never beside it as a thread too. */
export const openChannel = (agent: string, anchor: string | null): void => {
  const ui = useUi.getState();
  if (anchor !== null && ui.dmThreads[agent] === anchor) ui.setDmThread(agent, null);
  ui.setChannel(agent, anchor);
};

export const PaneChannel = createContext<PanePick | null>(null);

/** Boss `base`'s channel shown where this is drawn (null: main; undefined:
 *  none picked yet), and how to show another there. */
export function usePicked(base: string): [string | null | undefined, (anchor: string | null) => void] {
  const pane = useContext(PaneChannel);
  const kept = useUi((u) => u.channels[base]);
  return pane?.base === base ? [pane.anchor, pane.open] : [kept, (anchor) => openChannel(base, anchor)];
}
