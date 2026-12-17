import { useCallback, useEffect, useRef, useState } from "react";
import { useChat } from "../chat/store";
import { agentKey, type Agent } from "../chat/types";
import { ReminderForm } from "./ReminderForm";
import { listJobs, listReminders, whenLabel, type JobChoice, type ReminderWire } from "./reminders";
import { SnoozedRows, useSnoozed } from "./Snoozed";

/** Your reminders with `agent`, soonest first: a new one made, and each
 *  opened to edit or delete, in the reminder form. */
export function AgentReminders({ agent }: { agent: Agent }) {
  const hub = useChat((s) => s.hubs.find((h) => h.id === agent.hubId));
  const [list, setList] = useState<ReminderWire[] | null>(null);
  const [jobs, setJobs] = useState<JobChoice[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<{ editing?: ReminderWire } | null>(null);
  const asked = useRef(0);
  const snoozed = useSnoozed(agentKey(agent));

  const read = useCallback(() => {
    if (!hub) return;
    const n = ++asked.current;
    listReminders(hub, agent.id).then(
      (all) => {
        if (n !== asked.current) return;
        setList(all);
        setProblem(null);
        // Only to name the job each follower waits on.
        if (all.some((r) => r.reminder?.repeat.kind === "after_job"))
          listJobs(hub).then(
            (js) => n === asked.current && setJobs(js),
            () => undefined,
          );
      },
      (e: unknown) => {
        if (n !== asked.current) return;
        setList([]);
        setProblem(`Couldn’t read ${agent.name}’s reminders: ${e instanceof Error ? e.message : String(e)}`);
      },
    );
  }, [hub, agent.id, agent.name]);

  useEffect(() => {
    read();
    return () => {
      asked.current++;
    };
  }, [read]);

  // An agent whose engine Desk doesn't hold keeps no reminders it can show.
  if (!hub) return null;
  return (
    <div className="set-group alarm-wide reminder-list">
      <div className="field-row">
        <span className="set-label">Your reminders with {agent.name}</span>
        <button type="button" className="btn btn-sm" onClick={() => setOpen({})}>
          New reminder
        </button>
      </div>
      {snoozed.length > 0 && (
        <>
          <span className="small muted">Snoozed</span>
          <SnoozedRows list={snoozed} />
        </>
      )}
      {list === null ? (
        <span className="small faint">Reading them…</span>
      ) : list.length === 0 ? (
        <span className="small faint">{problem ?? "None yet."}</span>
      ) : (
        <ul className="reminder-rows">
          {list.map((r) => (
            <li key={r.id}>
              <button type="button" className="reminder-row" data-done={!r.enabled || undefined} onClick={() => setOpen({ editing: r })}>
                <b>{(r.message ?? r.name).split("\n")[0]}</b>
                <span className="small faint">{whenLabel(r, jobs)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && (
        <ReminderForm
          agent={agent}
          editing={open.editing}
          onClose={() => setOpen(null)}
          onSaved={(changed) => {
            setOpen(null);
            if (changed.some((a) => agentKey(a) === agentKey(agent))) read();
          }}
        />
      )}
    </div>
  );
}
