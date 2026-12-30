// Continue on another computer (DW-857): this computer's session's work goes
// on in a new session on one of the person's machines, or a machine's
// session's work goes on here. This computer's hub keeps the groups and the
// brief: for a machine it keeps the brief for the session id it chose, and
// Desk starts that session there as New session does, then says whether it
// started. A machine's session's work is briefed from what this computer
// remembers of it.

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { GO_AHEAD, MAY_BE_CHARGED } from "../cost/CostDialog";
import { ENGINE_TITLE } from "../engines/engines";
import { atLimit, turnedDown, type DeskHub } from "../hub/client";
import { sessionKey } from "../hub/machines";
import { useDesk, hubOf } from "../hub/store";
import type { Engine, HandoffPreview, Session } from "../hub/types";
import { keyOf, LOCAL, machineOf, useMachines, type MachineId } from "../machines/engines";
import { native, type MachineNative } from "../machines/native";
import { FolderPicker } from "../machines/FolderPicker";
import { homeWithin, onMachine } from "../machines/folders";
import { machineSaid } from "../machines/words";
import { machineHome } from "../platform";
import { machineEnv } from "../session/NewSession";
import { handoffKey, one, useUnderWay } from "../session/underWay";
import { CloseButton, Dialog, radioKeys } from "../ui/Dialog";
import { failSaid, hubSaid } from "../ui/hubSaid";
import { useHandoff } from "./store";
import { useMachineHandoff } from "./machineStore";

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
  const where = machineSaid(to, machines);
  const [engine, setEngine] = useState<Engine>(ENGINES.includes(session.engine) ? session.engine : "claude");
  const [folder, setFolder] = useState(toMachine ? "~" : "");
  const [preview, setPreview] = useState<HandoffPreview | null>(null);
  /** The engine the preview is for: a choice since then leaves it behind. */
  const [previewed, setPreviewed] = useState<Engine | null>(null);
  /** The hub's warning, as it refused to go ahead without the person's yes
   *  to what may be charged, and the engine it was asked for. */
  const [warned, setWarned] = useState<{ of: Engine; said: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Kept by session, not here, as the other handoff's is: closing the dialog
  // takes nothing back, and opened again it must not send a second.
  const key = sessionKey(session);
  const underWay = handoffKey(key);
  const busy = useUnderWay((s) => !!s.doing[underWay]);
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const [confirmed, setConfirmed] = useState(false);
  /** What going on here may be charged, as this computer's hub says for the
   *  engine chosen: the button then is the person's yes to it. A machine's
   *  hub has its own sign-in, and is sent no yes. */
  const warning = toMachine ? null : ((warned?.of === engine ? warned.said : null) ?? (previewed === engine ? preview?.mayCharge : null) ?? null);
  const canGo = !!home && !busy && !!preview && (!preview.ask || confirmed) && (toMachine || !!folder.trim());

  // What it would be given: read again as the engine changes.
  useEffect(() => {
    if (!home) return;
    let live = true;
    setProblem(null);
    setWarned(null);
    const read = toMachine ? home.handoffPreview(session.id, { engine, machine: to }) : home.machineHandoffPreview(from, session.id, { engine });
    read.then(
      (p) => live && (setPreview(p), setPreviewed(engine)),
      (e) => live && (setPreview(null), setProblem(hubSaid(e))),
    );
    return () => {
      live = false;
    };
  }, [home, engine, to, from, toMachine, session.id]);

  // A warning that comes as the hub's answer turns the button just pressed
  // into the yes to it: the keyboard goes to Cancel before that is drawn.
  const cancel = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (warned) cancel.current?.focus();
  }, [warned]);

  const goOn = async (home: DeskHub) => {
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
      const sends = { engine, folder, goal: session.goal || undefined, egressConfirmed: true };
      const done = await (warning ? home.machineHandoffAnyway(from, session.id, sends) : home.machineHandoff(from, session.id, sends));
      useHandoff.getState().handed(session.id, done.session.id, { said: done.said, notes: done.notes });
      open(done.session.id);
    }
    // Closed meanwhile, another session's may be open: left be.
    const asking = useMachineHandoff.getState().asking;
    if (asking?.key === key && asking.to === to) onClose();
  };
  const go = async () => {
    if (!canGo || !home) return;
    setProblem(null);
    try {
      await one(underWay, "handoff", () => goOn(home));
    } catch (e) {
      // Closed meanwhile: said where the person is now.
      if (!shown.current) return failSaid(e);
      if (!toMachine && atLimit(e)) return setWarned({ of: engine, said: e.message });
      // It took no yes for this, as when the hold is over: the warning goes
      // with it, so the next press is a first ask again. The keyboard goes to
      // Cancel, for what is said to be read first.
      if (warning && turnedDown(e)) {
        setWarned(null);
        setPreviewed(null);
        cancel.current?.focus();
      }
      setProblem(hubSaid(e));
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
            <p className="small">{toMachine ? `A new session there, briefed by Desk here` : `A new session here; it keeps running on ${machineSaid(from, machines)}`}</p>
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
      {warning && (
        <p className="move-callout move-refused handoff-charge" role="alert">
          <b>{MAY_BE_CHARGED}</b> <span>{warning}</span>
        </p>
      )}
      <footer className="dialog-foot move-foot">
        <span className={`dialog-foot-note ${problem ? "state-blocked" : "faint"}`} role={problem ? "alert" : undefined}>
          {problem ?? ""}
        </span>
        <button ref={cancel} type="button" className="btn btn-ghost" data-autofocus onClick={onClose}>
          Cancel
        </button>
        {/* The second click of a double click is never the yes to a warning, nor a new ask once one was turned down. */}
        <button type="button" className="btn btn-signal" disabled={!canGo} onClick={(e) => e.detail <= 1 && void go()}>
          {busy ? "Continuing…" : warning ? GO_AHEAD : `Continue on ${where}`}
        </button>
      </footer>
    </Dialog>
  );
}
