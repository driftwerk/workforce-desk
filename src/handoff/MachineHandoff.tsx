// Continue on another computer (DW-857): this computer's session's work goes
// on in a new session on one of the person's machines, or a machine's
// session's work goes on here. This computer's hub keeps the groups and the
// brief: for a machine it keeps the brief for the session id it chose, and
// Desk starts that session there as New session does, then says whether it
// started. A machine's session's work is briefed from what this computer
// remembers of it.

import { useEffect, useId, useState } from "react";
import { create } from "zustand";
import { ENGINE_TITLE } from "../engines/engines";
import { useDesk, hubOf } from "../hub/store";
import type { Engine, HandoffPreview, Session } from "../hub/types";
import { keyOf, LOCAL, machineOf, useMachines, type Machine, type MachineId } from "../machines/engines";
import { native, type MachineNative } from "../machines/native";
import { FolderPicker } from "../machines/FolderPicker";
import { homeWithin, onMachine } from "../machines/folders";
import { nameOfMachine, usable } from "../machines/words";
import { machineHome } from "../platform";
import { machineEnv } from "../session/NewSession";
import { CloseButton, Dialog, radioKeys } from "../ui/Dialog";
import { plainError } from "../ui/plainError";
import { useHandoff } from "./store";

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

const ENGINES: Engine[] = ["claude", "codex"];

/** The dialog, while a move is asked for. */
export function MachineHandoffDialog({ machineNative = native }: { machineNative?: MachineNative }) {
  const asking = useMachineHandoff((s) => s.asking);
  const close = useMachineHandoff((s) => s.close);
  const session = useDesk((s) => (asking ? s.sessions[asking.key] : undefined));
  if (!asking || !session) return null;
  return <MachineHandoffFor key={`${asking.key}:${asking.to}`} to={asking.to} session={session} native={machineNative} onClose={close} />;
}

function MachineHandoffFor({ to, session, native, onClose }: { to: MachineId; session: Session; native: MachineNative; onClose: () => void }) {
  const ids = useId();
  const home = useDesk((s) => s.hub);
  const open = useDesk((s) => s.open);
  const machines = useMachines((s) => s.machines);
  const from = machineOf(session);
  const toMachine = to !== LOCAL;
  const where = nameOfMachine(to, machines);
  const [engine, setEngine] = useState<Engine>(ENGINES.includes(session.engine) ? session.engine : "claude");
  const [folder, setFolder] = useState(toMachine ? "~" : "");
  const [preview, setPreview] = useState<HandoffPreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const canGo = !!home && !busy && !!preview && (!preview.ask || confirmed) && (toMachine || !!folder.trim());

  // What it would be given: read again as the engine changes.
  useEffect(() => {
    if (!home) return;
    let live = true;
    setProblem(null);
    const read = toMachine ? home.handoffPreview(session.id, { engine, machine: to }) : home.machineHandoffPreview(from, session.id, { engine });
    read.then(
      (p) => live && setPreview(p),
      (e) => live && (setPreview(null), setProblem(plainError(e))),
    );
    return () => {
      live = false;
    };
  }, [home, engine, to, from, toMachine, session.id]);

  const go = async () => {
    if (!canGo || !home) return;
    setBusy(true);
    setProblem(null);
    try {
      if (toMachine) {
        const there = hubOf(to);
        if (!there) throw new Error(`Desk isn’t connected to ${where} just now.`);
        const cwd = onMachine(folder || "~", await homeWithin(() => machineHome(to), to));
        const kept = await home.handoffToMachine(session.id, { engine, machine: to, folder: cwd, egressConfirmed: true });
        const s = kept.start;
        let started = false;
        try {
          await there.start({
            id: s.id,
            handed: true,
            engine: s.engine,
            name: s.name,
            cwd: s.cwd,
            goal: s.goal,
            prompt: s.prompt,
            ...(s.model ? { model: s.model } : {}),
            env: await machineEnv(native, to),
          });
          started = true;
        } finally {
          const said = await home.handoffStarted(session.id, s.id, started).catch(() => ({ notes: [] as string[] }));
          if (started) useHandoff.getState().handed(session.id, keyOf(to, s.id), { said: kept.said, notes: said.notes });
        }
        open(keyOf(to, s.id));
      } else {
        const done = await home.machineHandoff(from, session.id, { engine, folder, goal: session.goal || undefined, egressConfirmed: true });
        useHandoff.getState().handed(session.id, done.session.id, { said: done.said, notes: done.notes });
        open(done.session.id);
      }
      onClose();
    } catch (e) {
      setProblem(plainError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      onClose={onClose}
      title={(id) => (
        <header className="dialog-head">
          <span className="dialog-title">
            <h1 id={id} className="display-lg">
              Continue “{session.name}” on {where}
            </h1>
            <p className="small">{toMachine ? `A new session there, briefed by Desk here` : `A new session here; it keeps running on ${nameOfMachine(from, machines)}`}</p>
          </span>
          <CloseButton onClose={onClose} />
        </header>
      )}
    >
      <div className="dialog-scroll move-body handoff-body">
        <fieldset className="move-field">
          <legend>Engine</legend>
          <div className="seg handoff-seg" role="radiogroup" aria-label="Engine">
            {ENGINES.map((e, i) => (
              <button
                key={e}
                type="button"
                role="radio"
                aria-checked={engine === e}
                tabIndex={engine === e ? 0 : -1}
                disabled={busy}
                onClick={() => setEngine(e)}
                onKeyDown={(k) => radioKeys(k, ENGINES, i, setEngine)}
              >
                {ENGINE_TITLE[e]}
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset className="move-field">
          <legend>Folder on {where}</legend>
          {toMachine ? (
            <FolderPicker machine={to} name={where} native={native} value={folder} onChange={setFolder} always />
          ) : (
            <input id={`${ids}-folder`} className="text-input mono" aria-label={`Folder on ${where}`} value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="/Users/you/code/project" />
          )}
        </fieldset>
        <section className="move-field" aria-label="What it gets">
          <h2 className="move-legend">What {ENGINE_TITLE[engine]} gets</h2>
          {preview ? (
            <>
              <p className="handoff-gets">
                {preview.gets}
                {preview.leavesOut && <span className="muted"> It leaves out {preview.leavesOut}.</span>}
              </p>
              <p className="handoff-egress small">{preview.egress}</p>
              {preview.ask && (
                <label className="handoff-confirm small">
                  <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                  <span>
                    Send this brief to {preview.vendor ?? ENGINE_TITLE[engine]}. <span className="muted">This group asks before each handoff.</span>
                  </span>
                </label>
              )}
            </>
          ) : (
            !problem && <p className="faint small">Reading what it would get…</p>
          )}
        </section>
      </div>
      <footer className="dialog-foot move-foot">
        <span className={`dialog-foot-note ${problem ? "state-blocked" : "faint"}`} role={problem ? "alert" : undefined}>
          {problem ?? ""}
        </span>
        <button type="button" className="btn btn-ghost" data-autofocus onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn btn-signal" disabled={!canGo} onClick={() => void go()}>
          {busy ? "Continuing…" : `Continue on ${where}`}
        </button>
      </footer>
    </Dialog>
  );
}
