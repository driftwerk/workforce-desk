import { useEffect, useRef, useState } from "react";
import { useAgentConfigs } from "../crew/agentBrain";
import { cadenceOf, readUpdates } from "../crew/cadence";
import { useChat } from "../chat/store";
import { agentKey, type Agent } from "../chat/types";
import { bossOf } from "../hub/client";
import type { HubRef } from "../hub/net";
import { useDesk } from "../hub/store";
import { historyOf, MAX_IMPORTANT_PER_HOUR, MAX_PER_HOUR, noticesOf, NOTICES_FEATURE, type NoticePrefs, type QuietHours } from "../notices/api";
import { muteSet, turnedOn } from "../notices/mutes";
import { useNotices } from "../notices/sync";
import { useOverview } from "../overview/store";
import { setAgentNotice, useSettings } from "../settings/store";
import { useUi } from "../shell/ui";
import { dmOf, mutedOnHub, useLevel } from "../unread/prefs";
import "../styles/alarms.css";
import "../styles/settings.css";
import { plainError } from "../ui/plainError";
import { Segmented } from "../ui/Segmented";
import { SwitchRow } from "../ui/SwitchRow";
import { useEdited } from "../ui/useEdited";
import { NOTICE_SOUNDS, notifying, SCREEN_LABEL, SCREENS, settle, SIZE_LABEL, SIZES, soundLabel, type AgentNotice } from "./alarm";
import { Check, Spots, Tones } from "./AgentAlarms";
import { raise } from "./store";

/** Quiet hours offered when you first turn them on. */
const OVERNIGHT: QuietHours = { from: "22:00:00", until: "07:00:00" };

/** A time of day as a time field shows it (`HH:MM`), and as the hub keeps it. */
const shownTime = (t: string): string => t.slice(0, 5);
const keptTime = (t: string): string => `${t}:00`;

/** `prefs` with `patch`, held to what the hub allows: at most as many
 *  important ones as there may be in all. */
export const withPatch = (prefs: NoticePrefs, patch: Partial<NoticePrefs>): NoticePrefs => {
  const next = { ...prefs, ...patch };
  return { ...next, important_per_hour: Math.min(next.important_per_hour, next.per_hour) };
};

/** The quiet hours of your updates from the boss on this computer, to copy:
 *  its hub's for a boss that runs as one conversation, else its config's;
 *  null when it keeps none, or there is no boss. */
export async function updateQuietHours(): Promise<QuietHours | null> {
  const boss = useOverview.getState().manager?.agentId;
  const { hubs, roster } = useChat.getState();
  const local = hubs.find((h) => h.local);
  const agent = local && roster.find((a) => a.hubId === local.id && a.id === boss);
  if (!local || !agent) return null;
  const updates = await bossOf(local, agent.id).updates();
  const deskHub = useDesk.getState().hub;
  if (!updates && deskHub) await useAgentConfigs.getState().load(deskHub, agent);
  const config = useAgentConfigs.getState().configs[agentKey(agent)];
  const quiet = updates ? readUpdates(updates.settings).cadence.quiet : config ? cadenceOf(config).quiet : null;
  return quiet && { from: keptTime(quiet.from), until: keptTime(quiet.until) };
}

/** How you want `agent`'s notifications as its hub `hub` keeps them, read
 *  while `on` and again each time any of yours move (another computer may
 *  have changed them), with your changes on their way, one at a time and each
 *  sending all of them: until the last lands what's shown is yours, then
 *  what the hub answered; one refused puts back what stands. Its mute, as
 *  shown, is what all that pops up goes by. */
export function useNoticePrefs(hub: HubRef | undefined, agent: string, on: boolean) {
  const [shown, setShown] = useState<NoticePrefs | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const stands = useRef<NoticePrefs | null>(null);
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  const pending = useRef(0);
  const hubId = hub?.id;
  const key = `${hubId}/${agent}`;
  const moved = useNotices((s) => s.moved);
  useEffect(() => {
    if (!hub || !on) return;
    let live = true;
    noticesOf(hub)
      .prefs(agent)
      .then(
        (prefs) => {
          if (!live) return;
          stands.current = prefs;
          if (pending.current) return;
          setShown(prefs);
          muteSet(key, prefs.muted);
        },
        (e: unknown) => live && setProblem(plainError(e)),
      );
    return () => {
      live = false;
    };
  }, [hubId, agent, on, moved]);
  const save = (patch: Partial<NoticePrefs>) => {
    if (!hub || !shown) return;
    // The sidebar may have muted it since these were read.
    const next = withPatch(shown, { muted: mutedOnHub(key), ...patch });
    setShown(next);
    muteSet(key, next.muted);
    setProblem(null);
    pending.current += 1;
    const done = writes.current.then(() => noticesOf(hub).setPrefs(agent, next));
    writes.current = done.catch(() => undefined);
    done.then(
      (prefs) => {
        pending.current -= 1;
        stands.current = prefs;
        if (pending.current) return;
        setShown(prefs);
        muteSet(key, prefs.muted);
      },
      (e: unknown) => {
        pending.current -= 1;
        setProblem(plainError(e));
        if (pending.current) return;
        setShown(stands.current);
        if (stands.current) muteSet(key, stands.current.muted);
      },
    );
  };
  return { prefs: shown, problem, save };
}

/** Pops up a test notification of `agent`'s here, as theirs would show:
 *  never sent to the hub, never counted. */
const tryNotice = (agent: Agent, own: AgentNotice) => {
  const key = agentKey(agent);
  const now = Date.now();
  const title = "A test notification";
  const body = `This is how ${agent.name}’s notifications get your attention.`;
  const r = notifying(
    { ...own, ring: true },
    { id: `try:${key}:${now}`, hubId: agent.hubId, agentId: agent.id, agent: agent.name, agentKey: key, messageId: "", notification: { id: "", title, body }, sentAt: now },
    now,
  );
  if (r) raise({ ...r, trial: true });
};

function Stepper({ label, value, least, most, onChange }: { label: string; value: number; least: number; most: number; onChange: (n: number) => void }) {
  return (
    <span className="alarm-stepper" role="group" aria-label={label}>
      <button type="button" className="btn" aria-label={`Fewer: ${label}`} disabled={value <= least} onClick={() => onChange(value - 1)}>
        −
      </button>
      <output aria-live="polite">{value}</output>
      <button type="button" className="btn" aria-label={`More: ${label}`} disabled={value >= most} onClick={() => onChange(value + 1)}>
        +
      </button>
    </span>
  );
}

function Quiet({ name, prefs, save }: { name: string; prefs: NoticePrefs; save: (patch: Partial<NoticePrefs>) => void }) {
  const [draft, setDraft] = useEdited<QuietHours | null>(prefs.quiet, `${prefs.quiet?.from}|${prefs.quiet?.until}`);
  const [said, setSaid] = useState<string | null>(null);
  const hasBoss = useOverview((s) => !!s.manager?.agentId);
  const keep = (quiet: QuietHours) => {
    if (quiet.from === prefs.quiet?.from && quiet.until === prefs.quiet?.until) return;
    if (shownTime(quiet.from) === shownTime(quiet.until)) return setSaid("Quiet hours must start and end at different times.");
    setSaid(null);
    save({ quiet });
  };
  const copy = () =>
    void updateQuietHours().then(
      (quiet) => (quiet ? (setSaid(null), save({ quiet })) : setSaid("Your updates keep no quiet hours to copy.")),
      (e: unknown) => setSaid(plainError(e)),
    );
  const time = (end: keyof QuietHours, label: string) =>
    draft && (
      <input
        type="time"
        className="notice-time"
        aria-label={label}
        value={shownTime(draft[end])}
        onChange={(e) => e.target.value && setDraft({ ...draft, [end]: keptTime(e.target.value) })}
        onBlur={() => keep(draft)}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
    );
  return (
    <div className="set-group">
      <span className="set-label">Quiet hours</span>
      {draft ? (
        <span className="notice-quiet">
          {time("from", "Quiet from")}
          <span className="faint">to</span>
          {time("until", "Quiet until")}
          <button type="button" className="link small" onClick={() => save({ quiet: null })}>
            None
          </button>
        </span>
      ) : (
        <button type="button" className="btn notice-quiet-add" onClick={() => save({ quiet: OVERNIGHT })}>
          Add quiet hours
        </button>
      )}
      {hasBoss && (
        <button type="button" className="link small notice-copy" onClick={copy}>
          Use my update quiet hours
        </button>
      )}
      {draft && <Check label="Let important ones through" on={prefs.quiet_important_through} onChange={(quiet_important_through) => save({ quiet_important_through })} />}
      <span className="small faint">{said ?? `In quiet hours ${name}’s notifications are kept for you, silent, and show in History with a badge.`}</span>
    </div>
  );
}

/** How many of `agent`'s notifications wait for you, read again each time
 *  any of yours move; null until read. */
function useAgentUnseen(agent: Agent): number | null {
  const hub = useChat((s) => s.hubs.find((h) => h.id === agent.hubId));
  const moved = useNotices((s) => s.moved);
  const [count, setCount] = useState<number | null>(null);
  const hubId = hub?.id;
  useEffect(() => {
    if (!hub) return;
    let live = true;
    historyOf(hub)
      .page({ show: "unseen", agent: agent.id, limit: 1 })
      .then(
        (p) => live && setCount(p.unseen),
        () => live && setCount(null),
      );
    return () => {
      live = false;
    };
  }, [hubId, agent.id, moved]);
  return count;
}

/** Opens `agent`'s Notifications tab, saying how many wait. */
function SeeHistory({ agent }: { agent: Agent }) {
  const count = useAgentUnseen(agent);
  return (
    <button type="button" className="link small notice-history" onClick={() => useUi.getState().setAgentTab(agentKey(agent), "notices")}>
      See history{count ? ` · ${count} unseen` : ""}
    </button>
  );
}

/** How `agent`'s notifications reach you: whether they may at all, where
 *  they go, how they pop up and sound here, quiet hours and how many an
 *  hour. The pop-up's look and sound are kept on this computer, as
 *  Reminders' are; the rest on the agent's hub, so they hold on every
 *  computer. Shown in the main window, for a hub that keeps notifications. */
export function AgentNotices({ agent }: { agent: Agent }) {
  const key = agentKey(agent);
  const own = useSettings((s) => s.agentNotices[key]) ?? {};
  const detached = useDesk((s) => s.detached);
  const hub = useChat((s) => s.hubs.find((h) => h.id === agent.hubId));
  const offered = useChat((s) => s.hubFeatures[agent.hubId]?.has(NOTICES_FEATURE) ?? false);
  const shown = !detached && offered;
  const { prefs, problem, save } = useNoticePrefs(hub, agent.id, shown);
  // One switch with the sidebar's Notifications choice.
  const off = useLevel(dmOf(key)) === "off";
  if (!shown) return null;
  const name = agent.name;
  const now = settle(own);
  const sound = NOTICE_SOUNDS.find((s) => s === own.sound) ?? "tone";
  const change = (patch: AgentNotice) => setAgentNotice(key, patch);
  return (
    <section id="notices" className="agent-section" aria-labelledby="notices-head">
      <h2 id="notices-head">Notifications</h2>
      <p className="small faint">
        When {name} has something to tell you right now, such as “all the PRs are merged”, it can pop up like a reminder. There is no Snooze: you Open it or
        Dismiss it.
      </p>
      {!prefs ? (
        <p className="small faint" role={problem ? "alert" : undefined}>
          {problem ?? `Reading how you want ${name}’s notifications…`}
        </p>
      ) : (
        <div className="ability-card">
          <SwitchRow
            label={`Let ${name} notify me`}
            sub={
              off
                ? `Off. Nothing ${name} sends pops up, makes a sound or is read out: it waits, unread, in the conversation. Reminders you set still ring, as Reminders says; job results don’t. Sessions ${name} runs go quiet too; one you run yourself has its own switch: right-click it, Notifications.`
                : `On. Turn it off and nothing ${name} sends pops up, makes a sound or is read out: it waits, unread, in the conversation. Reminders you set still ring.`
            }
            on={!off}
            onChange={(on) => {
              if (on) turnedOn(key);
              if (mutedOnHub(key) === on) save({ muted: !on });
            }}
          />
          {!off && (
            <div className="agent-alarm-fields notice-fields">
              <div className="set-group alarm-wide">
                <span className="set-label">Where {name}’s notifications go</span>
                <Check label="Pop up in Desk" hint="this is the pop-up below" on={now.ring} onChange={(ring) => change({ ring })} />
                <Check label="Also send me a Slack message" hint={`your DM with ${name}, as a reminder falls back to`} on={prefs.slack_copy} onChange={(slack_copy) => save({ slack_copy })} />
                <Check label="Say it on my phone’s voice device" hint={`only when you asked ${name} from there`} on={prefs.voice_copy} onChange={(voice_copy) => save({ voice_copy })} />
              </div>
              {now.ring && (
                <>
                  <Spots value={now.position} onPick={(position) => change({ position })} />
                  <div className="set-group">
                    <Segmented label="Size" options={SIZES.map((s) => [s, SIZE_LABEL[s]])} value={now.size} onPick={(size) => change({ size })} />
                    <label className="set-label" htmlFor={`${key}-notice-screen`}>
                      On which screen
                    </label>
                    <select id={`${key}-notice-screen`} value={now.screen} onChange={(e) => change({ screen: SCREENS.find((s) => s === e.target.value) })}>
                      {SCREENS.map((s) => (
                        <option key={s} value={s}>
                          {SCREEN_LABEL[s]}
                        </option>
                      ))}
                    </select>
                    <Check label="Show over full-screen apps" on={now.overFullScreen} onChange={(overFullScreen) => change({ overFullScreen })} />
                  </div>
                  <div className="set-group alarm-wide">
                    <Segmented label="What you hear" options={NOTICE_SOUNDS.map((s) => [s, soundLabel(s, name)])} value={sound} onPick={(sound) => change({ sound })} />
                    <span className="small faint">Sounds once. A notification doesn’t keep ringing: it waits, silent, until you answer it.</span>
                  </div>
                  {sound === "tone" && <Tones agent={name} value={now.tone} onPick={(tone) => change({ tone })} />}
                </>
              )}
              <Quiet name={name} prefs={prefs} save={save} />
              <div className="set-group">
                <span className="set-label">At most, per hour</span>
                <Stepper label="Notifications an hour" value={prefs.per_hour} least={1} most={MAX_PER_HOUR} onChange={(per_hour) => save({ per_hour })} />
                <span className="set-label">Of those, important</span>
                <Stepper
                  label="Important notifications an hour"
                  value={prefs.important_per_hour}
                  least={1}
                  most={Math.min(MAX_IMPORTANT_PER_HOUR, prefs.per_hour)}
                  onChange={(important_per_hour) => save({ important_per_hour })}
                />
                <span className="small faint">Past that, {name} is told to stop, and the rest show in History by their title alone.</span>
              </div>
              <div className="field-row alarm-wide">
                <button type="button" className="btn" onClick={() => tryNotice(agent, own)}>
                  Try it now
                </button>
                <span className="small faint">Pops up a test notification where you chose, with this sound. It isn’t sent to {name}’s hub or counted.</span>
                <SeeHistory agent={agent} />
              </div>
            </div>
          )}
          {off && (
            <div className="field-row notice-muted-history">
              <span className="small faint">What {name} sent while muted is kept for you.</span>
              <SeeHistory agent={agent} />
            </div>
          )}
          {problem && (
            <p className="small notice-problem" role="alert">
              {problem}
            </p>
          )}
        </div>
      )}
      <p className="notice-kept small">
        Where it pops up, size and sound are kept on this computer, as Reminders’ are. Muting, quiet hours, Slack and the hourly limit are
        kept on {name}’s hub, so they hold on every computer you use.
      </p>
    </section>
  );
}
