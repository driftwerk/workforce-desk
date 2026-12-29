import { useRef } from "react";
import { agentKey, type Agent } from "../chat/types";
import { useDesk } from "../hub/store";
import { setAgentAlarm, useSettings } from "../settings/store";
import "../styles/alarms.css";
import "../styles/settings.css";
import { Segmented } from "../ui/Segmented";
import { SwitchRow } from "../ui/SwitchRow";
import { dmOf, useLevel } from "../unread/prefs";
import {
  BUILT_IN,
  minutesLabel,
  POSITION_LABEL,
  POSITIONS,
  ringing,
  SAYS,
  SAYS_LABEL,
  SCREEN_LABEL,
  SCREENS,
  settle,
  SIZE_LABEL,
  SIZES,
  soundLabel,
  SOUNDS,
  TONE_LABEL,
  TONES,
  type AgentAlarm,
  type AlarmPosition,
  type AlarmSettings,
} from "./alarm";
import { AgentReminders } from "./AgentReminders";
import { playTone } from "./ring";
import { AgentSnoozed } from "./Snoozed";
import { raise } from "./store";

/** The most snoozes the stepper offers. */
export const MOST_SNOOZES = 9;

const RINGS: readonly [string, string][] = [
  ["1", "1 min"],
  ["2", "2 min"],
  ["5", "5 min"],
  ["10", "10 min"],
  ["0", "Once"],
];
const SNOOZE_FOR: readonly [string, string][] = ["5", "10", "15", "30"].map((m) => [m, `${m} min`]);

/** Where each spot stands on the little screen, in its thirds. */
const SPOT: Record<AlarmPosition, [column: number, row: number]> = {
  top_left: [0, 0],
  top: [1, 0],
  top_right: [2, 0],
  center: [1, 1],
  bottom_left: [0, 2],
  bottom: [1, 2],
  bottom_right: [2, 2],
};

const NOTHING_OWN: AgentAlarm = Object.fromEntries(Object.keys(BUILT_IN).map((k) => [k, undefined]));

/** Pops up a test reminder of `agent`'s now, as one of theirs would ring:
 *  its snooze lasts seconds. */
const tryAlarm = (agent: Agent, own: AgentAlarm) => {
  const key = agentKey(agent);
  const now = Date.now();
  const r = ringing(
    { [key]: { ...own, ring: true } },
    {
      id: `try:${key}:${now}`,
      kind: "reminder",
      agent: agent.name,
      agentKey: key,
      text: `\u{1f514} Reminder: A test reminder\nThis is how ${agent.name}’s reminders get your attention.`,
      alarm: { name: "test" },
    },
    now,
  );
  if (r) raise({ ...r, trial: true });
};

/** What happens, snooze by snooze, as `now` rings. */
export const playsOut = (now: Pick<AlarmSettings, "snoozes" | "snoozeMinutes">): { when: string; what: string; last: boolean }[] => {
  const n = now.snoozes;
  const backs = Array.from({ length: Math.min(n, 4) }, (_, i) => i + 1).map((i) => ({
    when: `+${minutesLabel(i * now.snoozeMinutes)}`,
    what: i === n ? "Back · no snoozes left, Dismiss only" : `Back · ${n - i} left`,
    last: i === n,
  }));
  const first = { when: "When it fires", what: n ? `Pops up · ${n} snooze${n === 1 ? "" : "s"} left` : "Pops up", last: false };
  return n ? [first, ...backs] : [first, { when: "", what: "No Snooze button: Dismiss only", last: true }];
};

export function Spots({ value, onPick }: { value: AlarmPosition; onPick: (p: AlarmPosition) => void }) {
  return (
    <div className="set-group">
      <span className="set-label">Where it pops up</span>
      <div className="alarm-spots" role="radiogroup" aria-label="Where it pops up">
        {POSITIONS.map((p) => (
          <button
            key={p}
            type="button"
            role="radio"
            className="alarm-spot"
            aria-checked={p === value}
            aria-label={POSITION_LABEL[p]}
            title={POSITION_LABEL[p]}
            style={{ gridColumn: SPOT[p][0] + 1, gridRow: SPOT[p][1] + 1 }}
            onClick={() => onPick(p)}
          />
        ))}
      </div>
      <span className="small faint">{POSITION_LABEL[value]}. Click a spot to move it.</span>
    </div>
  );
}

export function Tones({ agent, value, onPick }: { agent: string; value: AlarmSettings["tone"]; onPick: (t: AlarmSettings["tone"]) => void }) {
  return (
    <div className="set-group">
      <span className="set-label">{agent}’s alarm sound</span>
      <div className="alarm-tones" role="radiogroup" aria-label={`${agent}’s alarm sound`}>
        {TONES.map((t) => (
          <span key={t} className="alarm-tone" data-on={t === value}>
            <button type="button" className="alarm-tone-play" aria-label={`Play ${TONE_LABEL[t].name}`} onClick={() => void playTone(t)}>
              ▶︎
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={t === value}
              aria-label={`${TONE_LABEL[t].name}: ${TONE_LABEL[t].about}`}
              className="alarm-tone-pick"
              onClick={() => {
                onPick(t);
                void playTone(t);
              }}
            >
              <b>{TONE_LABEL[t].name}</b>
              <span className="tiny faint">{TONE_LABEL[t].about}</span>
            </button>
          </span>
        ))}
      </div>
    </div>
  );
}

/** A choice that is on or off, with a word on what it is for (`hint`). */
export function Check({ label, hint, on, onChange }: { label: string; hint?: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="check small">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
      {label}
      {hint && <span className="tiny faint">· {hint}</span>}
    </label>
  );
}

/** How `agent`'s reminders and scheduled jobs get your attention in Desk:
 *  whatever is left as it comes rings Desk's own way, and any one reminder
 *  or job may ring its own. */
export function AgentAlarms({ agent }: { agent: Agent }) {
  const key = agentKey(agent);
  const own = useSettings((s) => s.agentAlarms[key]) ?? {};
  const off = useLevel(dmOf(key)) === "off";
  const detached = useDesk((s) => s.detached);
  const head = useRef<HTMLHeadingElement>(null);
  if (detached) return null;
  const now = settle(own);
  const change = (patch: AgentAlarm) => setAgentAlarm(key, patch);
  const name = agent.name;
  const hearsTone = now.sound === "tone" || now.sound === "tone_then_voice";
  const hearsVoice = now.sound === "voice" || now.sound === "tone_then_voice";
  return (
    <section id="alarms" className="agent-section" aria-labelledby="alarms-head">
      <h2 id="alarms-head" ref={head} tabIndex={-1}>
        Reminders
      </h2>
      <p className="small faint">How {name}’s reminders and scheduled jobs get your attention. A single reminder can still change any of this for itself.</p>
      <SwitchRow
        label={`Pop up ${name}’s reminders`}
        sub={now.ring ? (off ? `On for reminders. ${name}’s notifications are off, so its job results don’t pop up.` : "On. They pop up on screen with the sound below.") : `Off. ${name}’s reminders and job results arrive in their conversation, with no popup or sound.`}
        on={now.ring}
        onChange={(ring) => change({ ring })}
      />
      {now.ring && (
        <div className="agent-alarm-fields">
          <Spots value={now.position} onPick={(position) => change({ position })} />
          <Segmented label="Size" options={SIZES.map((s) => [s, SIZE_LABEL[s]])} value={now.size} onPick={(size) => change({ size })} />
          <div className="set-group">
            <label className="set-label" htmlFor={`${key}-screen`}>
              On which screen
            </label>
            <select id={`${key}-screen`} value={now.screen} onChange={(e) => change({ screen: SCREENS.find((s) => s === e.target.value) })}>
              {SCREENS.map((s) => (
                <option key={s} value={s}>
                  {SCREEN_LABEL[s]}
                </option>
              ))}
            </select>
            <Check label="Show over full-screen apps" on={now.overFullScreen} onChange={(overFullScreen) => change({ overFullScreen })} />
          </div>
          <Segmented label="What you hear" options={SOUNDS.map((s) => [s, soundLabel(s, name)])} value={now.sound} onPick={(sound) => change({ sound })} />
          {hearsTone && <Tones agent={name} value={now.tone} onPick={(tone) => change({ tone })} />}
          {hearsVoice && (
            <div className="set-group">
              <label className="set-label" htmlFor={`${key}-says`}>
                What {name} says
              </label>
              <select id={`${key}-says`} value={now.says} onChange={(e) => change({ says: SAYS.find((s) => s === e.target.value) })}>
                {SAYS.map((s) => (
                  <option key={s} value={s}>
                    {SAYS_LABEL[s]}
                  </option>
                ))}
              </select>
              <span className="small faint">In {name}’s own voice, written for listening.</span>
            </div>
          )}
          <div className="set-group">
            <Segmented label="Keep ringing for" options={RINGS} value={String(now.repeatMinutes)} onPick={(m) => change({ repeatMinutes: Number(m) })} />
            <span className="small faint">Then it goes quiet. The popup stays until you answer it.</span>
            {now.repeatMinutes > 0 && <Check label="Start soft and get louder" on={now.louder} onChange={(louder) => change({ louder })} />}
          </div>
          <Segmented label="Snooze for" options={SNOOZE_FOR} value={String(now.snoozeMinutes)} onPick={(m) => change({ snoozeMinutes: Number(m) })} />
          <div className="set-group">
            <span className="set-label" id={`${key}-snoozes`}>
              Snoozes allowed
            </span>
            <span className="alarm-stepper" role="group" aria-labelledby={`${key}-snoozes`}>
              <button type="button" className="btn" aria-label="Fewer snoozes" disabled={now.snoozes <= 0} onClick={() => change({ snoozes: now.snoozes - 1 })}>
                −
              </button>
              <output aria-live="polite">{now.snoozes}</output>
              <button type="button" className="btn" aria-label="More snoozes" disabled={now.snoozes >= MOST_SNOOZES} onClick={() => change({ snoozes: now.snoozes + 1 })}>
                +
              </button>
            </span>
            <span className="small faint">0 = no Snooze button</span>
          </div>
          <div className="set-group alarm-wide">
            <span className="set-label">How it plays out</span>
            <ol className="alarm-timeline">
              {playsOut(now).map(({ when, what, last }) => (
                <li key={`${when}${what}`} data-last={last}>
                  <span className="mono small">{when}</span>
                  <span>{what}</span>
                </li>
              ))}
            </ol>
          </div>
          <div className="field-row alarm-wide">
            <button type="button" className="btn" onClick={() => tryAlarm(agent, own)}>
              Try it now
            </button>
            <span className="small faint">Pops up a test reminder where you chose, with this sound. A snooze lasts 4 seconds here, not minutes.</span>
            {Object.keys(own).length > 0 && (
              <button type="button" className="link small" onClick={() => change(NOTHING_OWN)}>
                Ring as Desk does
              </button>
            )}
          </div>
        </div>
      )}
      <AgentSnoozed agentKey={key} onEmptied={() => head.current?.focus()} />
      <AgentReminders agent={agent} />
    </section>
  );
}
