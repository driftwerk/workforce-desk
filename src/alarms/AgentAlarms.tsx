import { agentKey, type Agent } from "../chat/types";
import { useDesk } from "../hub/store";
import { setAgentAlarm, useSettings } from "../settings/store";
import "../styles/alarms.css";
import { SwitchRow } from "../ui/SwitchRow";
import {
  BUILT_IN,
  MAX_REPEAT_MINUTES,
  MAX_SNOOZE_MINUTES,
  MAX_SNOOZES,
  POSITION_LABEL,
  POSITIONS,
  ringing,
  settle,
  SOUND_LABEL,
  SOUNDS,
  TONE_LABEL,
  TONES,
  type AgentAlarm,
  type AlarmSettings,
} from "./alarm";
import { raise } from "./store";

type Numbered = "repeatMinutes" | "snoozeMinutes" | "snoozes";

const NUMBERS: { field: Numbered; label: string; least: number; most: number; sub: string }[] = [
  { field: "repeatMinutes", label: "Keeps sounding for (minutes)", least: 0, most: MAX_REPEAT_MINUTES, sub: "0 sounds it once." },
  { field: "snoozeMinutes", label: "Snooze puts it off for (minutes)", least: 1, most: MAX_SNOOZE_MINUTES, sub: "" },
  { field: "snoozes", label: "Snoozes allowed", least: 0, most: MAX_SNOOZES, sub: "Then it can only be dismissed." },
];

const NOTHING_OWN: AgentAlarm = Object.fromEntries(Object.keys(BUILT_IN).map((k) => [k, undefined]));

/** Rings an alarm of `agent`'s now, as one of their reminders would. */
const tryAlarm = (agent: Agent, own: AgentAlarm) => {
  const key = agentKey(agent);
  const now = Date.now();
  const r = ringing(
    { [key]: own },
    { id: `try:${key}:${now}`, kind: "reminder", agent: agent.name, agentKey: key, text: `This is how ${agent.name}’s reminders ring.`, alarm: { name: "try" } },
    now,
  );
  if (r) raise(r);
};

function Choice<T extends string>({ label, value, all, names, onPick }: { label: string; value: T; all: readonly T[]; names: Record<T, string>; onPick: (v: T) => void }) {
  return (
    <label className="field">
      <span>{label}</span>
      <select value={value} onChange={(e) => onPick(e.target.value as T)}>
        {all.map((v) => (
          <option key={v} value={v}>
            {names[v]}
          </option>
        ))}
      </select>
    </label>
  );
}

/** How `agent`'s reminders and scheduled jobs ring in Desk: whatever is
 *  left as it comes rings Desk's own way, and a reminder or job they set
 *  may ring its own. */
export function AgentAlarms({ agent }: { agent: Agent }) {
  const key = agentKey(agent);
  const own = useSettings((s) => s.agentAlarms[key]) ?? {};
  const detached = useDesk((s) => s.detached);
  if (detached) return null;
  const now: AlarmSettings = settle(own);
  const change = (patch: AgentAlarm) => setAgentAlarm(key, patch);
  return (
    <section id="alarms" className="agent-section" aria-labelledby="alarms-head">
      <h2 id="alarms-head">Reminders and alarms</h2>
      <SwitchRow
        label="Ring for their reminders and scheduled jobs"
        sub={`A popup with Snooze and Dismiss, and a sound, when one of ${agent.name}’s fires. Any one reminder or job can ring its own way: ask ${agent.name} when you set it.`}
        on={now.ring}
        onChange={(ring) => change({ ring })}
      />
      {now.ring && (
        <div className="agent-alarm-fields">
          <Choice label="Where the popup shows" value={now.position} all={POSITIONS} names={POSITION_LABEL} onPick={(position) => change({ position })} />
          <Choice label="What you hear" value={now.sound} all={SOUNDS} names={SOUND_LABEL} onPick={(sound) => change({ sound })} />
          {(now.sound === "tone" || now.sound === "tone_then_voice") && (
            <Choice label="Alarm tone" value={now.tone} all={TONES} names={TONE_LABEL} onPick={(tone) => change({ tone })} />
          )}
          {NUMBERS.map(({ field, label, least, most, sub }) => (
            <label key={field} className="field">
              <span>{label}</span>
              <input
                type="number"
                min={least}
                max={most}
                step={1}
                value={now[field]}
                onChange={(e) => {
                  const n = e.target.valueAsNumber;
                  if (Number.isInteger(n) && n >= least && n <= most) change({ [field]: n });
                }}
              />
              {sub && <span className="small faint">{sub}</span>}
            </label>
          ))}
          <span className="field-row">
            <button type="button" className="btn" onClick={() => tryAlarm(agent, own)}>
              Try it
            </button>
            {Object.keys(own).length > 0 && (
              <button type="button" className="link small" onClick={() => change(NOTHING_OWN)}>
                Ring as Desk does
              </button>
            )}
          </span>
        </div>
      )}
    </section>
  );
}
