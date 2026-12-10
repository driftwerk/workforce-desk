// Continue on another computer, as asked (DW-857): kept apart from its
// dialog, which reaches the native side, so a menu that offers it (a grid
// window's too) asks for no more than it may.

import { create } from "zustand";
import type { Session } from "../hub/types";
import { LOCAL, machineOf, type Machine, type MachineId } from "../hub/machines";
import { usable } from "../machines/words";

/** A move of a session's work asked for: of the session `key`, to `to`. */
export interface MachineAsk {
  key: string;
  to: MachineId;
}

export const useMachineHandoff = create<{ asking: MachineAsk | null; open: (a: MachineAsk) => void; close: () => void }>((set) => ({
  asking: null,
  open: (asking) => set({ asking }),
  close: () => set({ asking: null }),
}));

/** The computers `session`'s work can go on on: this computer for a
 *  machine's session, each machine that is ready for this computer's. */
export const handOnTo = (session: Pick<Session, "machine">, machines: readonly Pick<Machine, "id" | "state">[]): MachineId[] =>
  machineOf(session) === LOCAL ? machines.filter((m) => usable(m.state)).map((m) => m.id) : [LOCAL];
