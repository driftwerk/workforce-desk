import { useEffect, useId, useMemo, useState } from "react";
import { useChat } from "../chat/store";
import { agentKey, type Agent } from "../chat/types";
import { useSettings } from "../settings/store";
import "../styles/alarms.css";
import { Confirm } from "../ui/Confirm";
import { CloseButton, Dialog } from "../ui/Dialog";
import { plainError } from "../ui/plainError";
import { Segmented } from "../ui/Segmented";
import { ringing, settle, type AgentAlarm, type AlarmSettings } from "./alarm";
import {
  blankDraft,
  bodyOf,
  createReminder,
  deleteReminder,
  draftOf,
  EARLY,
  editReminder,
  hubAlarm,
  listJobs,
  localZone,
  problemOf,
  REPEATS,
  ROWS,
  spokenAloud,
  valueLabel,
  type Draft,
  type JobChoice,
  type ReminderWire,
  type Row,
} from "./reminders";
import { raise } from "./store";

/** One setting: the agent's value, or this reminder's own in its place. */
function Override({
  row,
  agent,
  name,
  own,
  onChange,
}: {
  row: Row;
  agent: AlarmSettings;
  name: string;
  own: AgentAlarm;
  onChange: (own: AgentAlarm) => void;
}) {
  const id = useId();
  const options = row.options(name);
  const mine = own[row.key] !== undefined;
  const set = (value: unknown) => onChange({ ...own, [row.key]: value });
  const drop = () => {
    const { [row.key]: _dropped, ...rest } = own;
    onChange(rest);
  };
  return (
    <div className="reminder-ov" role="group" aria-labelledby={id}>
      <span id={id} className="muted">
        {row.label}
      </span>
      {mine ? (
        <select
          aria-label={`${row.label}, for this reminder`}
          value={String(own[row.key])}
          onChange={(e) => set(options.find(([v]) => String(v) === e.target.value)?.[0])}
        >
          {options.map(([v, label]) => (
            <option key={String(v)} value={String(v)}>
              {label}
            </option>
          ))}
        </select>
      ) : (
        <span className="reminder-ov-val">{valueLabel(row, agent[row.key], name)}</span>
      )}
      <span className={`chip ${mine ? "reminder-chip-own" : "reminder-chip-agent"}`}>{mine ? "Just this one" : `${name}’s`}</span>
      <button
        type="button"
        className="link small"
        onClick={() => (mine ? drop() : set(options.find(([v]) => v !== agent[row.key])?.[0] ?? options[0]?.[0]))}
      >
        {mine ? `Use ${name}’s` : "Change"}
      </button>
    </div>
  );
}

/** Make or edit one of the person's reminders with an agent, and how it
 *  gets their attention where it differs from the agent's own way; delete
 *  one being edited. */
export function ReminderForm({
  agent: first,
  editing,
  onClose,
  onSaved,
}: {
  agent: Agent;
  /** The reminder being edited; none makes a new one. */
  editing?: ReminderWire;
  onClose: () => void;
  /** After a save or a delete, with the agents whose reminders changed. */
  onSaved: (changed: Agent[]) => void;
}) {
  const roster = useChat((s) => s.roster);
  const hubs = useChat((s) => s.hubs);
  const [pickedKey, setPickedKey] = useState(agentKey(first));
  const agents = useMemo(() => (roster.some((a) => agentKey(a) === agentKey(first)) ? roster : [first, ...roster]), [roster, first]);
  const agent = agents.find((a) => agentKey(a) === pickedKey) ?? first;
  const key = agentKey(agent);
  const hub = hubs.find((h) => h.id === agent.hubId);
  const agentOwn = useSettings((s) => s.agentAlarms[key]);
  const theirs = settle(agentOwn ?? {});
  const [draft, setDraft] = useState<Draft>(() => (editing ? draftOf(editing, new Date()) : blankDraft(new Date())));
  const [jobs, setJobs] = useState<JobChoice[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const ids = useId();
  const name = agent.name;
  const change = (patch: Partial<Draft>) => {
    setProblem(null);
    setDraft((d) => ({ ...d, ...patch }));
  };
  const following = draft.repeat === "after_job";

  useEffect(() => {
    if (!following || !hub) return;
    let live = true;
    setJobs(null);
    listJobs(hub).then(
      (all) => live && setJobs(all),
      (e: unknown) => {
        if (!live) return;
        setJobs([]);
        setProblem(`Couldn’t list the scheduled jobs: ${plainError(e)}`);
      },
    );
    return () => {
      live = false;
    };
  }, [following, hub]);

  const sound = draft.own.sound ?? theirs.sound;
  const ownCount = Object.keys(draft.own).length + (draft.words.trim() ? 1 : 0);

  const tryIt = () => {
    const now = Date.now();
    const title = draft.title.trim() || "A test reminder";
    const r = ringing(
      { [key]: { ...agentOwn, ring: true } },
      {
        id: `try:${key}:${now}`,
        kind: "reminder",
        agent: name,
        agentKey: key,
        text: `\u{1f514} Reminder: ${title}${draft.note.trim() ? `\n${draft.note.trim()}` : ""}`,
        alarm: { name: title, ...hubAlarm(draft.own, draft.words) },
      },
      now,
    );
    if (r) raise({ ...r, trial: true });
  };

  const save = async () => {
    const why = problemOf(draft, new Date());
    if (why) return setProblem(why);
    if (!hub) return setProblem(`Desk can’t reach ${name}’s engine just now.`);
    setBusy(true);
    try {
      const body = bodyOf(draft, localZone());
      const moved = editing && agentKey(agent) !== agentKey(first);
      if (editing && !moved) await editReminder(hub, agent.id, editing.id, body);
      else await createReminder(hub, agent.id, body);
      if (editing && moved) {
        const was = hubs.find((h) => h.id === first.hubId);
        if (was) await deleteReminder(was, first.id, editing.id);
      }
      onSaved(moved ? [first, agent] : [agent]);
    } catch (e) {
      setProblem(plainError(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const was = hubs.find((h) => h.id === first.hubId);
    if (!editing || !was) return;
    await deleteReminder(was, first.id, editing.id);
    onSaved([first]);
  };

  if (deleting && editing)
    return (
      <Confirm
        title={`Delete “${draft.title || editing.name}”?`}
        action="Delete"
        onConfirm={remove}
        onClose={() => setDeleting(false)}
      >
        <p>It won’t go off again.</p>
      </Confirm>
    );

  return (
    <Dialog
      wide
      onClose={onClose}
      title={(id) => (
        <header className="dialog-head">
          <span className="dialog-title">
            <h1 id={id} className="display-lg">
              {editing ? "Edit reminder" : "New reminder"}
            </h1>
          </span>
          {editing && (
            <button type="button" className="btn btn-ghost reminder-delete" onClick={() => setDeleting(true)}>
              Delete
            </button>
          )}
          <CloseButton onClose={onClose} />
        </header>
      )}
    >
      <div className="dialog-body dialog-scroll reminder-form">
        <div className="set-group">
          <label className="set-label" htmlFor={`${ids}-agent`}>
            Whose reminder
          </label>
          <select id={`${ids}-agent`} value={key} onChange={(e) => setPickedKey(e.target.value)}>
            {agents.map((a) => {
              const h = hubs.find((x) => x.id === a.hubId);
              return (
                <option key={agentKey(a)} value={agentKey(a)}>
                  {h && !h.local ? `${a.name} · ${h.label}` : a.name}
                </option>
              );
            })}
          </select>
          <span className="small faint">It starts from {name}’s reminder settings. Anything below can be changed for this one reminder only.</span>
        </div>
        <div className="set-group">
          <label className="set-label" htmlFor={`${ids}-title`}>
            Title
          </label>
          <input id={`${ids}-title`} type="text" data-autofocus value={draft.title} onChange={(e) => change({ title: e.target.value })} />
        </div>
        <div className="set-group">
          <label className="set-label" htmlFor={`${ids}-note`}>
            Note
          </label>
          <textarea id={`${ids}-note`} rows={2} value={draft.note} onChange={(e) => change({ note: e.target.value })} />
        </div>
        {!following && (
          <div className="reminder-when">
            <div className="set-group">
              <label className="set-label" htmlFor={`${ids}-date`}>
                Starts
              </label>
              <input id={`${ids}-date`} type="date" value={draft.date} onChange={(e) => change({ date: e.target.value })} />
            </div>
            <div className="set-group">
              <label className="set-label" htmlFor={`${ids}-time`}>
                At
              </label>
              <input id={`${ids}-time`} type="time" value={draft.time} onChange={(e) => change({ time: e.target.value })} />
            </div>
            <div className="set-group">
              <label className="set-label" htmlFor={`${ids}-early`}>
                Go off
              </label>
              <select id={`${ids}-early`} value={draft.early} onChange={(e) => change({ early: Number(e.target.value) })}>
                {EARLY.map(([m, label]) => (
                  <option key={m} value={m}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
        <Segmented label="Repeats" options={REPEATS} value={draft.repeat} onPick={(repeat) => change({ repeat })} />
        {following && (
          <div className="set-group">
            <label className="set-label" htmlFor={`${ids}-job`}>
              When this scheduled job finishes
            </label>
            <select id={`${ids}-job`} value={draft.job} disabled={jobs === null} onChange={(e) => change({ job: e.target.value })}>
              <option value="">{jobs === null ? "Finding your scheduled jobs…" : jobs.length ? "Pick a job" : "No scheduled jobs yet"}</option>
              {(jobs ?? []).map((j) => (
                <option key={j.id} value={j.id}>
                  {j.name}
                </option>
              ))}
            </select>
            <span className="small faint">It goes off each time the job’s run ends.</span>
          </div>
        )}
        <section className="reminder-attention" aria-labelledby={`${ids}-attention`}>
          <h2 id={`${ids}-attention`} className="set-label">
            How it gets your attention
          </h2>
          <p className="small faint">
            {ownCount
              ? `${ownCount} setting${ownCount > 1 ? "s" : ""} changed for this reminder. The rest follow ${name}’s settings.`
              : `Follows ${name}’s reminder settings.`}
          </p>
          {ROWS.map((row) => (
            <Override key={row.key} row={row} agent={theirs} name={name} own={draft.own} onChange={(own) => change({ own })} />
          ))}
          {spokenAloud(sound) && (
            <div className="set-group">
              <label className="set-label" htmlFor={`${ids}-words`}>
                What {name} says {draft.words.trim() && <span className="chip reminder-chip-own">Just this one</span>}
              </label>
              <input
                id={`${ids}-words`}
                type="text"
                value={draft.words}
                placeholder={draft.title.trim() || `What ${name} says when it goes off`}
                onChange={(e) => change({ words: e.target.value })}
              />
              <span className="small faint">Written for listening: ticket keys, links and times are said the way a person would say them.</span>
            </div>
          )}
        </section>
        {problem && (
          <p role="alert" className="small reminder-problem">
            {problem}
          </p>
        )}
      </div>
      <footer className="dialog-foot">
        <button type="button" className="btn btn-signal-outline" onClick={tryIt}>
          ▶︎ Try it
        </button>
        <span className="dialog-foot-note" />
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn btn-signal" disabled={busy} onClick={() => void save()}>
          {busy ? "Saving…" : "Save"}
        </button>
      </footer>
    </Dialog>
  );
}
