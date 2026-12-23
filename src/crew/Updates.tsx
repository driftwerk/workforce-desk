import { useEffect, useId, useMemo, useRef, useState, type Ref } from "react";
import { useChat } from "../chat/store";
import { splitKey } from "../chat/thread";
import { agentKey, type Agent } from "../chat/types";
import { bossOf } from "../hub/client";
import type { BossUpdates } from "../hub/types";
import { useDesk } from "../hub/store";
import { readBossUpdates, useBossUpdates } from "../rooms/bossState";
import { useUi } from "../shell/ui";
import { radioKeys } from "../ui/Dialog";
import { plainError } from "../ui/plainError";
import { SwitchRow } from "../ui/SwitchRow";
import { useEdited } from "../ui/useEdited";
import { useAgentConfigs } from "./agentBrain";
import { oversightOf } from "./oversight";
import {
  type Cadence,
  type CadenceChange,
  type Offered,
  cadenceOf,
  changed,
  DECIDED,
  EVERY,
  MOVES,
  NEEDS_ROUNDUP_AT,
  offeredBy,
  parallelOffered,
  POINTERS,
  presetOf,
  problemOf,
  readCadence,
  readUpdates,
  ROUTES,
  setAgentCadence,
  summaryOf,
  wireOf,
  WORKING_NOTES,
} from "./cadence";

// How and when the boss tells you what happened: the card beside its chat
// (what it does now, the next roundup, Roundup now) and the same settings in
// full under Settings. A classic boss's are its config's
// `[oversight.updates]`, which the hub reads at once; a boss that runs as
// one conversation's are what its hub's updates API answers, changed only
// through it, and offer only what that hub understands. The boss changes
// them itself when you say so in its chat.

type Status = { state: "idle" | "saving" | "saved" } | { state: "failed"; problem: string };

/** A boss's update settings as shown, and what goes with them. */
interface Updates {
  cadence: Cadence;
  offered: Offered;
  save: (change: CadenceChange) => void;
  status: Status;
  /** What the hub refuses in a classic boss's config, said, not hidden: a
   *  conversation boss's were taken by its hub. */
  refused: string | null;
  /** When the next roundup comes: null with none to come, undefined while
   *  unknown. */
  next: string | null | undefined;
  /** What waits for the roundup, is kept for asking, and needs you; none
   *  from a classic boss. */
  held: BossUpdates["held"] | null;
  /** Your own settings over its owner's defaults. */
  person: boolean;
  /** Asks for a roundup now: what the hub says when there's nothing new. */
  roundupNow: () => Promise<string | null>;
}

/** `server`, the settings as they stand, shown with the changes on their
 *  way through `write`, one at a time, which answers with what then stands:
 *  until the last lands, what's shown is ours, then what it answered; one
 *  refused puts back what stands. A change the hub would refuse is said
 *  and never sent. */
function useWrites(server: Cadence | null, write: (change: CadenceChange) => Promise<Cadence>) {
  const [status, setStatus] = useState<Status>({ state: "idle" });
  const [shown, setShown] = useState<Cadence | null>(null);
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  const pending = useRef(0);
  const standing = useRef(server);
  standing.current = server;
  useEffect(() => {
    if (server && pending.current === 0) setShown(server);
  }, [server]);
  const save = (change: CadenceChange) => {
    if (!shown) return;
    const next = changed(shown, change);
    const problem = problemOf(next);
    if (problem) return setStatus({ state: "failed", problem });
    setShown(next);
    setStatus({ state: "saving" });
    pending.current += 1;
    const done = writes.current.then(() => write(change));
    writes.current = done.catch(() => {});
    done.then(
      (stands) => {
        pending.current -= 1;
        if (pending.current > 0) return;
        setShown(stands);
        setStatus({ state: "saved" });
      },
      (e: unknown) => {
        pending.current -= 1;
        setStatus({ state: "failed", problem: plainError(e) });
        if (pending.current === 0 && standing.current) setShown(standing.current);
      },
    );
  };
  return { shown, save, status };
}

const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

/** When a classic boss's next roundup comes by `cadence`, as its hub says:
 *  read now and each minute; null while unknown, or on an older hub. */
function useNextRoundup(agent: Agent, cadence: Cadence | null): string | null | undefined {
  const hub = useDesk((s) => s.hub);
  const [next, setNext] = useState<string | null | undefined>(undefined);
  const said = cadence ? JSON.stringify(cadence) : "";
  useEffect(() => {
    if (!hub || !said) return;
    let live = true;
    const read = () =>
      void hub.updatesOf(agent.id).then(
        (u) => live && setNext(u ? u.nextRoundup : undefined),
        () => live && setNext(undefined),
      );
    read();
    const every = window.setInterval(read, 60_000);
    return () => {
      live = false;
      window.clearInterval(every);
    };
  }, [hub, agent.id, said]);
  return next;
}

const CLASSIC = offeredBy([]);

/** A classic boss's updates, as its config says; none until read, or for
 *  an agent that doesn't oversee. */
function useConfigUpdates(agent: Agent): Updates | null {
  const hub = useDesk((s) => s.hub);
  const key = agentKey(agent);
  const config = useAgentConfigs((s) => s.configs[key]);
  const put = useAgentConfigs((s) => s.put);
  useEffect(() => {
    if (hub && config === undefined) void useAgentConfigs.getState().load(hub, agent);
  }, [hub, config, agent]);
  const server = useMemo(() => (config === undefined ? null : cadenceOf(config)), [config]);
  const { shown, save, status } = useWrites(server, async (change) => {
    if (!hub) throw new Error("Desk isn’t connected to its hub.");
    const toml = await setAgentCadence(hub, agent.id, (c) => changed(c, change));
    put(key, toml);
    return cadenceOf(toml);
  });
  if (!hub || !shown || config === undefined || !oversightOf(config).enabled) return null;
  return {
    cadence: shown,
    offered: CLASSIC,
    save,
    status,
    refused: readCadence(config).problem,
    next: undefined,
    held: null,
    person: false,
    roundupNow: async () => {
      await hub.roundupNow(agent.id);
      return null;
    },
  };
}

/** The updates of `boss`, the conversation key of `agent`'s, as its hub
 *  answers them; none where it doesn't (a hub older than them). */
function useConversationUpdates(agent: Agent, boss: string): Updates | null {
  const hub = useChat((s) => s.hubs.find((h) => h.id === agent.hubId));
  const updates = useBossUpdates(boss, hub, agent.id, true);
  const server = useMemo(() => (updates ? readUpdates(updates.settings).cadence : null), [updates]);
  const of = () => {
    if (!hub) throw new Error("Desk isn’t connected to its hub.");
    return bossOf(hub, agent.id, splitKey(boss).boss?.scope);
  };
  const { shown, save, status } = useWrites(server, async (change) => {
    const stands = await of().setUpdates(wireOf(change));
    readBossUpdates.known(boss, stands);
    return readUpdates(stands.settings).cadence;
  });
  if (!updates || !shown) return null;
  return {
    cadence: shown,
    offered: offeredBy(updates.options),
    save,
    status,
    refused: null,
    next: updates.nextRoundup,
    held: updates.held,
    person: updates.store === "person",
    roundupNow: async () => {
      const asked = await of().roundupNow();
      if (hub) void readBossUpdates(boss, hub, agent.id);
      return "nothing" in asked ? asked.nothing : null;
    },
  };
}

/** The hub won't take the settings: why, and that until it's fixed the
 *  boss oversees nothing (the hub reads no oversight from them). */
function Refused({ problem }: { problem: string }) {
  return (
    <p className="small state-blocked" role="alert">
      {problem} Until that’s fixed this agent isn’t overseeing anything. Choosing here writes it afresh.
    </p>
  );
}

/** One of `choices`, side by side as a radio group: tiles of each one's
 *  name and what it means where it says, else pills of its name. The
 *  chosen one stands out; arrow keys move the choice. */
export function Choices<K extends string>({
  label,
  choices,
  chosen,
  onPick,
  className,
}: {
  label: string;
  choices: readonly { key: K; title: string; about?: string }[];
  chosen: K | null;
  onPick: (key: K) => void;
  className: string;
}) {
  const ids = useId();
  const current = choices.findIndex((c) => c.key === chosen);
  return (
    <div className={className} role="radiogroup" aria-label={label}>
      {choices.map((c, i) => (
        <button
          key={c.key}
          type="button"
          role="radio"
          className={c.about ? "upd-preset" : undefined}
          aria-checked={chosen === c.key}
          tabIndex={i === Math.max(current, 0) ? 0 : -1}
          onKeyDown={(k) => radioKeys(k, choices, current, (next) => onPick(next.key))}
          aria-labelledby={c.about ? `${ids}-${c.key}` : undefined}
          aria-describedby={c.about ? `${ids}-${c.key}-about` : undefined}
          onClick={() => onPick(c.key)}
        >
          {c.about ? (
            <>
              <span id={`${ids}-${c.key}`} className="upd-preset-name">
                {c.title}
              </span>
              <span id={`${ids}-${c.key}-about`} className="upd-preset-about">
                {c.about}
              </span>
            </>
          ) : (
            c.title
          )}
        </button>
      ))}
    </div>
  );
}

/** The presets offered, as tiles: each its name and what it means. */
function Presets({ updates, wide = false }: { updates: Updates; wide?: boolean }) {
  return (
    <Choices
      label="How you hear from it"
      choices={updates.offered.presets}
      chosen={presetOf(updates.cadence)}
      onPick={(preset) => updates.save({ preset })}
      className={`upd-presets${wide ? " upd-presets-wide" : ""}`}
    />
  );
}

function Failed({ status }: { status: Status }) {
  if (status.state !== "failed") return null;
  return (
    <p className="small state-blocked" role="alert">
      {status.problem}
    </p>
  );
}

/** "Roundup now": asked, it says it's on its way, or that nothing is new. */
function RoundupNow({ updates }: { updates: Updates }) {
  const [asked, setAsked] = useState<{ state: "idle" | "asking" | "asked" } | { state: "said"; text: string } | { state: "failed"; problem: string }>({
    state: "idle",
  });
  if (updates.cadence.roundup === "never") return null;
  const ask = async () => {
    setAsked({ state: "asking" });
    try {
      const nothing = await updates.roundupNow();
      setAsked(nothing ? { state: "said", text: nothing } : { state: "asked" });
    } catch (e) {
      setAsked({ state: "failed", problem: plainError(e) });
    }
  };
  return (
    <>
      <button type="button" className="btn btn-sm btn-signal" disabled={asked.state === "asking"} onClick={() => void ask()}>
        Roundup now
      </button>
      {asked.state === "asked" && (
        <p className="faint small upd-asked" role="status">
          It’s on its way.
        </p>
      )}
      {asked.state === "said" && (
        <p className="faint small upd-asked" role="status">
          {asked.text}
        </p>
      )}
      {asked.state === "failed" && (
        <p className="small state-blocked upd-asked" role="alert">
          {asked.problem}
        </p>
      )}
    </>
  );
}

/** What waits since the last roundup: held for it, kept for asking, and
 *  what needs you. */
function Held({ held }: { held: BossUpdates["held"] }) {
  const head = useId();
  const counts = [
    { n: held.roundup, said: "held for it", tone: "" },
    { n: held.kept, said: "kept for asking", tone: "" },
    { n: held.needsYou, said: held.needsYou === 1 ? "needs you" : "need you", tone: " upd-held-needs" },
  ];
  return (
    <section className="upd-held" aria-labelledby={head}>
      <span className="upd-held-label" id={head}>
        Since the last roundup
      </span>
      <ul className="upd-held-counts">
        {counts.map((c) => (
          <li key={c.said}>
            <b className={`upd-held-n${c.tone}`}>{c.n}</b> {c.said}
          </li>
        ))}
      </ul>
      <span className="faint small">Held messages are never lost: they go into the next roundup.</span>
    </section>
  );
}

/** The card beside the boss's chat, for its updates. */
function Card({ agent, updates, onHide, hideRef }: { agent: Agent; updates: Updates; onHide?: () => void; hideRef?: Ref<HTMLButtonElement> }) {
  const setAgentTab = useUi((u) => u.setAgentTab);
  const head = useId();
  const { cadence, next } = updates;
  return (
    <aside className="upd-card" aria-labelledby={head}>
      <div className="upd-card-head">
        <h2 id={head}>Updates</h2>
        {cadence.roundup === "never" ? (
          <span className="faint small upd-card-next">Roundups off</span>
        ) : (
          next && <span className="faint small upd-card-next">Next roundup {clock(next)}</span>
        )}
        {onHide && (
          <button ref={hideRef} type="button" className="icon-btn-sm upd-card-hide" aria-label="Hide updates" title="Hide updates" onClick={onHide}>
            <svg width="12" height="12" viewBox="0 0 14 14" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
              <path d="M3 3l8 8M11 3l-8 8" />
            </svg>
          </button>
        )}
      </div>
      <Presets updates={updates} />
      {presetOf(cadence) === null && <p className="faint small">Custom</p>}
      {updates.refused && <Refused problem={updates.refused} />}
      {!updates.refused && (
        <ul className="upd-summary">
          {summaryOf(cadence, updates.offered).map((l) => (
            <li key={l.label}>
              <b>{l.label}</b>
              {l.text && ` ${l.text}`}
            </li>
          ))}
        </ul>
      )}
      <div className="upd-card-actions">
        <RoundupNow updates={updates} />
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAgentTab(agentKey(agent), "settings")}>
          Change…
        </button>
      </div>
      {updates.held && <Held held={updates.held} />}
      <Failed status={updates.status} />
      <p className="faint small">
        You can also just say it in the chat: “only tell me when something’s finished”, “nothing overnight”
        {updates.offered.workingNotes ? ", “stop the working notes”" : ""}. {agent.name} changes this and says what it changed.
      </p>
    </aside>
  );
}

function ConfigCard(props: { agent: Agent; onHide?: () => void; hideRef?: Ref<HTMLButtonElement> }) {
  const updates = useConfigUpdates(props.agent);
  const next = useNextRoundup(props.agent, updates?.cadence ?? null);
  return updates && <Card {...props} updates={{ ...updates, next }} />;
}

function ConversationCard({ boss, ...props }: { agent: Agent; boss: string; onHide?: () => void; hideRef?: Ref<HTMLButtonElement> }) {
  const updates = useConversationUpdates(props.agent, boss);
  return updates && <Card {...props} updates={updates} />;
}

/** The card beside the boss's chat: its updates in a few lines, the
 *  presets, Roundup now, and the way to the settings in full. `boss`: the
 *  key of its conversation, for a boss that runs as one. */
export function UpdatesCard({ boss, ...props }: { agent: Agent; boss?: string; onHide?: () => void; hideRef?: Ref<HTMLButtonElement> }) {
  return boss ? <ConversationCard {...props} boss={boss} /> : <ConfigCard {...props} />;
}

/** Whether `agent` opens a channel for each piece of work, and what goes
 *  with them: what main shows of their updates, your words about their
 *  work in main, and how many work at once. */
function WorkChannels({ agent, updates }: { agent: Agent; updates: Updates }) {
  const { cadence, save } = updates;
  const on = cadence.channels === "on";
  return (
    <>
      <fieldset className="oversee-card upd-field upd-channels">
        <legend>Work channels</legend>
        <SwitchRow
          label="A channel for each piece of work"
          sub={`Everything about one piece of work (${agent.name}’s messages, questions, the session’s updates) goes to its own channel in the Work list. Off: everything stays in one conversation, as before.`}
          on={on}
          onChange={(next) => save({ set: { channels: next ? "on" : "off" } })}
        />
        {on && (
          <>
            <div className="upd-channels-part">
              <b>What the main chat shows of each update</b>
              <Choices
                label="What the main chat shows of each update"
                choices={POINTERS}
                chosen={cadence.pointers ?? "line"}
                onPick={(pointers) => save({ set: { pointers } })}
                className="seg upd-every"
              />
              <span className="oversee-sub">A question that needs you always comes with its buttons, as your Needs you setting allows.</span>
            </div>
            <div className="upd-channels-part">
              <b>When you write about a piece of work in the main chat</b>
              <Choices
                label="When you write about a piece of work in the main chat"
                choices={MOVES}
                chosen={cadence.moves}
                onPick={(moves) => save({ set: { moves } })}
                className="upd-presets upd-presets-wide"
              />
            </div>
            <div className="upd-channels-part">
              <b>Channels working at once</b>
              <Choices
                label="Channels working at once"
                choices={parallelOffered(cadence.maxParallel).map((n) => ({ key: String(n), title: String(n) }))}
                chosen={String(cadence.maxParallel)}
                onPick={(n) => save({ set: { maxParallel: Number(n) } })}
                className="seg upd-every"
              />
              <span className="oversee-sub">
                Each channel is its own conversation and runs beside main. More at once finishes sooner and uses your plan faster; the main chat never waits
                for a slot.
              </span>
            </div>
          </>
        )}
      </fieldset>
      <span className="oversee-sub">
        Turning channels off: each channel finishes what it’s doing and hands its work back to the main chat, which carries on with it. Their history stays
        readable as threads and in search. Turn them back on and each channel takes its work back where it left off.
      </span>
    </>
  );
}

/** When the morning roundup of what needs you comes, or none. */
function NeedsRoundupTime({ updates }: { updates: Updates }) {
  const { cadence, save } = updates;
  const [at, setAt] = useEdited(cadence.needsYouRoundup ?? NEEDS_ROUNDUP_AT);
  return (
    <fieldset className="oversee-card upd-field">
      <legend>Morning roundup of what needs you</legend>
      <label className="oversee-check">
        <input type="checkbox" checked={!!cadence.needsYouRoundup} onChange={(e) => save({ set: { needsYouRoundup: e.target.checked ? at : null } })} />
        <span className="oversee-check-text">Each morning, one message of everything waiting on me</span>
      </label>
      {cadence.needsYouRoundup && (
        <div className="upd-quiet">
          <input
            type="time"
            aria-label="Morning roundup at"
            value={at}
            onChange={(e) => setAt(e.target.value)}
            onBlur={() => at && at !== cadence.needsYouRoundup && save({ set: { needsYouRoundup: at } })}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
        </div>
      )}
    </fieldset>
  );
}

/** Settings › Updates for `updates`, in full; `place`: the group they
 *  are of. */
function Settings({ agent, updates, place }: { agent: Agent; updates: Updates; place?: string }) {
  const ids = useId();
  const { cadence, save, status, offered } = updates;
  const [quiet, setQuiet] = useState(cadence.quiet ?? { from: "22:00", until: "07:00" });
  useEffect(() => {
    if (cadence.quiet) setQuiet(cadence.quiet);
  }, [cadence.quiet?.from, cadence.quiet?.until]);
  return (
    <section className="oversee-part upd-settings" aria-labelledby={`${ids}-h`} id="updates-settings">
      <h3 id={`${ids}-h`}>Updates{place ? ` in ${place}` : ""}</h3>
      <span className="oversee-sub">
        How and when {agent.name} tells you what happened. Every update is written the same way: sentences with context, numbers in brackets, a link to the
        session.
      </span>
      {updates.person && <span className="oversee-sub">Just for you; the boss’s defaults are its owner’s.</span>}
      <Presets updates={updates} wide />
      {presetOf(cadence) === null && <span className="oversee-sub">Custom</span>}
      {updates.refused && <Refused problem={updates.refused} />}

      <div className="oversee-card">
        <table className="upd-table">
          <thead>
            <tr>
              <th scope="col">What happened</th>
              {ROUTES.map((r) => (
                <th scope="col" key={r.key}>
                  {r.title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {offered.rows.map((row) => (
              <tr key={row.key}>
                <th scope="row">
                  <span className="upd-row-name">
                    <b>{row.title}</b>
                    <span className="oversee-sub">{row.about}</span>
                  </span>
                </th>
                {ROUTES.map((r) => {
                  const off = row.key === "needs_you" && r.key === "ask";
                  return (
                    <td key={r.key}>
                      {off && !offered.needsYouOff ? (
                        <span className="faint">
                          <span aria-hidden="true">—</span>
                          <span className="sr-only">Not offered</span>
                        </span>
                      ) : (
                        <label className="upd-cell">
                          <input
                            type="radio"
                            className="upd-radio"
                            name={`${ids}-${row.key}`}
                            aria-label={`${row.title}: ${off ? "Off" : r.title}`}
                            checked={cadence[row.key] === r.key}
                            onChange={() => save({ set: { [row.key]: r.key } })}
                          />
                          {off && <span className="small">Off</span>}
                        </label>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {offered.needsYouOff && (
        <span className="oversee-sub">Needs you Off: cards wait on the Floor and are counted in the roundup; nothing pings you. A reply to what you just said always comes.</span>
      )}

      {offered.workingNotes && (
        <fieldset className="upd-field upd-choices">
          <legend>Working notes</legend>
          <span className="oversee-sub">The short notes {agent.name} writes while sessions work: what it looked at, what it started, what it’s waiting on.</span>
          <Choices
            label="Which working notes show"
            choices={WORKING_NOTES}
            chosen={cadence.workingNotes}
            onPick={(workingNotes) => save({ set: { workingNotes } })}
            className="upd-presets upd-presets-wide"
          />
          <span className="oversee-sub">Hidden notes stay searchable, and the roundup sums them up.</span>
        </fieldset>
      )}
      {offered.channels && <WorkChannels agent={agent} updates={updates} />}

      <fieldset className="upd-field upd-choices">
        <legend>Roundup</legend>
        <Choices label="Roundup every" choices={EVERY} chosen={cadence.roundup} onPick={(roundup) => save({ set: { roundup } })} className="seg upd-every" />
        <span className="oversee-sub">Skipped when nothing happened. A roundup starts with one line saying what matters most.</span>
      </fieldset>

      {offered.needsYouRoundup && <NeedsRoundupTime updates={updates} />}

      <fieldset className="oversee-card upd-field">
        <legend>Quiet hours</legend>
        <label className="oversee-check">
          <input type="checkbox" checked={!!cadence.quiet} onChange={(e) => save({ set: { quiet: e.target.checked ? quiet : null } })} />
          <span className="oversee-check-text">Hold updates overnight</span>
        </label>
        {cadence.quiet && (
          <div className="upd-quiet">
            <input
              type="time"
              aria-label="Quiet from"
              value={quiet.from}
              onChange={(e) => setQuiet({ ...quiet, from: e.target.value })}
              onBlur={() => quiet.from && quiet.from !== quiet.until && save({ set: { quiet } })}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            />
            <span>to</span>
            <input
              type="time"
              aria-label="Quiet until"
              value={quiet.until}
              onChange={(e) => setQuiet({ ...quiet, until: e.target.value })}
              onBlur={() => quiet.until && quiet.from !== quiet.until && save({ set: { quiet } })}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            />
          </div>
        )}
        {cadence.quiet && (
          <label className="oversee-check">
            <input type="checkbox" checked={cadence.quietNeedsYou} onChange={(e) => save({ set: { quietNeedsYou: e.target.checked } })} />
            <span className="oversee-check-text">Still tell me at once if something needs me</span>
          </label>
        )}
      </fieldset>

      <fieldset className="oversee-card upd-field">
        <legend>Decisions {agent.name} made without you</legend>
        {DECIDED.map((d) => (
          <label key={d.key} className="oversee-check">
            <input type="radio" name={`${ids}-decided`} checked={cadence.decisions === d.key} onChange={() => save({ set: { decisions: d.key } })} />
            <span className="oversee-check-text">{d.title}</span>
          </label>
        ))}
        <span className="oversee-sub">
          Important = it merged, released, deleted, spent, overrode a session, or set something to happen later. Each comes with one line of why; ask “why?” or
          “what else did you decide?” for the rest.
        </span>
      </fieldset>

      {status.state === "saved" && (
        <span className="oversee-sub" role="status">
          Saved.
        </span>
      )}
      <Failed status={status} />
    </section>
  );
}

function ConfigSettings({ agent }: { agent: Agent }) {
  const updates = useConfigUpdates(agent);
  return updates && <Settings agent={agent} updates={updates} />;
}

function ConversationSettings({ agent, boss, place }: { agent: Agent; boss: string; place?: string }) {
  const updates = useConversationUpdates(agent, boss);
  return updates && <Settings agent={agent} updates={updates} place={place} />;
}

/** Settings › Updates: the same, in full. `boss`: the key of its
 *  conversation, for a boss that runs as one, of group `place` when it
 *  runs one of yours. */
export function UpdatesSettings({ agent, boss, place }: { agent: Agent; boss?: string; place?: string }) {
  return boss ? <ConversationSettings agent={agent} boss={boss} place={place} /> : <ConfigSettings agent={agent} />;
}
