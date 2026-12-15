import { useEffect, useId, useRef, useState } from "react";
import { useChat } from "../chat/store";
import { agentKey, type Agent } from "../chat/types";
import { useDesk } from "../hub/store";
import { useFloor } from "../floor/store";
import { useOverview } from "../overview/store";
import { CloseButton, Dialog, radioKeys } from "../ui/Dialog";
import { plainError } from "../ui/plainError";
import { useAgentConfigs, useSettingsHold } from "./agentBrain";
import { LevelPicker } from "./LevelPicker";
import { PRESET_NAME, presetOf, shownPreset, withPreset, type Preset } from "./presets";
import { WhyNotInForce } from "./WhyNotInForce";
import { BossPreferences } from "./BossPreferences";
import { useLayout } from "../groups/store";
import { useHubLayout } from "../groups/hubLayout";
import { askMove } from "../groups/move";
import { startable } from "../engines/engines";
import { ModelSelect } from "../engines/ModelSelect";
import type { BossRuntime, Engine, EngineInfo } from "../hub/types";
import { bossOf, type CantConverse } from "../hub/client";
import { readBossState } from "../rooms/bossState";
import {
  MAX_CHECKINS_PER_HOUR,
  MAX_WORK_TURNS_PER_HOUR,
  isUnbound,
  oversightOf,
  parseBudget,
  parseCheckins,
  parseHold,
  parseParallel,
  parseMinutes,
  parseTime,
  isModelName,
  readable,
  setAgentOversight,
  usd,
  type Oversight,
  type TakeOn,
  type WorkStyle,
} from "./oversight";
import { ENGINE_TITLE } from "../engines/engines";

/** Which sessions it takes on, as the person picks it. */
const TAKE_ON = (name: string): { id: TakeOn; name: string; desc: string }[] => [
  { id: "handed", name: "Only what I hand it", desc: `Sessions ${name} starts, and ones you hand it with Hand to ${name}.` },
  { id: "all", name: "Every session it can", desc: `Each session on Desk’s line, as it starts. One you release stays yours.` },
];

/** How it does its work, as the person picks it. */
const WORK_STYLE = (name: string): { id: WorkStyle; name: string; desc: string }[] => [
  {
    id: "sessions_only",
    name: "Only in sessions",
    desc: `All of ${name}’s work happens in sessions you can watch, type into and take over; it only reads, searches and keeps notes itself.`,
  },
  {
    id: "prefer_sessions",
    name: "Prefer sessions",
    desc: `Code changes and long tasks go to sessions, while ${name} runs quick checks, lookups and ops itself, such as ssh, gh, files and logs.`,
  },
  {
    id: "direct",
    name: "Do it myself",
    desc: `No preference for sessions: ${name} does work itself or in sessions, as it sees fit.`,
  },
];

/** What stays with you at Act fully, where the boss decides everything
 *  else its sessions ask. */
const ALWAYS_YOURS = [
  "Changing any agent’s own settings, level or budget",
  "Stop, and its daily budget",
];

type Change = (o: Oversight) => Oversight;

/** Why `name` keeps checking in as before, the hub having said it can't
 *  run it as one conversation. */
const CANT_CONVERSE: Record<CantConverse, (name: string) => string> = {
  older: (name) => `This hub can’t run ${name} as one conversation yet, so ${name} keeps checking in as before. Update Desk to turn it on.`,
  unopened: (name) =>
    `This hub couldn’t open where it keeps ${name}’s conversations, so ${name} keeps checking in as before. Restart Desk, then turn it on again.`,
};

/** Why the switch waits while the settings file holds a change made
 *  outside Desk. */
const HELD = "The settings file was changed outside Desk: choose Use it or Keep saved at the top of these settings first.";

/** What's typed in a field, and the problem with it if it can't be used. */
export interface Typed {
  text: string;
  problem: string | null;
}

const typed = (text: string): Typed => ({ text, problem: null });

/** What an off minutes field turns back on with: the last minutes it had
 *  when they can be used, else `fallback`. */
const lastMinutes = (was: Typed | undefined, fallback: string): string =>
  was && "value" in parseMinutes(was.text) ? was.text.trim() : fallback;

/** The text fields as the config says them; an off one shows what it would
 *  be when turned back on. (Minutes of 0 are off: the hub doesn't speak up
 *  for that.) */
const fieldsOf = (o: Oversight, was?: Record<Field, Typed>): Record<Field, Typed> => ({
  waiting: typed(o.wake.waitingMinutes ? String(o.wake.waitingMinutes) : lastMinutes(was?.waiting, "5")),
  quiet: typed(o.wake.quietMinutes ? String(o.wake.quietMinutes) : lastMinutes(was?.quiet, "30")),
  morning: typed(o.summaries.morning || (was?.morning.text ?? "09:00")),
  evening: typed(o.summaries.evening || (was?.evening.text ?? "18:00")),
  hourly: typed(String(o.maxCheckinsPerHour)),
  checkins: typed(String(o.maxCheckinsPerDay)),
  parallel: typed(String(o.work.parallel)),
  turns: typed(String(o.work.maxTurnsPerHour)),
  hold: typed(String(o.wake.holdMinutes)),
  budget: typed(o.full.budgetUsdPerDay === null ? (was?.budget.text ?? "") : String(o.full.budgetUsdPerDay)),
});

type Field =
  | "waiting"
  | "quiet"
  | "morning"
  | "evening"
  | "hourly"
  | "checkins"
  | "parallel"
  | "turns"
  | "hold"
  | "budget";

/** An agent's Settings section for overseeing the crew: on or off (one
 *  agent at a time), how much it does on its own, what it keeps track of,
 *  when it speaks up, and what it may do without asking. Written to the
 *  `[oversight]` of its config. */
export function OverseesTheCrew({ agent }: { agent: Agent }) {
  const desk = useDesk((s) => s.hub);
  const key = agentKey(agent);
  const config = useAgentConfigs((s) => s.configs[key]);
  const put = useAgentConfigs((s) => s.put);
  const manager = useOverview((s) => s.manager);
  const support = useOverview((s) => s.managerSupport);
  const roster = useChat((s) => s.roster);
  const { groups } = useLayout();
  const movable = useHubLayout((s) => s.layout !== null);
  const hubs = useChat((s) => s.hubs);
  const held = useSettingsHold(agent);
  const [switching, setSwitching] = useState(false);
  const [o, setO] = useState<Oversight | null>(null);
  const [fields, setFields] = useState<Record<Field, Typed> | null>(null);
  const [status, setStatus] = useState<{ state: "idle" | "saving" | "saved" } | { state: "failed"; problem: string }>({ state: "idle" });
  const [confirming, setConfirming] = useState(false);
  /** The oversight a level's switches replaced, for Undo. */
  const [reset, setReset] = useState<{ was: Oversight; to: Preset } | null>(null);
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  const saving = useRef(0);
  const ids = useId();
  // Only a hub whose boss starts sessions on the model it is given is
  // offered one: an older one would start them on the engine's default.
  const [bossModel, setBossModel] = useState(false);
  useEffect(() => {
    let live = true;
    setBossModel(false);
    desk
      ?.features?.()
      .then((f) => live && setBossModel(f.includes("boss-session-model")))
      .catch(() => live && setBossModel(false));
    return () => {
      live = false;
    };
  }, [desk]);

  useEffect(() => {
    if (desk && config === undefined) void useAgentConfigs.getState().load(desk, agent);
  }, [desk, config, agent]);
  useEffect(() => {
    if (support === "unknown") void useOverview.getState().loadManager();
  }, [support]);
  // The file as last read or written, unless a change of ours is on its way.
  useEffect(() => {
    if (config === undefined || saving.current > 0) return;
    const next = oversightOf(config);
    setO(next);
    setFields((was) => fieldsOf(next, was ?? undefined));
  }, [config]);

  if (support === "no") return null;
  const name = agent.name;
  const head = `${ids}-head`;
  const otherId = manager?.agentId && manager.agentId !== agent.id ? manager.agentId : null;
  const other = otherId
    ? (roster.find((a) => a.id === otherId && hubs.find((h) => h.id === a.hubId)?.local)?.name ?? otherId)
    : null;
  const usable = config !== undefined && readable(config);
  // The sidebar group it sits in, whose boss it may have been.
  const sitsIn = groups.find((g) => g.items.includes(`agent:${agentKey(agent)}`))?.name ?? null;
  // A group's boss oversees only that group.
  const bossedGroup = o?.group ? (groups.find((g) => g.id === o.group)?.name ?? null) : null;

  /** Saves `change`: whether it was saved. */
  const update = (change: Change): Promise<boolean> => {
    if (!desk || !o) return Promise.resolve(false);
    setO((x) => x && change(x));
    setStatus({ state: "saving" });
    saving.current += 1;
    const write = writes.current.then(() => setAgentOversight(desk, agent.id, change));
    writes.current = write.catch(() => {});
    return write.then(
      (toml) => {
        saving.current -= 1;
        put(key, toml);
        setStatus({ state: "saved" });
        const s = useOverview.getState();
        void s.loadManager();
        if (s.overviewSupport === "yes") void s.loadOverview();
        return true;
      },
      (e: unknown) => {
        saving.current -= 1;
        setStatus({ state: "failed", problem: plainError(e) });
        // Back to what the file says.
        if (config !== undefined) setO(oversightOf(useAgentConfigs.getState().configs[key] ?? config));
        return false;
      },
    );
  };

  /** Runs it as one conversation or as before, and its DM shows which.
   *  Turned on, a hub that says it can't run one gets the line taken out
   *  again, and why is said. */
  const runAs = async (runtime: BossRuntime) => {
    const hub = hubs.find((h) => h.id === agent.hubId);
    setSwitching(true);
    try {
      if (!(await update((x) => ({ ...x, runtime }))) || !hub) return;
      const cant = runtime === "conversation" ? await bossOf(hub, agent.id).cantConverse() : null;
      if (!cant) return void readBossState(key, hub, agent.id);
      if (await update((x) => ({ ...x, runtime: "classic" }))) setStatus({ state: "failed", problem: CANT_CONVERSE[cant](name) });
    } finally {
      setSwitching(false);
    }
  };

  const setField = (f: Field, text: string) => setFields((x) => x && { ...x, [f]: { text, problem: null } });
  /** Saves a field once what's typed can be used; says why not otherwise. */
  const commit = (f: Field, apply: (o: Oversight, text: string) => Oversight | string) => {
    if (!o || !fields) return;
    const result = apply(o, fields[f].text);
    if (typeof result === "string") return setFields({ ...fields, [f]: { ...fields[f], problem: result } });
    if (JSON.stringify(result) !== JSON.stringify(o)) update(() => result);
  };
  const minutes = (pick: (o: Oversight, v: number) => Oversight) => (o: Oversight, text: string) => {
    const r = parseMinutes(text);
    return "problem" in r ? r.problem : pick(o, r.value);
  };
  const time = (pick: (o: Oversight, v: string) => Oversight) => (o: Oversight, text: string) => {
    const r = parseTime(text);
    return "problem" in r ? r.problem : pick(o, r.value);
  };
  const setWaiting = minutes((o, v) => ({ ...o, wake: { ...o.wake, waitingMinutes: v } }));
  const setQuiet = minutes((o, v) => ({ ...o, wake: { ...o.wake, quietMinutes: v } }));
  const setMorning = time((o, v) => ({ ...o, summaries: { ...o.summaries, morning: v } }));
  const setEvening = time((o, v) => ({ ...o, summaries: { ...o.summaries, evening: v } }));
  const setHourly = (o: Oversight, text: string) => {
    const r = parseCheckins(text, MAX_CHECKINS_PER_HOUR);
    return "problem" in r ? r.problem : { ...o, maxCheckinsPerHour: r.value };
  };
  const setCheckins = (o: Oversight, text: string) => {
    const r = parseCheckins(text);
    return "problem" in r ? r.problem : { ...o, maxCheckinsPerDay: r.value };
  };
  const setParallel = (o: Oversight, text: string) => {
    const r = parseParallel(text);
    return "problem" in r ? r.problem : { ...o, work: { ...o.work, parallel: r.value } };
  };
  const setTurns = (o: Oversight, text: string) => {
    const r = parseCheckins(text, MAX_WORK_TURNS_PER_HOUR);
    return "problem" in r ? r.problem : { ...o, work: { ...o.work, maxTurnsPerHour: r.value } };
  };
  const setHold = (o: Oversight, text: string) => {
    const r = parseHold(text);
    return "problem" in r ? r.problem : { ...o, wake: { ...o.wake, holdMinutes: r.value } };
  };
  const setBudget = (o: Oversight, text: string) => {
    // Blank is no budget: only the check-in ceilings and Stop bound it.
    if (text.trim() === "") return { ...o, full: { ...o.full, budgetUsdPerDay: null } };
    const r = parseBudget(text);
    return "problem" in r ? r.problem : { ...o, full: { ...o.full, budgetUsdPerDay: r.value } };
  };
  /** Turning a row with a field on uses what's typed in it, if it can. */
  const turnOn = (f: Field, apply: (o: Oversight, text: string) => Oversight | string, off: Change) => (on: boolean) => {
    if (!o || !fields) return;
    if (!on) return update(off);
    const result = apply(o, fields[f].text);
    if (typeof result === "string") return setFields({ ...fields, [f]: { ...fields[f], problem: result } });
    update(() => result);
  };

  const enable = (on: boolean) => {
    // Taking over from the main overseer, or a group's boss becoming the
    // main one, asks first.
    if (on && (other || o?.group)) return setConfirming(true);
    // This switch is the main overseer's: on or off it names no group, so
    // a group it oversaw opens to the main overseer (a group any config
    // names stays apart from everyone).
    update((x) => ({ ...x, enabled: on, group: null }));
  };

  // The level the hub runs it at now: Act until Act fully is in force.
  const running =
    manager?.agentId === agent.id ? manager.level : (manager?.bosses?.find((b) => b.agentId === agent.id)?.level ?? null);
  const unbound = o ? isUnbound(o) : false;
  // What the hub says of it now: undefined while no boss view is at hand.
  const live = useFloor((s) => s.hubs[agent.hubId]?.floor?.bosses?.find((b) => b.agent === agent.id));
  const inForce = live ? live.unbound === true : undefined;
  // Act fully's budget as the hub counts it: real money only.
  const fullBudget = o?.level === "full" ? (live?.actFully ?? null) : null;
  const acts = o?.level === "act" || o?.level === "full";
  const takeOn = TAKE_ON(name);
  const workStyles = WORK_STYLE(name);
  const workStyleAt = o ? workStyles.findIndex((w) => w.id === o.work.style) : -1;
  const takeOnAt = o ? takeOn.findIndex((t) => t.id === o.work.takeOn) : -1;

  return (
    <section className="agent-section oversee" aria-labelledby={head}>
      <div className="oversee-top">
        <span className="oversee-intro">
          <h2 id={head}>Oversees the crew</h2>
          <span className="oversee-sub">
            {name} keeps track of every agent and session and tells you what needs you. Only one crew member oversees at a time.
          </span>
          {o && !o.enabled && other && <span className="oversee-sub">{other} oversees the crew now.</span>}
          {o?.enabled && bossedGroup && (
            <span className="oversee-sub">
              Oversees only {bossedGroup}: its sessions and agents.{" "}
              {movable && o.group && (
                <button type="button" className="link" onClick={() => askMove({ kind: "boss", id: agent.id, name, from: o.group! })}>
                  Move {name} to another group…
                </button>
              )}
            </span>
          )}
        </span>
        <button
          type="button"
          role="switch"
          className="switch"
          aria-checked={o?.enabled ?? false}
          aria-labelledby={head}
          disabled={!o || !usable}
          onClick={() => o && enable(!o.enabled)}
        >
          <span className="switch-knob" />
        </button>
      </div>
      {config !== undefined && !usable && (
        <p className="small state-blocked">Their settings file has a mistake in it, so Desk won’t change it.</p>
      )}
      {status.state !== "idle" && (
        <p className={`small ${status.state === "failed" ? "state-blocked" : status.state === "saved" ? "state-done" : "faint"}`} role="status">
          {status.state === "failed" ? status.problem : status.state === "saving" ? "Saving…" : "Saved."}
        </p>
      )}

      {o?.enabled && fields && (
        <>
          <div className="oversee-part">
            <h3>How much {name} does on its own</h3>
            <LevelPicker
              value={shownPreset(o)}
              onPick={(p) => {
                // Switches changed by hand are set again by the level: said,
                // with Undo.
                setReset(presetOf(o) === null && o.level !== "watch" && o.level !== "suggest" ? { was: o, to: p } : null);
                update((x) => withPreset(x, p));
              }}
            />
            {reset && (
              <span className="oversee-sub" role="status">
                {PRESET_NAME[reset.to]} set its switches again, over the ones you’d changed.{" "}
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    const was = reset.was;
                    setReset(null);
                    update(() => was);
                  }}
                >
                  Undo
                </button>
              </span>
            )}
            {presetOf(o) === null && (
              <span className="oversee-sub">Its switches below were changed from what {PRESET_NAME[shownPreset(o)]} sets; picking a level sets them again.</span>
            )}
          </div>

          <div className="oversee-part">
            <h3>How {name} runs</h3>
            <div className="oversee-card">
              <Check
                label="Run as one conversation"
                sub={`New: ${name} keeps one ongoing conversation with you, its DM, and hears what its sessions do as it happens instead of checking in.`}
                checked={o.runtime === "conversation"}
                disabled={switching || !!held}
                onChange={(on) => void runAs(on ? "conversation" : "classic")}
                problem={{ id: `${ids}-runtime`, text: held ? HELD : null }}
              />
            </div>
          </div>

          <div className="oversee-part">
            <h3>What {name} keeps track of</h3>
            <div className="oversee-card">
              <Check
                label="Crew on this computer"
                sub="What each is working on, questions to you, finished work"
                checked={o.track.crew}
                onChange={(v) => update((x) => ({ ...x, track: { ...x.track, crew: v } }))}
              />
              <Check
                label="Sessions started in Desk"
                sub={`Claude Code and Codex: state, the tool running, approvals, replies. ${name} can act on these.`}
                checked={o.track.deskSessions}
                onChange={(v) => update((x) => ({ ...x, track: { ...x.track, deskSessions: v } }))}
              />
              <Check
                label="Sessions in other terminals"
                sub={`Whether they’re working or waiting, and where. ${name} can resume them once they end.`}
                checked={o.track.externalSessions}
                onChange={(v) => update((x) => ({ ...x, track: { ...x.track, externalSessions: v } }))}
              />
              <Check
                label="Crew in your workspaces"
                sub={workspacesLine(hubs.filter((h) => !h.local && !h.machine).map((h) => h.label))}
                checked={o.track.workspaces}
                onChange={(v) => update((x) => ({ ...x, track: { ...x.track, workspaces: v } }))}
              />
            </div>
          </div>

          <div className="oversee-part">
            <h3>When {name} speaks up</h3>
            <div className="oversee-card">
              <Check
                label="Something has waited on you for"
                checked={o.wake.waitingMinutes > 0}
                onChange={turnOn("waiting", setWaiting, (x) => ({ ...x, wake: { ...x.wake, waitingMinutes: 0 } }))}
                problem={{ id: `${ids}-waiting`, text: fields.waiting.problem }}
              >
                <Num
                  problemId={`${ids}-waiting`}
                  label="Minutes waiting"
                  value={fields.waiting}
                  disabled={o.wake.waitingMinutes === 0}
                  onChange={(t) => setField("waiting", t)}
                  onCommit={() => commit("waiting", setWaiting)}
                  unit="min"
                />
              </Check>
              <Check
                label="Work has gone quiet while working for"
                checked={o.wake.quietMinutes > 0}
                onChange={turnOn("quiet", setQuiet, (x) => ({ ...x, wake: { ...x.wake, quietMinutes: 0 } }))}
                problem={{ id: `${ids}-quiet`, text: fields.quiet.problem }}
              >
                <Num
                  problemId={`${ids}-quiet`}
                  label="Minutes quiet"
                  value={fields.quiet}
                  disabled={o.wake.quietMinutes === 0}
                  onChange={(t) => setField("quiet", t)}
                  onCommit={() => commit("quiet", setQuiet)}
                  unit="min"
                />
              </Check>
              <Check
                label="A session or task finishes"
                checked={o.wake.onFinish}
                onChange={(v) => update((x) => ({ ...x, wake: { ...x.wake, onFinish: v } }))}
              />
              <Check
                label="Something fails or hits a usage limit"
                checked={o.wake.onFailure}
                onChange={(v) => update((x) => ({ ...x, wake: { ...x.wake, onFailure: v } }))}
              />
              <Check
                label="A session asks it something"
                sub="Off, sessions’ questions come straight to you"
                checked={o.wake.onMessage}
                onChange={(v) => update((x) => ({ ...x, wake: { ...x.wake, onMessage: v } }))}
              />
              <div className="oversee-row">
                <span className="oversee-check">
                  <span className="oversee-check-text">
                    <b>Hold for you after you type</b>
                    <span className="oversee-sub">A session {name} runs stays yours this long after your last keystroke or message in it</span>
                  </span>
                </span>
                <Num
                  problemId={`${ids}-hold`}
                  label="Hold minutes"
                  value={fields.hold}
                  onChange={(t) => setField("hold", t)}
                  onCommit={() => commit("hold", setHold)}
                  unit="min"
                />
                {fields.hold.problem && <Problem id={`${ids}-hold`} text={fields.hold.problem} />}
              </div>
              <Check
                label="Morning summary at"
                checked={o.summaries.morning !== ""}
                onChange={turnOn("morning", setMorning, (x) => ({ ...x, summaries: { ...x.summaries, morning: "" } }))}
                problem={{ id: `${ids}-morning`, text: fields.morning.problem }}
              >
                <Num
                  problemId={`${ids}-morning`}
                  label="Morning summary time"
                  value={fields.morning}
                  disabled={o.summaries.morning === ""}
                  onChange={(t) => setField("morning", t)}
                  onCommit={() => commit("morning", setMorning)}
                  time
                />
              </Check>
              <Check
                label="End-of-day summary at"
                checked={o.summaries.evening !== ""}
                onChange={turnOn("evening", setEvening, (x) => ({ ...x, summaries: { ...x.summaries, evening: "" } }))}
                problem={{ id: `${ids}-evening`, text: fields.evening.problem }}
              >
                <Num
                  problemId={`${ids}-evening`}
                  label="End-of-day summary time"
                  value={fields.evening}
                  disabled={o.summaries.evening === ""}
                  onChange={(t) => setField("evening", t)}
                  onCommit={() => commit("evening", setEvening)}
                  time
                />
              </Check>
            </div>
            <span className="oversee-sub oversee-cap">
              {name} checks in at most{" "}
              <Num
                problemId={`${ids}-hourly`}
                label="Check-ins an hour"
                value={fields.hourly}
                onChange={(t) => setField("hourly", t)}
                onCommit={() => commit("hourly", setHourly)}
                narrow
              />{" "}
              times an hour and{" "}
              <Num
                problemId={`${ids}-checkins`}
                label="Check-ins a day"
                value={fields.checkins}
                onChange={(t) => setField("checkins", t)}
                onCommit={() => commit("checkins", setCheckins)}
                narrow
              />{" "}
              times a day. Events close together are taken as one, and what happens past those waits for the next.
            </span>
            {fields.hourly.problem && <Problem id={`${ids}-hourly`} text={fields.hourly.problem} />}
            {fields.checkins.problem && <Problem id={`${ids}-checkins`} text={fields.checkins.problem} />}
          </div>

          <div className="oversee-part">
            <h3 id={`${ids}-work`}>How {name} works</h3>
            <span className="oversee-sub">
              {o.level === "watch"
                ? `At Watch, ${name} runs no sessions. Set it to Suggest or Act to hand it work.`
                : o.level === "suggest"
                  ? `At Suggest, each session ${name} would start or answer for comes to you to say yes to first.`
                  : `${name} runs the sessions it takes on with you: it hears when each turn ends, tells it the next step and answers what it can. Type in one and you’re driving for ${o.wake.holdMinutes === 1 ? "a minute" : `${o.wake.holdMinutes} minutes`} after your last keystroke.${o.act.handOutWork ? "" : " With “Hand out work” off, each session it would start comes to you to say yes to first."}`}
            </span>
            <div className="oversee-levels oversee-levels-3" role="radiogroup" aria-labelledby={`${ids}-work`}>
              {workStyles.map((w, i) => (
                <button
                  key={w.id}
                  type="button"
                  role="radio"
                  className="oversee-level"
                  aria-checked={o.work.style === w.id}
                  tabIndex={i === workStyleAt ? 0 : -1}
                  onClick={() => o.work.style !== w.id && update((x) => ({ ...x, work: { ...x.work, style: w.id } }))}
                  onKeyDown={(e) =>
                    radioKeys(e, workStyles, workStyleAt, (next) => next.id !== o.work.style && update((x) => ({ ...x, work: { ...x.work, style: next.id } })))
                  }
                >
                  <b>{w.name}</b>
                  <span>{w.desc}</span>
                </button>
              ))}
            </div>
            <div className="oversee-card">
              <Check
                label="Close sessions I started when their work is done"
                sub={`When its PR merges, its ticket is done, it says it’s finished, or it sits a day with nothing open, ${name} closes it: off the grid, its conversation kept to resume. At Act fully, also the ones you handed it. Never one you’ve typed in lately or with work not committed or pushed; below Act it suggests it instead`}
                checked={o.work.closeFinished}
                onChange={(v) => update((x) => ({ ...x, work: { ...x.work, closeFinished: v } }))}
              />
              <div className="oversee-row">
                <label className="oversee-check" htmlFor={`${ids}-engine`}>
                  <span className="oversee-check-text">
                    <b>New sessions run</b>
                    <span className="oversee-sub">
                      {bossModel
                        ? `Every session ${name} starts runs on this, unless you ask it for another engine or model for that work. New session's own choice for each folder is only for the sessions you start there`
                        : `Every session ${name} starts runs on this, unless you ask it for another engine for that work. New session's own choice for each folder is only for the sessions you start there`}
                    </span>
                  </span>
                </label>
                <span className="oversee-engine">
                  <EngineSelect
                    id={`${ids}-engine`}
                    value={o.work.engine}
                    onChange={(engine) => update((x) => ({ ...x, work: { ...x.work, engine, model: engine === x.work.engine ? x.work.model : null } }))}
                  />
                  {bossModel && (
                    <ModelSelect
                      engine={o.work.engine as Engine}
                      value={o.work.model}
                      label="Their model"
                      onChange={(model) =>
                        model !== null && !isModelName(model)
                          ? setStatus({ state: "failed", problem: `“${model}” isn’t a model’s id: one word of letters, digits and . _ : / @ -` })
                          : update((x) => ({ ...x, work: { ...x.work, model } }))
                      }
                    />
                  )}
                </span>
              </div>
            </div>
            <div className="oversee-levels oversee-levels-2" role="radiogroup" aria-label="Which sessions it takes on">
              {takeOn.map((t, i) => (
                <button
                  key={t.id}
                  type="button"
                  role="radio"
                  className="oversee-level"
                  aria-checked={o.work.takeOn === t.id}
                  tabIndex={i === takeOnAt ? 0 : -1}
                  onClick={() => o.work.takeOn !== t.id && update((x) => ({ ...x, work: { ...x.work, takeOn: t.id } }))}
                  onKeyDown={(e) =>
                    radioKeys(e, takeOn, takeOnAt, (next) => next.id !== o.work.takeOn && update((x) => ({ ...x, work: { ...x.work, takeOn: next.id } })))
                  }
                >
                  <b>{t.name}</b>
                  <span>{t.desc}</span>
                </button>
              ))}
            </div>
            <span className="oversee-sub oversee-cap">
              {name} runs at most{" "}
              <Num
                problemId={`${ids}-parallel`}
                label="Sessions at once"
                value={fields.parallel}
                onChange={(t) => setField("parallel", t)}
                onCommit={() => commit("parallel", setParallel)}
                narrow
              />{" "}
              sessions at once and spends at most{" "}
              <Num
                problemId={`${ids}-turns`}
                label="Work turns an hour"
                value={fields.turns}
                onChange={(t) => setField("turns", t)}
                onCommit={() => commit("turns", setTurns)}
                narrow
              />{" "}
              turns an hour on their turn ends. Taking on a session you hand it is never refused for the limit.
            </span>
            {fields.parallel.problem && <Problem id={`${ids}-parallel`} text={fields.parallel.problem} />}
            {fields.turns.problem && <Problem id={`${ids}-turns`} text={fields.turns.problem} />}
          </div>

          {o.level === "full" && (
            <div className="oversee-part">
              <h3>{name}’s budget</h3>
              <WhyNotInForce o={o} held={running === "act" || inForce === false} budget={fullBudget} onChange={update} />
              <div className="oversee-card">
                <div className="oversee-row">
                  <span className="oversee-check">
                    <span className="oversee-check-text">
                      <b>Daily budget</b>
                      <span className="oversee-sub">
                        Optional (blank: no budget, so only the check-in ceilings and Stop bound it). Real money a day: what API keys and Bedrock are billed for,
                        in its sessions and its own model use. Your Claude and ChatGPT plans aren’t counted
                      </span>
                      {fullBudget && (
                        <span className="oversee-sub mono" role="status">
                          Real money spent today: {fullBudget.spentUsd === null ? "not read yet" : usd(fullBudget.spentUsd)} of{" "}
                          {usd(fullBudget.budgetUsd)} (your plans aren’t counted)
                          {fullBudget.clearedAt ? `, counted since you cleared it at ${new Date(fullBudget.clearedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}
                        </span>
                      )}
                    </span>
                  </span>
                  <Num
                    problemId={`${ids}-budget`}
                    label="Daily budget in US dollars"
                    value={fields.budget}
                    onChange={(t) => setField("budget", t)}
                    onCommit={() => commit("budget", setBudget)}
                    unit="USD a day"
                  />
                  {fields.budget.problem && <Problem id={`${ids}-budget`} text={fields.budget.problem} />}
                </div>
              </div>
              <div className="oversee-never">
                <b>Always yours at Act fully</b>
                <ul>
                  {ALWAYS_YOURS.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          <BossPreferences name={name} group={o.group ?? null} />

          {acts && (
            <div className="oversee-part">
              {/* Act fully decides everything itself: its switches don't apply. */}
              {!unbound && (
              <details className="oversee-advanced" open={presetOf(o) === null || undefined}>
                <summary>
                  <h3>What {name} may do without asking</h3>
                  <span className="oversee-sub">Advanced: {PRESET_NAME[shownPreset(o)]} sets these; change them one by one here.</span>
                </summary>
              <div className="oversee-card">
                <Check
                  label="Nudge"
                  sub="Ask a quiet agent or session how it’s getting on"
                  checked={o.act.nudge}
                  onChange={(v) => update((x) => ({ ...x, act: { ...x.act, nudge: v } }))}
                />
                <Check
                  label="Resume and restart"
                  sub="Pick up sessions stopped by a limit; restart ones that are stuck"
                  checked={o.act.resumeRestart}
                  onChange={(v) => update((x) => ({ ...x, act: { ...x.act, resumeRestart: v } }))}
                />
                <Check
                  label="Allow read-only requests"
                  sub="Approve tools that only read, inside the session’s own folder"
                  checked={o.act.readOnlyApprovals}
                  onChange={(v) => update((x) => ({ ...x, act: { ...x.act, readOnlyApprovals: v } }))}
                />
                <Check
                  label="Hand out work"
                  sub="Start sessions and hand tickets to them without asking"
                  checked={o.act.handOutWork}
                  onChange={(v) => update((x) => ({ ...x, act: { ...x.act, handOutWork: v } }))}
                />
                <Check
                  label="Interrupt"
                  sub="End a session’s turn when it’s stuck, as Esc in its terminal; the session and its terminal keep running"
                  checked={o.act.interrupt}
                  onChange={(v) => update((x) => ({ ...x, act: { ...x.act, interrupt: v } }))}
                />
                <Check
                  label="Message agents"
                  sub="Nudge agents and hand them tasks without asking. Agents still need you to post or send anything outside Desk, delete anything or change what they remember; their other tools run under their own permissions"
                  checked={o.act.messageAgents}
                  onChange={(v) => update((x) => ({ ...x, act: { ...x.act, messageAgents: v } }))}
                />
                <Check
                  label="Answer sessions’ questions"
                  sub="Answer what sessions ask it on their line. Questions about pushing, deleting, deploying or sending come to you, with its draft"
                  checked={o.act.answerSessions}
                  onChange={(v) => update((x) => ({ ...x, act: { ...x.act, answerSessions: v } }))}
                />
                <Check
                  label="Message sessions from other terminals"
                  sub="Nudge sessions started outside Desk without asking. They may have been started not to ask before they act"
                  checked={o.act.messageTerminalSessions}
                  onChange={(v) => update((x) => ({ ...x, act: { ...x.act, messageTerminalSessions: v } }))}
                />
                <Check
                  label="Continue sessions in another engine"
                  sub="Suggested for you to say yes to; at Act fully it does it itself, and the session’s brief goes to that engine’s vendor"
                  checked={o.act.handOff}
                  onChange={(v) => update((x) => ({ ...x, act: { ...x.act, handOff: v } }))}
                />
                <Check
                  label="Change sessions’ permission mode"
                  sub="Switch a running session between manual, accept edits and plan"
                  checked={o.act.setMode}
                  onChange={(v) => update((x) => ({ ...x, act: { ...x.act, setMode: v } }))}
                />
              </div>
              </details>
              )}
              {unbound && inForce !== false && (
                <p className="small state-blocked" role="status">
                  {inForce && <b>Act fully is in force. </b>}
                  No limits: it acts on everything itself, including publishing, deploys and secrets. Only your budget, Stop, its own
                  settings and the activity log remain.
                  {o.full.budgetUsdPerDay === null && " No budget set: only the check-in ceilings and Stop bound what it spends."}{" "}
                  It decides every request its sessions ask the moment they ask; its messages to a session it runs wait while you type, for{" "}
                  {o.wake.holdMinutes} minutes after your last keystroke.
                </p>
              )}
              <span className="oversee-sub">
                {!unbound && `${name} always asks you first before pushing code, deleting anything, or sending messages outside Desk. `}
                Everything it does shows in Activity with its reason.
              </span>
            </div>
          )}
        </>
      )}

      {confirming && (other || o?.group) && (
        <Dialog
          onClose={() => setConfirming(false)}
          title={(id) => (
            <header className="dialog-head">
              <span className="dialog-title">
                <h1 id={id} className="display-lg">
                  Make {name} the {o?.group ? "main boss" : "overseer"}?
                </h1>
                {other && (
                  <p>
                    {other} oversees the crew now — make {name} the overseer instead? {other} stops overseeing; nothing else about{" "}
                    {other} changes.
                  </p>
                )}
                {o?.group ? (
                  <p>
                    {name} stops overseeing only {bossedGroup ?? "its group"}: everything no boss of its own oversees is {name}’s from now on,{" "}
                    {bossedGroup ?? "that group"} included. What {name} learned in {bossedGroup ?? "that group"} stays there: it won’t recall it as the main
                    boss.
                  </p>
                ) : (
                  sitsIn && <p>What {name} learned about {sitsIn} stays with it.</p>
                )}
              </span>
              <CloseButton onClose={() => setConfirming(false)} />
            </header>
          )}
        >
          <footer className="dialog-foot">
            <span className="dialog-foot-note" />
            <button type="button" className="btn btn-ghost" data-autofocus onClick={() => setConfirming(false)}>
              {other ? `Keep ${other}` : "Cancel"}
            </button>
            <button
              type="button"
              className="btn btn-signal"
              onClick={() => {
                setConfirming(false);
                update((x) => ({ ...x, enabled: true, group: null }));
              }}
            >
              Make {name} the {o?.group ? "main boss" : "overseer"}
            </button>
          </footer>
        </Dialog>
      )}
    </section>
  );
}

/** The engine new sessions run on: one this computer can start that has
 *  Desk's line, or the one the config names. */
function EngineSelect({ id, value, onChange }: { id: string; value: string; onChange: (engine: string) => void }) {
  const hub = useDesk((s) => s.hub);
  const [engines, setEngines] = useState<EngineInfo[] | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    hub
      ?.engines()
      .then((e) => live && setEngines(e))
      .catch(() => live && setEngines(null));
    return () => {
      live = false;
    };
  }, [hub]);
  const lined = (engines ?? []).filter((e) => {
    const view = e.views[0];
    const line = view ? e.caps[view]?.line : undefined;
    return line !== undefined && line !== "none";
  });
  const choices: string[] = engines ? startable(lined) : ["claude", "codex"];
  if (!choices.includes(value)) choices.unshift(value);
  const title = (e: string) => ENGINE_TITLE[e as keyof typeof ENGINE_TITLE] ?? e;
  return (
    <select id={id} className="ability-select" aria-label="New sessions run" value={value} onChange={(e) => onChange(e.target.value)}>
      {choices.map((e) => (
        <option key={e} value={e}>
          {title(e)}
        </option>
      ))}
    </select>
  );
}

const workspacesLine = (labels: string[]): string =>
  labels.length === 0
    ? "Only what each workspace shares with Desk"
    : `${labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`}: only what ${labels.length === 1 ? "that workspace shares" : "each workspace shares"} with Desk`;

function Check({
  label,
  sub,
  checked,
  onChange,
  children,
  problem,
  disabled,
}: {
  label: string;
  sub?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
  children?: React.ReactNode;
  problem?: { id: string; text: string | null };
}) {
  return (
    <div className="oversee-row">
      <label className="oversee-check">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          aria-describedby={problem?.text ? problem.id : undefined}
          onChange={(e) => onChange(e.target.checked)}
        />
        {sub ? (
          <span className="oversee-check-text">
            <b>{label}</b>
            <span className="oversee-sub">{sub}</span>
          </span>
        ) : (
          <span className="oversee-check-text">{label}</span>
        )}
      </label>
      {children}
      {problem?.text && <Problem id={problem.id} text={problem.text} />}
    </div>
  );
}

export function Problem({ id, text }: { id: string; text: string }) {
  return (
    <span id={id} className="oversee-problem small state-blocked" role="alert">
      {text}
    </span>
  );
}

/** A minutes, time, count or money field: saved on Enter or leaving it;
 *  what's wrong with what's typed is said under it. */
export function Num({
  label,
  value,
  onChange,
  onCommit,
  disabled = false,
  unit,
  time = false,
  narrow = false,
  decimal = false,
  autoFocus = false,
  problemId,
}: {
  label: string;
  value: Typed;
  /** Where what's wrong with it is said. */
  problemId: string;
  onChange: (text: string) => void;
  onCommit: () => void;
  disabled?: boolean;
  unit?: string;
  time?: boolean;
  narrow?: boolean;
  /** Takes cents. */
  decimal?: boolean;
  autoFocus?: boolean;
}) {
  const id = problemId;
  return (
    <span className="oversee-num">
      <input
        className={`num ${narrow ? "num-narrow" : ""}`}
        aria-label={label}
        inputMode={time ? "text" : decimal ? "decimal" : "numeric"}
        data-autofocus={autoFocus || undefined}
        placeholder={time ? "09:00" : undefined}
        value={value.text}
        disabled={disabled}
        aria-invalid={value.problem ? true : undefined}
        aria-describedby={value.problem ? id : undefined}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onCommit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onCommit();
          }
        }}
      />
      {unit && <span className="oversee-sub">{unit}</span>}
    </span>
  );
}
