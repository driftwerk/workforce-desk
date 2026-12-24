import { useEffect, useId, useMemo, useRef, useState } from "react";
import { shownBoard, useBoard } from "../board/store";
import { ENGINE_TITLE, modelTitle } from "../engines/engines";
import { ModelSelect } from "../engines/ModelSelect";
import { LOCAL, useMachines } from "../machines/engines";
import { homeWithin, onMachine } from "../machines/folders";
import { RunOn } from "../machines/RunOn";
import { nameOfMachine } from "../machines/words";
import { machineHome, openUrl } from "../platform";
import { SYSTEM_TITLE } from "../hub/boardSync";
import { useHost } from "../shell/host";
import { useDesk } from "../hub/store";
import type { PlanBudget, BossPlan, BossPlanDetail, BossPlanTicket, DraftTicket, Engine, EngineInfo, OnPlanDrop } from "../hub/types";
import { useLocalAgent } from "../overview/people";
import { homeShort } from "../ui/paths";
import { plainError } from "../ui/plainError";
import { amountText, parseAmount, standingText } from "../spend/budgets";
import { useEdited } from "../ui/useEdited";
import {
  awaiting,
  budgetText,
  capOf,
  sameBudget,
  changesBetween,
  defaultOf,
  draftOf,
  FOLDER_LEFT,
  folderShown,
  modelOn,
  liveCard,
  liveTickets,
  needChoices,
  over,
  ownWorktrees,
  pausedLabel,
  planGroups,
  progress,
  progressLine,
  resumable,
  revisionOf,
  ruled,
  segments,
  standing,
  started,
  waves,
  waveTitle,
  withDefault,
  withoutTicket,
  working,
  type GroupId,
  type PlanChanges,
} from "./plan";
import { plansOn, usePlans } from "./planStore";
import { PlanGroup } from "./PlanGroup";
import { openPlanOnBoard, PlanBar, PlanMenu } from "./PlanRow";
import { Answers } from "../rooms/Answers";

/** The engines a plan's ticket may run on, as the hub reads this computer:
 *  each with why it can't, when it can't. */
export interface EngineChoice {
  engine: Engine;
  title: string;
  /** Why it can't run a plan's ticket here; none when it can. */
  not: string | null;
}

/** What each engine of `engines` says about running a plan's ticket: it is
 *  installed, signed in, and has a line for its boss (as the hub checks a
 *  plan); with no list (an older hub), Claude Code and Codex. */
export const engineChoices = (engines: readonly EngineInfo[] | null): EngineChoice[] => {
  if (engines === null) return (["claude", "codex"] as const).map((engine) => ({ engine, title: ENGINE_TITLE[engine], not: null }));
  return engines
    .filter((e) => e.engine !== "custom")
    .map((e) => {
      const view = e.views[0];
      const caps = view ? e.caps[view] : undefined;
      const not =
        !e.program || e.installed === false
          ? "not installed"
          : e.signIn.state === "out"
            ? "signed out"
            : !view
              ? "can't start here"
              : caps?.line === "none"
                ? "no line for a boss"
                : null;
      return { engine: e.engine, title: ENGINE_TITLE[e.engine] ?? e.title, not };
    });
};

/** This computer's engines, read once for every plan card. */
let enginesRead: Promise<EngineInfo[] | null> | null = null;
const useEngines = (): EngineChoice[] | null => {
  const hub = useDesk((s) => s.hub);
  const [list, setList] = useState<EngineChoice[] | null>(null);
  useEffect(() => {
    if (!hub) return;
    let live = true;
    enginesRead ??= hub.engines().catch(() => null);
    void enginesRead.then((e) => live && setList(engineChoices(e)));
    return () => {
      live = false;
    };
  }, [hub]);
  return list;
};
// Another hub: its engines are its own.
useDesk.subscribe((now, before) => {
  if (now.hub !== before.hub) enginesRead = null;
});

/** The engine picker of a ticket not started yet. */
function EngineSelect({ value, choices, label, disabled, onChange }: { value: Engine; choices: EngineChoice[]; label: string; disabled?: boolean; onChange: (e: Engine) => void }) {
  const known = choices.some((c) => c.engine === value) ? choices : [{ engine: value, title: ENGINE_TITLE[value], not: null }, ...choices];
  return (
    <select className="pc-engine" aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as Engine)}>
      {known.map((c) => (
        <option key={c.engine} value={c.engine} disabled={!!c.not && c.engine !== value}>
          {c.not ? `${c.title} (${c.not})` : c.title}
        </option>
      ))}
    </select>
  );
}

/** A plan's card in its board's Plans panel: back to the list, and whether
 *  its done tickets are hidden. */
export interface PlanPanel {
  onBack: () => void;
  hideDone: boolean;
  onHideDone: (on: boolean) => void;
}

/** A boss's plan as its DM shows it: posted by the boss when it proposed or
 *  changed it. The newest card posted for a plan shows it whole (its goal,
 *  waves, each ticket's engine and folder, where it stands, and what the
 *  person may do with it); older ones say only what that revision changed.
 *  `panel`: the plan in its board's Plans panel, always whole, its tickets
 *  grouped by where they stand, and no card of the DM's (so it never makes
 *  theirs older). */
export function PlanCard({ mentioned, text, panel }: { mentioned: { id: string; revision: number }; text?: string; panel?: PlanPanel }) {
  const { id } = mentioned;
  const onBoard = !!panel;
  const supported = usePlans((s) => s.supported);
  const detail = usePlans((s) => s.details[id]);
  const summary = usePlans((s) => s.plans[id]);
  const unread = usePlans((s) => s.unread[id]);
  const posted = usePlans((s) => s.cards[id]);
  const hub = useDesk((s) => s.hub);

  useEffect(() => (onBoard ? undefined : usePlans.getState().showCard(id, mentioned.revision)), [id, mentioned.revision, onBoard]);
  useEffect(() => {
    if (hub && supported !== false && !usePlans.getState().details[id]) void usePlans.getState().fetch(id);
  }, [hub, supported, id]);

  if (!detail) {
    return (
      <div className="dm-action pc-notice" role="group" aria-label="Plan">
        {panel && <PanelBack onBack={panel.onBack} />}
        <span className="dm-action-text">
          {text && <span className="pc-fallback">{text}</span>}
          <span className="small faint">{supported === false ? "This version of Desk can't show plans yet: update Desk to approve it here." : unread ? `Desk couldn't read this plan: ${unread}` : "Reading the plan…"}</span>
        </span>
      </div>
    );
  }
  const plan = { ...detail, ...(summary && summary.updatedAt >= detail.updatedAt ? summary : {}) };
  if (!onBoard && !liveCard(posted ?? [], mentioned.revision)) return <RevisionNotice detail={detail} plan={plan} revision={mentioned.revision} text={text} />;
  return <WholePlan detail={detail} plan={plan} panel={panel} />;
}

function PanelBack({ onBack }: { onBack: () => void }) {
  return (
    <button type="button" className="link small pp-back" onClick={onBack}>
      <span aria-hidden="true">‹ </span>All plans
    </button>
  );
}

/** An older card of a plan: what that revision changed, by whom. */
function RevisionNotice({ detail, plan, revision, text }: { detail: BossPlanDetail; plan: BossPlan; revision: number; text?: string }) {
  const r = revisionOf(detail, revision);
  const who = useLocalAgent(r?.by.kind === "manager" || r?.by.kind === "agent" ? r.by.id : null)?.name ?? (r?.by.kind === "you" ? "You" : r?.by.name);
  return (
    <div className="dm-action pc-notice" role="group" aria-label={`Plan revision ${revision}`}>
      <span className="dm-action-text">
        <span>
          <span className="chip">rev {revision}</span> {r ? `${who}: ${r.summary}` : text}
        </span>
        <span className="small faint">The plan is at revision {plan.revision} now: see its newest card below.</span>
      </span>
    </div>
  );
}

type Asking = null | "approve" | "turnDown" | "continue" | "pause" | "resume" | "drop" | "remove" | "save" | "engine" | "model";

/** The name of the machine a ticket runs on (null: this computer). */
const useMachineName = (): ((machine: string | null | undefined) => string) => {
  const machines = useMachines((s) => s.machines);
  const platform = useHost((h) => h.platform);
  return (machine) => nameOfMachine(machine ?? LOCAL, machines, platform);
};

/** `folder` (a path on the machine a ticket ran on) on `machine` instead:
 *  the same place under its home, when both homes say; else none, for the
 *  person to say. */
const folderOn = async (folder: string, machine: string | null): Promise<string> => {
  const under = homeShort(folder);
  if (!under.startsWith("~")) return "";
  const home = await homeWithin(() => machineHome(machine ?? LOCAL), machine ?? LOCAL).catch(() => null);
  return home ? onMachine(under, home) : "";
};

function WholePlan({ detail, plan, panel }: { detail: BossPlanDetail; plan: BossPlan; panel?: PlanPanel }) {
  const board = useBoard((s) => s.tickets);
  const boardName = useBoard((s) => s.boards[plan.board]?.name);
  const boss = useLocalAgent(plan.boss)?.name || plan.bossName || "The boss";
  const refusal = usePlans((s) => s.refusals[plan.id]);
  const choices = useEngines();
  const [asking, setAsking] = useState<Asking>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [editing, setEditing] = useState<DraftTicket[] | null>(null);
  // Dropping: "ask" until the person says what becomes of its sessions.
  const [dropping, setDropping] = useState<OnPlanDrop | "ask" | null>(null);
  // The cap the person approves a proposed plan with, in dollars: the
  // boss's proposal to start with ("" is none).
  const proposedCap = plan.budget && plan.budget.unit === "usd" ? String(plan.budget.amount) : "";
  const proposal = `${proposedCap}|${plan.budget?.warnAt}|${plan.budget?.onExceed}`;
  const [cap, setCap] = useEdited(proposedCap, proposal);
  // When it warns and what it does when over: the proposal's, else 80% and
  // pause new starts.
  const [warnAt, setWarnAt] = useEdited(plan.budget?.warnAt ?? 0.8, proposal);
  const [onExceed, setOnExceed] = useEdited<PlanBudget["onExceed"]>(plan.budget?.onExceed ?? "pause", proposal);

  const tickets = useMemo(() => liveTickets(detail, board), [detail, board]);
  const rules = useMemo(() => tickets.map(ruled), [tickets]);
  const byId = useMemo(() => new Map(rules.map((t) => [t.id, t] as const)), [rules]);
  const shownWaves = useMemo(() => waves(rules), [rules]);
  const own = useMemo(() => ownWorktrees(shownWaves, byId), [shownWaves, byId]);
  const now = useMemo(() => progress(rules), [rules]);
  const stand = standing(plan);
  const waitsOnYou = awaiting(plan);
  const change = waitsOnYou && plan.approvedRevision !== null ? revisionOf(detail, detail.revision) : undefined;
  // Everything approving the change would approve, each part in full.
  const approvedSnapshot = plan.approvedRevision !== null ? revisionOf(detail, plan.approvedRevision)?.snapshot : undefined;
  const changes = change && approvedSnapshot ? changesBetween(approvedSnapshot, change.snapshot) : null;
  // Each ticket by its key where it has one, else its title.
  const ticketNames = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of detail.revisions) for (const t of r.snapshot.tickets) m.set(t.id, `“${t.title}”`);
    for (const t of detail.tickets) if (t.key) m.set(t.id, t.key);
    return m;
  }, [detail]);
  // A newer revision was announced than the one read: nothing is decided on
  // the older one shown until it is read.
  const stale = plan.revision > detail.revision;
  // The person has seen this revision: what approving it approves (the
  // change, else the tickets) was on screen, or Look brought it there.
  // Needs you may approve it then, and not before.
  const changeRef = useRef<HTMLDivElement>(null);
  const ticketsRef = useRef<HTMLDivElement>(null);
  // Its budget and Approve: seen too, so the cap is never approved unseen.
  const footRef = useRef<HTMLDivElement>(null);
  // Needs you's Look scrolls to the DM's card, never the board's.
  const looking = usePlans((s) => !!s.looking[plan.id]) && !panel;
  useEffect(() => {
    const el = changeRef.current ?? ticketsRef.current;
    const foot = footRef.current;
    if (!el || stale) return;
    const id = plan.id;
    const revision = detail.revision;
    const store = usePlans.getState();
    if (looking) {
      (el.closest("article") ?? el).scrollIntoView?.({ block: "center" });
      store.looked(id);
      store.saw(id, revision);
      return;
    }
    if (typeof IntersectionObserver === "undefined") return;
    // Each part must have been on screen: what it changes, and its budget.
    const parts = [el, ...(foot ? [foot] : [])];
    const shown = new Set<Element>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (inView(e)) shown.add(e.target);
        if (parts.every((p) => shown.has(p))) {
          usePlans.getState().saw(id, revision);
          io.disconnect();
        }
      },
      { threshold: [0, 0.5, 1] },
    );
    parts.forEach((p) => io.observe(p));
    return () => io.disconnect();
  }, [stale, plan.id, detail.revision, looking, !!change]);
  const ended = over(plan);
  // The newest revision's tickets: an edit is made from them, so a change
  // the boss proposes is never lost by one.
  const newest = revisionOf(detail, detail.revision)?.snapshot.tickets;
  const draft = (): DraftTicket[] =>
    newest
      ? draftOf(newest)
      : draftOf(
          tickets.map((t) => ({ id: t.id, title: t.title, body: t.body, engine: t.engine ?? "claude", folder: t.folder ?? "", view: t.view, machine: t.machine, model: t.model, needs: t.needs })),
        );

  const run = async (what: Exclude<Asking, null>, request: () => Promise<void>) => {
    setAsking(what);
    setProblem(null);
    try {
      await request();
      return true;
    } catch (e) {
      // A refusal the store explains (a newer revision, the hub's words) is
      // shown from there.
      if (!usePlans.getState().refusals[plan.id]) setProblem(plainError(e));
      return false;
    } finally {
      setAsking(null);
    }
  };
  const store = usePlans.getState();
  // Approving, turning a change down and going on are the person's own,
  // answered as Needs you answers them.
  // A proposal's cap as typed: the proposal's kept as it is (nothing
  // sent), another amount, or none (its budget taken off).
  const capAmount = parseAmount(cap, "usd");
  const capProblem = plan.approvedRevision === null && cap.trim() !== "" && capAmount === null ? "Say the cap in dollars, like 40." : null;
  const typedCap = capAmount !== null ? capOf(capAmount, plan.budget, { warnAt, onExceed }) : null;
  const capSent: PlanBudget | null | undefined =
    plan.approvedRevision !== null
      ? undefined
      : cap.trim() === ""
        ? plan.budget
          ? null
          : undefined
        : typedCap && !sameBudget(typedCap, plan.budget)
          ? typedCap
          : undefined;
  const approvedCap = capSent === undefined ? (plan.budget ?? null) : capSent;
  const approve = () => void run("approve", () => store.decide(plan.id, detail.revision, "allow", capSent));
  const turnDown = () => void run("turnDown", () => store.decide(plan.id, detail.revision, "deny"));
  const goOn = () => void run("continue", () => store.decide(plan.id, detail.revision, "allow"));
  // Its starts kept failing: the person says whether it goes on.
  const failing = plan.state === "paused" && plan.paused === "start_failing";
  const save = async (tickets: DraftTicket[]) => {
    const ok = await run("save", () => store.edit(plan.id, { revision: detail.revision, tickets }));
    // Refused because the plan changed: what was being edited is gone,
    // and the newer revision is shown to edit again.
    if (ok || usePlans.getState().refusals[plan.id]?.from !== undefined) setEditing(null);
  };
  const setEngine = (ticket: string, engine: Engine) => {
    const tickets = draft().map((t) => (t.id === ticket ? { ...t, engine, model: modelOn(engine, t.model) } : t));
    void run("engine", () => store.edit(plan.id, { revision: detail.revision, tickets }));
  };
  const setModel = (ticket: string, model: string | null) => {
    const tickets = draft().map((t) => (t.id === ticket ? { ...t, model } : t));
    void run("model", () => store.edit(plan.id, { revision: detail.revision, tickets }));
  };
  // The plan's defaults: every ticket that has the default takes the new
  // one, in one edit. Another machine needs each moved ticket's folder
  // there: the editor opens with them, to check before saving.
  const [placing, setPlacing] = useState(false);
  const setDefault = async (key: "machine" | "engine" | "model", to: string | null) => {
    const all = draft();
    const from = defaultOf(all, key);
    if (from === to) return;
    const { tickets, moved } = withDefault(all, key, from, to);
    if (key !== "machine") {
      void run(key === "engine" ? "engine" : "model", () => store.edit(plan.id, { revision: detail.revision, tickets }));
      return;
    }
    const revision = detail.revision;
    setPlacing(true);
    try {
      const folders = await Promise.all(moved.map((i) => folderOn(all[i]!.folder, to)));
      // A newer revision came meanwhile: it is shown to choose from again.
      if (usePlans.getState().details[plan.id]?.revision !== revision) return;
      moved.forEach((i, n) => (tickets[i] = { ...tickets[i]!, folder: folders[n]! }));
      setEditing(tickets);
    } finally {
      setPlacing(false);
    }
  };
  const drop = async (sessions: OnPlanDrop) => {
    if (await run("drop", () => store.drop(plan.id, sessions))) setDropping(null);
  };
  const remove = () => void run("remove", () => store.remove(plan.id));

  const busy = asking !== null;
  const sessionsRun = working(tickets);
  const askDrop = () => !busy && setDropping(sessionsRun ? "ask" : "stop");
  const pausedNote = plan.state === "paused" && !!plan.paused && !resumable(plan.paused);
  const limitAsk = plan.state === "paused" && plan.paused === "plan_limit" && plan.ask ? plan.ask : null;
  const decides = plan.state === "proposed" || pausedNote || !!limitAsk || failing || waitsOnYou;
  const footShown = !ended && (!panel || !!dropping || !!problem || (!editing && decides));
  const factsOf = (t: BossPlanTicket): TicketFactsProps => ({
    t,
    heldBack: byId.get(t.id)?.heldBack ?? null,
    all: tickets,
    own: own.has(t.id),
    choices: plan.state === "proposed" && !started(t) ? choices : null,
    disabled: busy,
    onEngine: (e) => setEngine(t.id, e),
    onModel: (m) => setModel(t.id, m),
  });

  const pill = <span className={`chip pc-chip-${stand.look}`}>{plan.state === "paused" && plan.paused ? pausedLabel(plan) : stand.text}</span>;
  const rev = (
    <span className="chip" title={stale ? `Revision ${plan.revision} is being read` : undefined}>
      rev {detail.revision}
    </span>
  );
  const meta = (
    <>
      <span className="muted small">{[boardName ? `Board: ${boardName}` : null, `${boss}'s plan`].filter(Boolean).join(" · ")}</span>
      <PlanGroup plan={plan} />
      {/* A dropped plan is on no board's list of plans. */}
      {!panel && plan.state !== "dropped" && (
        <button type="button" className="link small pc-open-board" onClick={() => openPlanOnBoard(plan)}>
          Open on board
        </button>
      )}
    </>
  );
  const pauseResume = (
    <>
      {plan.state === "running" && (
        <button type="button" className="btn" aria-disabled={busy || undefined} onClick={() => !busy && void run("pause", () => store.pause(plan.id))}>
          {asking === "pause" ? "Pausing…" : "Pause"}
        </button>
      )}
      {plan.state === "paused" && resumable(plan.paused) && (
        <button type="button" className="btn" aria-disabled={busy || undefined} onClick={() => !busy && void run("resume", () => store.resume(plan.id))}>
          {asking === "resume" ? "Resuming…" : "Resume"}
        </button>
      )}
    </>
  );
  const edit = (
    <button
      type="button"
      className="btn"
      disabled={!!change}
      aria-disabled={busy || undefined}
      title={change ? `Approve or turn down ${boss}'s change first` : undefined}
      onClick={() => !busy && setEditing(draft())}
    >
      Edit
    </button>
  );
  const line = [progressLine(now, plan.limit ?? plan.parallel), panel && plan.parallel !== null ? `up to ${plan.parallel} at once` : null].filter(Boolean).join(" · ");

  const head = panel ? (
    <div className="pc-head">
      <div className="pc-row">
        <PanelBack onBack={panel.onBack} />
        <span className="pp-gap" />
        {pill}
        <PlanMenu plan={plan} busy={busy} onRemove={remove} onDrop={askDrop} />
      </div>
      <h3 className="pc-title">{plan.goal}</h3>
      <div className="pc-meta">
        {meta}
        {rev}
      </div>
    </div>
  ) : (
    <div className="pc-head">
      <div className="pc-row">
        <h4 className="pc-title">{plan.goal}</h4>
        {pill}
        {rev}
      </div>
      <div className="pc-meta">{meta}</div>
    </div>
  );

  const bar = <PlanBar now={now} />;
  const progressShown = (
    <div className="pc-progress">
      {panel && bar}
      <span className="muted small">
        {line}
        {plan.state === "paused" && plan.paused && <span className="pc-paused"> · {pausedLabel(plan, "new starts paused")}</span>}
      </span>
      {detail.spend && (
        <span className="muted small">
          Spent {standingText(detail.spend)}
          {detail.spend.shared ? ", shared by the plan's sessions" : ""}
        </span>
      )}
      {panel && plan.budget && <span className="muted small">Cap {budgetText(plan.budget)}</span>}
      {!panel && bar}
      <div className="pc-legend">
        {segments(now).map((s) => (
          <span key={s.kind}>
            <i className={`pc-s-${s.kind}`} />
            {s.n} {s.kind}
          </span>
        ))}
      </div>
    </div>
  );

  const body = (
    <>
      {refusal && (
        <div className="pc-notice-line" role="alert">
          <span>{refusal.text}</span>
          <button type="button" className="link small" onClick={() => store.clear(plan.id)}>
            Got it
          </button>
        </div>
      )}
      {change && (
        <div ref={changeRef} className="pc-change" role="group" aria-label="A change to the plan">
          <span>
            <b>{boss}</b> wants to change the plan: {change.summary}
          </span>
          {changes && <ChangeDetails changes={changes} names={ticketNames} />}
          <span className="small muted">
            A change of scope, so it needs you. The plan keeps running on revision {plan.approvedRevision} meanwhile.
          </span>
        </div>
      )}
      {plan.held && !ended && (
        <div className="pc-notice-line" role="status">
          <span>
            New starts are held: {plan.held}. Continue on the Unread page lets them start again.
            {detail.spend?.period === "total" && detail.spend.status === "over"
              ? " Continued while it is over a budget for the whole plan, the plan runs uncapped for the rest of its run."
              : ""}
          </span>
        </div>
      )}
      {stale && (
        <div className="pc-notice-line" role="status">
          <span>Revision {plan.revision} has come: reading it before anything is approved.</span>
        </div>
      )}

      {!panel && (plan.state === "running" || plan.state === "paused" || plan.state === "done") && progressShown}

      {/* A draft: nothing runs until the person approves it. Where every
          ticket runs, and with what, is theirs to say first. */}
      {waitsOnYou && plan.approvedRevision === null && !editing && (
        <PlanDefaults
          tickets={draft()}
          choices={choices ?? engineChoices(null)}
          disabled={busy || placing || stale}
          placing={placing}
          onChange={(key, to) => void setDefault(key, to)}
        />
      )}

      {editing ? (
        <PlanEditor
          draft={editing}
          choices={choices ?? engineChoices(null)}
          lockedIds={new Set(tickets.filter(started).map((t) => t.id))}
          busy={busy}
          onChange={setEditing}
          onCancel={() => setEditing(null)}
          onSave={(t) => void save(t)}
        />
      ) : panel ? (
        <div ref={ticketsRef} className="pp-groups">
          <PlanTicketGroups tickets={tickets} hideDone={panel.hideDone} onHideDone={panel.onHideDone} factsOf={factsOf} />
        </div>
      ) : (
        <div ref={ticketsRef} className="pc-waves">
          {shownWaves.map((wave, i) => {
            const title = waveTitle(i, shownWaves, byId);
            return (
              <div key={i} className="pc-wave">
                <div className="pc-wave-label">
                  {title.label}
                  {title.note && <span className="pc-wave-note"> · {title.note}</span>}
                </div>
                {wave.map((tid) => {
                  const t = tickets.find((x) => x.id === tid);
                  return t ? <TicketRow key={tid} {...factsOf(t)} /> : null;
                })}
              </div>
            );
          })}
        </div>
      )}
    </>
  );

  return (
    <article className={panel ? "plancard plancard-panel" : "plancard"} aria-label={`Plan: ${plan.goal}`}>
      {head}
      {panel && progressShown}
      {panel && !editing && (
        <div className="pp-actions">
          {!ended && !dropping && (
            <>
              {pauseResume}
              {edit}
            </>
          )}
          <span className="pp-gap" />
          <label className="pp-hide-done small">
            <input type="checkbox" checked={panel.hideDone} onChange={(e) => panel.onHideDone(e.target.checked)} />
            Hide done
          </label>
        </div>
      )}
      {panel ? <div className="pp-scroll">{body}</div> : body}

      {footShown && (
        <div ref={footRef} className="pc-foot">
          {!panel && (
            <div className="pc-facts">
              <span className="chip">
                {now.total} ticket{now.total === 1 ? "" : "s"}
              </span>
              {plan.parallel !== null && <span className="chip">up to {plan.parallel} at once</span>}
              {plan.budget && <span className="chip">cap {budgetText(plan.budget)}</span>}
            </div>
          )}
          {dropping ? (
            <div className="pc-drop" role="group" aria-label="Drop the plan">
              {sessionsRun ? (
                <fieldset className="pc-drop-choice">
                  <legend className="small">Its sessions working now</legend>
                  <label className="opt">
                    <input type="radio" name={`drop-${plan.id}`} checked={dropping === "stop"} onChange={() => setDropping("stop")} />
                    <span>Stop them</span>
                  </label>
                  <label className="opt">
                    <input type="radio" name={`drop-${plan.id}`} checked={dropping === "leave"} onChange={() => setDropping("leave")} />
                    <span>Leave them running, yours to finish</span>
                  </label>
                </fieldset>
              ) : (
                <span className="small muted">Its tickets not done are dropped from the board.</span>
              )}
              <span className="pc-actions">
                <button type="button" className="btn" aria-disabled={busy || undefined} onClick={() => !busy && setDropping(null)}>
                  Keep it
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => !busy && dropping !== "ask" && void drop(dropping)}
                  disabled={dropping === "ask"}
                  aria-disabled={busy || undefined}
                >
                  {asking === "drop" ? "Dropping…" : "Drop the plan"}
                </button>
              </span>
            </div>
          ) : (
            !editing &&
            (!panel || decides) && (
              <div className="pc-actions">
                {plan.state === "proposed" && (
                  <span className="pc-note">
                    {boss} answers routine questions and approvals for these sessions. Force-pushes, deletes outside the folder and sends to people come to you.
                  </span>
                )}
                {pausedNote && (
                  <span className="pc-note">
                    {pausedLabel(plan, "Paused", true)}.{failing ? " Continue tries again." : " It goes on by itself once that's past."}
                  </span>
                )}
                {limitAsk && (
                  <Answers
                    id={limitAsk.itemId}
                    label={`your plan limit for ${plan.goal}`}
                    options={limitAsk.options ?? []}
                    recommendation={limitAsk.recommendation}
                    parked={limitAsk.parked}
                  />
                )}
                {!panel && (
                  <button type="button" className="btn" aria-disabled={busy || undefined} onClick={askDrop}>
                    Drop
                  </button>
                )}
                {change && <span className="pc-note">Approve or turn down {boss}'s change first, then edit the plan.</span>}
                {!panel && (
                  <>
                    {edit}
                    {pauseResume}
                  </>
                )}
                {failing && !waitsOnYou && (
                  <button type="button" className="btn btn-signal" aria-disabled={busy || undefined} onClick={() => !busy && goOn()}>
                    {asking === "continue" ? "Going on…" : "Continue"}
                  </button>
                )}
                {change && (
                  <button type="button" className="btn" aria-disabled={busy || stale || undefined} onClick={() => !busy && !stale && turnDown()}>
                    {asking === "turnDown" ? "Turning it down…" : "Turn down"}
                  </button>
                )}
                {waitsOnYou && plan.approvedRevision === null && (!plan.budget || plan.budget.unit === "usd") && (
                  <label className="pc-cap">
                    <span className="small muted">Cap it at $</span>
                    <input
                      aria-label="Cap the plan's spend, in dollars"
                      inputMode="decimal"
                      value={cap}
                      placeholder="none"
                      onChange={(e) => setCap(e.target.value)}
                    />
                    {cap.trim() !== "" && (
                      <>
                        <select className="pc-engine" aria-label="When it warns" value={warnAt} onChange={(e) => setWarnAt(Number(e.target.value))}>
                          {[...new Set([0.5, 0.8, 0.9, warnAt])]
                            .sort((a, b) => a - b)
                            .map((w) => (
                              <option key={w} value={w}>
                                warns at {Math.round(w * 100)}%
                              </option>
                            ))}
                        </select>
                        <select className="pc-engine" aria-label="When it's over" value={onExceed} onChange={(e) => setOnExceed(e.target.value as PlanBudget["onExceed"])}>
                          <option value="pause">pauses new starts when over</option>
                          <option value="warn">only tells you when over</option>
                        </select>
                      </>
                    )}
                  </label>
                )}
                {waitsOnYou && (
                  <button
                    type="button"
                    className="btn btn-signal"
                    aria-disabled={busy || stale || !!capProblem || undefined}
                    onClick={() => !busy && !stale && !capProblem && approve()}
                  >
                    {asking === "approve"
                      ? "Approving…"
                      : plan.approvedRevision !== null
                        ? "Approve the change"
                        : approvedCap
                          ? `Approve and start, capped at ${amountText(approvedCap.unit, approvedCap.amount)}`
                          : "Approve and start"}
                  </button>
                )}
                {capProblem && (
                  <span className="small state-blocked" role="alert">
                    {capProblem}
                  </span>
                )}
              </div>
            )
          )}
          {problem && (
            <span className="small state-blocked" role="alert">
              {problem}
            </span>
          )}
        </div>
      )}
      {ended && problem && (
        <div className="pc-notice-line" role="alert">
          <span>{problem}</span>
        </div>
      )}
      <span className="sr-only" role="status">
        {asking ? BUSY[asking] : ""}
      </span>
    </article>
  );
}

/** Whether `e` shows enough of what it watches to count as seen: half of
 *  it, or (taller than the window) half the window's height of it. */
const inView = (e: IntersectionObserverEntry): boolean =>
  e.isIntersecting && (e.intersectionRatio >= 0.5 || (!!e.rootBounds && e.intersectionRect.height >= e.rootBounds.height / 2));

/** What the card says while the hub answers, for those who can't see the
 *  button's own word change. */
const BUSY: Record<Exclude<Asking, null>, string> = {
  approve: "Approving…",
  turnDown: "Turning the change down…",
  continue: "Going on…",
  pause: "Pausing…",
  resume: "Resuming…",
  drop: "Dropping…",
  remove: "Removing…",
  save: "Saving…",
  engine: "Saving the engine…",
  model: "Saving the model…",
};

/** A ticket's folder, or that it is left for Desk to find. */
function FolderText({ folder }: { folder: string }) {
  const shown = folderShown(folder);
  return shown ? <span className="mono">{shown}</span> : <>{FOLDER_LEFT}</>;
}

/** A change of scope in full: what approving it would approve. */
function ChangeDetails({ changes, names }: { changes: PlanChanges; names: ReadonlyMap<string, string> }) {
  const machineName = useMachineName();
  const named = (ids: readonly string[]) => ids.map((id) => names.get(id) ?? "a ticket").join(", ");
  return (
    <ul className="pc-changes" aria-label="What approving it changes">
      {changes.goal && (
        <li>
          <span>
            Goal: “{changes.goal.from}” → “{changes.goal.to}”
          </span>
        </li>
      )}
      {changes.parallel && (
        <li>
          <span>
            At once: {changes.parallel.from ?? "the boss's limit"} → {changes.parallel.to ?? "the boss's limit"}
          </span>
        </li>
      )}
      {changes.budget && (
        <li>
          <span>
            Budget: {changes.budget.from ? budgetText(changes.budget.from) : "none of its own"} →{" "}
            {changes.budget.to ? budgetText(changes.budget.to) : "none of its own (the cap is taken off)"}
          </span>
        </li>
      )}
      {changes.order && (
        <li>
          <span>
            Order: {named(changes.order.from)} → {named(changes.order.to)}
          </span>
        </li>
      )}
      {changes.added.map((t) => (
        <li key={t.id}>
          <span>
            <b>Adds</b> {t.title} · {ENGINE_TITLE[t.engine]} in <FolderText folder={t.folder} />
            {t.view && <span className="mono"> · {t.view} view</span>}
          </span>
          <span className="small">{t.needs.length > 0 ? `Starts after ${named(t.needs)}` : "Starts at once, alongside the others ready"}</span>
          {t.body.trim() && <span className="pc-body">{t.body}</span>}
        </li>
      ))}
      {changes.removed.map((t) => (
        <li key={t.id}>
          <span>
            <b>Drops</b> {t.title}
          </span>
        </li>
      ))}
      {changes.changed.map((c) => (
        <li key={c.ticket.id}>
          <span>
            <b>Changes</b> {c.title ? `“${c.title.from}” → “${c.title.to}”` : c.ticket.title}
          </span>
          {c.engine && (
            <span className="small">
              Engine: {ENGINE_TITLE[c.engine.from]} → {ENGINE_TITLE[c.engine.to]}
            </span>
          )}
          {c.folder && (
            <span className="small">
              Folder: <FolderText folder={c.folder.from} /> → <FolderText folder={c.folder.to} />
            </span>
          )}
          {c.view && (
            <span className="small">
              View: {c.view.from ?? "the engine's own"} → {c.view.to ?? "the engine's own"}
            </span>
          )}
          {c.machine && (
            <span className="small">
              Runs on: {machineName(c.machine.from)} → {machineName(c.machine.to)}
            </span>
          )}
          {c.model && (
            <span className="small">
              Model: {modelTitle(c.ticket.engine, c.model.from)} → {modelTitle(c.ticket.engine, c.model.to)}
            </span>
          )}
          {c.needs && (
            <span className="small">
              {[
                c.needs.added.length ? `Now waits for ${named(c.needs.added)}` : null,
                c.needs.dropped.length ? `no longer waits for ${named(c.needs.dropped)}, so it may start alongside it` : null,
              ]
                .filter(Boolean)
                .join("; ")}
            </span>
          )}
          {c.body && (
            <span className="pc-body">
              <span className="small muted">What it starts with now:</span> {c.body.to || "(nothing)"}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

const STATE_WORD: Partial<Record<BossPlanTicket["state"], { word: string; look: string }>> = {
  doing: { word: "Doing", look: "state-working" },
  review: { word: "In review", look: "state-working" },
  done: { word: "Done", look: "state-done" },
  dropped: { word: "Dropped", look: "faint" },
};

interface TicketFactsProps {
  t: BossPlanTicket;
  /** Why it waits in To do for the person, as the plan's rules read it. */
  heldBack: string | null;
  all: readonly BossPlanTicket[];
  own: boolean;
  choices: EngineChoice[] | null;
  disabled: boolean;
  onEngine: (e: Engine) => void;
  onModel: (m: string | null) => void;
}

/** One ticket of a wave: its key and title, then its facts. */
function TicketRow(props: TicketFactsProps) {
  const { t } = props;
  return (
    <div className="pc-tk">
      {t.adopted ? <AdoptedKey t={t} /> : <span className="pc-key">{t.key ?? "·"}</span>}
      <span className="pc-t">{t.title}</span>
      <TicketFacts {...props} />
    </div>
  );
}

/** What a plan's ticket runs with and where it stands: its engine and
 *  model (pickers while the plan waits to be approved and it hasn't
 *  started), the machine it runs on when not this computer, its folder,
 *  what it needs, and what it starts with. */
function TicketFacts({ t, heldBack, all, own, choices, disabled, onEngine, onModel }: TicketFactsProps) {
  const machineName = useMachineName();
  const needs = t.needs.map((n) => all.find((x) => x.id === n)?.key).filter(Boolean);
  const state = STATE_WORD[t.state];
  const who = t.key ?? t.title;
  return (
    <>
      <span className="pc-tk-run">
        {t.machine && (
          <span className="chip pc-machine" title={`Runs on ${machineName(t.machine)}`}>
            {machineName(t.machine)}
          </span>
        )}
        {choices && t.engine ? (
          <>
            <EngineSelect value={t.engine} choices={choices} label={`Engine for ${who}`} disabled={disabled} onChange={onEngine} />
            <ModelSelect engine={t.engine} value={t.model ?? null} label={`Model for ${who}`} disabled={disabled} onChange={onModel} />
          </>
        ) : (
          t.engine && (
            <span className="chip">
              {ENGINE_TITLE[t.engine]}
              {t.model ? ` · ${modelTitle(t.engine, t.model)}` : ""}
            </span>
          )
        )}
      </span>
      <span className="pc-sub">
        {t.adopted && <TakenOn t={t} />}
        {t.folder !== null && <FolderText folder={t.folder} />}
        {needs.length > 0 && <span>· needs {needs.join(", ")}</span>}
        {own && <span>· own worktree</span>}
        {t.starting && <span className="state-working">· starting</span>}
        {t.held && <span className="state-blocked">· held: {t.held}</span>}
        {heldBack && (
          <span className="state-blocked" title="Move it to Backlog and back to To do, or start it, once what stopped it is fixed">
            · waits for you: {heldBack}
          </span>
        )}
        {state && <span className={state.look}>· {state.word}</span>}
      </span>
      {t.body.trim() && (
        <details className="pc-tk-body">
          <summary className="small muted">What it starts with</summary>
          <span className="pc-body">{t.body}</span>
        </details>
      )}
    </>
  );
}

const GROUP_TITLE: Record<GroupId, string> = { doing: "Doing", ready: "Ready", waiting: "Waiting", done: "Done" };

/** A plan's tickets in its board's Plans panel, grouped into Doing, Ready,
 *  Waiting and Done: each a line (its key, title and what it waits on)
 *  that opens it, and expands to its facts. With `hideDone`, Done is left
 *  out, and Show n done brings it back. */
function PlanTicketGroups({
  tickets,
  hideDone,
  onHideDone,
  factsOf,
}: {
  tickets: readonly BossPlanTicket[];
  hideDone: boolean;
  onHideDone: (on: boolean) => void;
  factsOf: (t: BossPlanTicket) => TicketFactsProps;
}) {
  const ids = useId();
  const groups = useMemo(() => planGroups(tickets), [tickets]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const finished = groups.find((g) => g.id === "done")?.rows ?? [];
  const dropped = finished.filter((r) => r.ticket.state === "dropped").length;
  const done = finished.length - dropped;
  const doneWords = [done > 0 ? `${done} done` : null, dropped > 0 ? `${dropped} dropped` : null].filter(Boolean).join(", ");
  const shown = groups.filter((g) => g.rows.length > 0 && !(hideDone && g.id === "done"));
  const toggle = (id: string) => setExpanded((was) => (was.has(id) ? new Set([...was].filter((x) => x !== id)) : new Set([...was, id])));
  // Show n done leaves with the done tickets' coming: focus goes to them.
  const showingDone = useRef(false);
  const doneHead = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!showingDone.current || hideDone) return;
    showingDone.current = false;
    doneHead.current?.focus();
  }, [hideDone]);
  return (
    <>
      {shown.map((g) => (
        <section key={g.id} className="pp-group" aria-labelledby={`${ids}-${g.id}`}>
          <h4 id={`${ids}-${g.id}`} ref={g.id === "done" ? doneHead : undefined} tabIndex={g.id === "done" ? -1 : undefined} className="pp-group-head">
            <i className={`pp-dot pp-dot-${g.id}`} aria-hidden="true" />
            {GROUP_TITLE[g.id]} · {g.id === "done" ? done : g.rows.length}
            {g.id === "done" && dropped > 0 && ` · ${dropped} dropped`}
          </h4>
          <ul className="pp-rows">
            {g.rows.map(({ ticket: t, why }) => {
              const open = expanded.has(t.id);
              const facts = `${ids}-${t.id}`;
              const name = t.key ?? t.title;
              return (
                <li key={t.id} className={`pp-tk pp-tk-${g.id}`}>
                  <button type="button" className="pp-tk-open" title={`Open ${name}`} onClick={() => openOnItsBoard(t)}>
                    <span className="pc-key">{t.key ?? "·"}</span>
                    <span className="pp-tk-title">
                      {t.title}
                      {why && <span className="pp-why"> · {why}</span>}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn-sm pp-tk-more"
                    aria-expanded={open}
                    aria-controls={open ? facts : undefined}
                    aria-label={`Details of ${name}`}
                    onClick={() => toggle(t.id)}
                  >
                    <span className={`grp-chevron ${open ? "open" : ""}`} aria-hidden="true">
                      <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8">
                        <path d="M3 2l4 3-4 3" />
                      </svg>
                    </span>
                  </button>
                  {open && (
                    <div id={facts} className="pp-tk-facts">
                      {t.adopted && <AdoptedKey t={t} />}
                      <TicketFacts {...factsOf(t)} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {groups.every((g) => g.rows.length === 0) && <p className="small muted pp-none">No tickets in this plan yet.</p>}
      {hideDone && finished.length > 0 && (
        <button
          type="button"
          className="link small pp-show-done"
          onClick={() => {
            showingDone.current = true;
            onHideDone(false);
          }}
        >
          Show {doneWords}
        </button>
      )}
    </>
  );
}

/** Opens a plan's ticket on its own board, the board shown if it's on
 *  another, with the plan it shows still shown there. */
const openOnItsBoard = (t: Pick<BossPlanTicket, "id" | "board">): void => {
  const board = useBoard.getState();
  if (shownBoard(board)?.id !== t.board) {
    const { plans, details } = usePlans.getState();
    board.show(t.board);
    if (plansOn(plans, t.board, details).some((p) => p.id === board.plan)) board.showPlan(board.plan);
  }
  board.openTicket(t.id);
  useDesk.getState().setView("board");
};

/** Where a ticket the plan took on is: its issue on Jira, Linear or GitHub
 *  when it's synced, else the ticket on its board. */
const adoptedLink = (t: Pick<BossPlanTicket, "external">): string | null => {
  const url = t.external?.url;
  return url && /^https:\/\//i.test(url) ? url : null;
};

/** The key of a ticket the plan took on from a board, as a link to it. */
function AdoptedKey({ t }: { t: BossPlanTicket }) {
  const url = adoptedLink(t);
  const key = t.key ?? t.external?.key ?? "·";
  const there = url && t.external ? `in ${SYSTEM_TITLE[t.external.system]}` : "on its board";
  return (
    <button
      type="button"
      className="link pc-key pc-key-link"
      title={`Open ${key} ${there}`}
      aria-label={`Open ${key} ${there}: ${t.title}`}
      onClick={() => {
        if (url) return void openUrl(url);
        openOnItsBoard(t);
      }}
    >
      {key}
    </button>
  );
}

/** That a ticket was taken on from a board as it was, not made by the plan. */
function TakenOn({ t }: { t: BossPlanTicket }) {
  const board = useBoard((s) => s.boards[t.board]?.name);
  const from = board
    ? /board$/i.test(board)
      ? `the ${board}`
      : `the ${board} board`
    : t.external
      ? SYSTEM_TITLE[t.external.system]
      : "the board";
  return (
    <span className="pc-adopted" title={`The plan took ${t.key ?? "it"} on from ${from} as it was`}>
      from {from}
    </span>
  );
}

/** A draft plan's defaults, for every ticket at once: where it runs, its
 *  engine and its model. Each is what most tickets have; a ticket set
 *  otherwise (on its own line, or in Edit) keeps its own. */
function PlanDefaults({
  tickets,
  choices,
  disabled,
  placing,
  onChange,
}: {
  tickets: readonly DraftTicket[];
  choices: EngineChoice[];
  disabled: boolean;
  placing: boolean;
  onChange: (key: "machine" | "engine" | "model", to: string | null) => void;
}) {
  const machine = defaultOf(tickets, "machine");
  const engine = (defaultOf(tickets, "engine") ?? "claude") as Engine;
  const model = defaultOf(tickets, "model");
  const own = tickets.filter((t) => (t.machine ?? null) !== machine || (t.engine ?? "claude") !== engine || (t.model ?? null) !== model).length;
  // (A ticket on another engine has its own model: it counts once, as set otherwise.)
  return (
    <div className="pc-defaults" role="group" aria-label="Every ticket">
      <span className="pc-defaults-head">
        <span className="pc-wave-label pc-defaults-label">Every ticket</span>
        <span className="small muted">
          A draft: nothing runs until you approve it.
          {own > 0 ? (own === 1 ? " One ticket is set otherwise, and keeps its own." : ` ${own} tickets are set otherwise, and keep their own.`) : ""}
        </span>
      </span>
      <RunOn value={machine ?? LOCAL} label="Every ticket runs on" disabled={disabled} onChange={(m) => onChange("machine", m === LOCAL ? null : m)} />
      <span className="pc-defaults-row">
        <label className="field">
          <span className="ov-label muted">Engine</span>
          <EngineSelect value={engine} choices={choices} label="Every ticket's engine" disabled={disabled} onChange={(e) => onChange("engine", e)} />
        </label>
        <label className="field">
          <span className="ov-label muted">Model</span>
          <ModelSelect engine={engine} value={model} label="Every ticket's model" disabled={disabled} onChange={(m) => onChange("model", m)} />
        </label>
        {placing && <span className="small muted">Finding each folder there…</span>}
      </span>
    </div>
  );
}

/** The plan's tickets to change in place: each one's title, engine,
 *  model, where it runs (this computer or a machine, and its folder there)
 *  and needs; tickets added and taken out. Saved as a new revision. */
function PlanEditor({
  draft,
  choices,
  lockedIds,
  busy,
  onChange,
  onCancel,
  onSave,
}: {
  draft: DraftTicket[];
  choices: EngineChoice[];
  /** Tickets that have started: where they run stays. */
  lockedIds: ReadonlySet<string>;
  busy: boolean;
  onChange: (d: DraftTicket[]) => void;
  onCancel: () => void;
  onSave: (d: DraftTicket[]) => void;
}) {
  const put = (i: number, t: Partial<DraftTicket>) => onChange(draft.map((x, j) => (j === i ? { ...x, ...t } : x)));
  // The draft as it is now, for a folder found after the person moved on.
  const latest = useRef(draft);
  latest.current = draft;
  const machineName = useMachineName();
  // Another machine: the ticket's folder there, found under its home when
  // it can be, else left for the person to say.
  const moveTo = (i: number, machine: string | null) => {
    const was = draft[i]!;
    const moved = { ...was, machine, folder: "" };
    onChange(draft.map((x, j) => (j === i ? moved : x)));
    // Filled in only while that ticket is as it was left: not edited,
    // removed or moved since.
    void folderOn(was.folder, machine).then((folder) => {
      const now = latest.current;
      const at = now.indexOf(moved);
      if (folder && at >= 0) onChange(now.map((x, j) => (j === at ? { ...x, folder } : x)));
    });
  };
  // On a machine a folder is that machine's absolute path.
  const placed = (t: DraftTicket) => !!t.folder.trim() && (!t.machine || /^([\\/]|[A-Za-z]:[\\/])/.test(t.folder.trim()));
  const firstEngine = draft.find((t) => t.engine)?.engine ?? "claude";
  const firstFolder = draft[draft.length - 1]?.folder ?? "";
  // A ticket added starts in the folder of the one before it.
  const [defaultFolder, setDefault] = useState("");
  const ok = draft.length > 0 && draft.every((t) => t.title.trim() && placed(t));
  const label = (i: number) => `ticket ${i + 1}`;
  return (
    <form
      className="pc-edit"
      aria-label="Edit the plan"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) onSave(draft.map((t) => ({ ...t, title: t.title.trim(), folder: t.folder.trim() })));
      }}
    >
      <ol className="pc-edit-list">
        {draft.map((t, i) => {
          const locked = !!t.id && lockedIds.has(t.id);
          const may = needChoices(draft, i);
          return (
            <li key={t.id ?? `new-${i}`} className="pc-edit-row">
              <span className="pc-edit-line">
                <input className="pc-edit-title" aria-label={`Title of ${label(i)}`} value={t.title} onChange={(e) => put(i, { title: e.target.value })} required />
                <EngineSelect value={t.engine ?? firstEngine} choices={choices} label={`Engine of ${label(i)}`} disabled={locked} onChange={(engine) => put(i, { engine, model: modelOn(engine, t.model) })} />
                <button type="button" className="btn btn-ghost btn-sm" aria-label={`Remove ${label(i)}`} onClick={() => onChange(withoutTicket(draft, i))}>
                  Remove
                </button>
              </span>
              {!locked && (
                <span className="pc-edit-where">
                  <RunOn value={t.machine ?? LOCAL} label={`Where ${label(i)} runs`} onChange={(m) => moveTo(i, m === LOCAL ? null : m)} />
                  <label className="field">
                    <span className="ov-label muted">Model</span>
                    <ModelSelect engine={t.engine ?? firstEngine} value={t.model ?? null} label={`Model of ${label(i)}`} onChange={(model) => put(i, { model })} />
                  </label>
                </span>
              )}
              {!locked && (
                <>
                  <input
                    className="pc-edit-folder mono"
                    aria-label={`Folder of ${label(i)}`}
                    value={t.folder}
                    placeholder={t.machine ? `A folder on ${machineName(t.machine)}, like /home/you/repo` : "/path/to/repo"}
                    onChange={(e) => put(i, { folder: e.target.value })}
                    required
                  />
                  {t.machine && t.folder.trim() && !placed(t) && (
                    <span className="small state-blocked">On {machineName(t.machine)}, say the folder's whole path, from /.</span>
                  )}
                  {t.folder && t.folder === defaultFolder && (
                    <span className="pc-edit-default">The folder of the ticket above, as a start: change it if this one works elsewhere.</span>
                  )}
                </>
              )}
              {draft.length > 1 && (
                <span className="pc-edit-needs" role="group" aria-label={`What ${label(i)} needs first`}>
                  <span className="small muted">Needs</span>
                  {draft.map((other, j) =>
                    j === i ? null : (
                      <button
                        key={other.id ?? `new-${j}`}
                        type="button"
                        className="chip-btn"
                        aria-pressed={t.needs.includes(j)}
                        disabled={!t.needs.includes(j) && !may.includes(j)}
                        onClick={() => put(i, { needs: t.needs.includes(j) ? t.needs.filter((n) => n !== j) : [...t.needs, j] })}
                      >
                        {other.title.trim() || label(j)}
                      </button>
                    ),
                  )}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      <span className="pc-actions">
        <button type="button" className="btn btn-ghost" onClick={() => {
            setDefault(firstFolder);
            const last = draft[draft.length - 1];
            onChange([...draft, { title: "", engine: firstEngine, folder: firstFolder, machine: last?.machine ?? null, model: last?.engine === firstEngine ? (last.model ?? null) : null, needs: [] }]);
          }}>
          Add a ticket
        </button>
        <span className="pc-note" />
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn btn-signal" disabled={busy || !ok}>
          {busy ? "Saving…" : "Save"}
        </button>
      </span>
    </form>
  );
}
