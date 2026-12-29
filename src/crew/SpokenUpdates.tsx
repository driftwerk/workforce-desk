import { useId, useState } from "react";
import { useChat } from "../chat/store";
import { agentKey, type Agent } from "../chat/types";
import type { HubRef } from "../hub/net";
import type { VoiceSpec } from "../platform";
import { useSettings } from "../settings/store";
import type { MenuEntry } from "../ui/Menu";
import { MenuPicker } from "../ui/MenuPicker";
import { plainError } from "../ui/plainError";
import { SwitchRow } from "../ui/SwitchRow";
import { dmOf, useLevel } from "../unread/prefs";
import { LEVELS, levelOf, saidAt, SPEECH_FEATURE, SPOKEN, TOLD, type Spoken } from "../voice/updates";
import { speaks } from "../settings/voiceCatalog";
import { useVoiceChoices } from "../voice/choices";
import { voiceFor } from "../voice/route";
import { setSpoken, testUpdate, type Heard } from "../voice/useVoice";
import { useVoices, VoiceDialog } from "./VoiceDialog";

/** Whether `agent` tells you its updates out loud, which kinds, in which
 *  voice and when it stays quiet, where its hub writes them to be heard;
 *  and what one sounds like. */
export function SpokenUpdates({ agent, hub }: { agent: Agent; hub: HubRef | undefined }) {
  const key = agentKey(agent);
  const offered = useChat((s) => s.hubFeatures[agent.hubId]?.has(SPEECH_FEATURE) ?? false);
  const spoken = useSettings((s) => s.spokenUpdates[key] ?? null);
  const off = useLevel(dmOf(key)) === "off";
  if (!offered) return null;
  return (
    <section id="spoken" className="agent-section" aria-labelledby="spoken-head">
      <h2 id="spoken-head">Spoken updates</h2>
      <p className="small faint">Whether {agent.name} tells you out loud when something happens, and which kinds. Every agent has its own.</p>
      <SwitchRow
        label={`Say ${agent.name}’s updates out loud`}
        sub={
          spoken && off
            ? `On, but ${agent.name}’s notifications are off, so nothing is said until you turn them back on.`
            : spoken
              ? `On. Said in ${spoken.voice ? "the voice chosen below" : `${agent.name}’s voice`} through your speakers or headset.`
              : `Off. ${agent.name}’s updates are shown, never said.`
        }
        on={!!spoken}
        onChange={(on) => setSpoken(key, on ? SPOKEN : null)}
      />
      {spoken && <Choices agent={agent} hub={hub} spoken={spoken} />}
    </section>
  );
}

function Choices({ agent, hub, spoken }: { agent: Agent; hub: HubRef | undefined; spoken: Spoken }) {
  const key = agentKey(agent);
  const change = (to: Partial<Spoken>) => {
    const next = { ...spoken, ...to };
    setSpoken(key, next.said.length ? next : null);
  };
  const level = levelOf(spoken.said);
  const check = (on: boolean, label: string, to: (on: boolean) => Partial<Spoken>) => (
    <label className="oversee-check">
      <input type="checkbox" checked={on} onChange={(e) => change(to(e.target.checked))} />
      <span className="oversee-check-text">{label}</span>
    </label>
  );
  return (
    <>
      <div className="seg ability-seg" role="radiogroup" aria-label="How much they say">
        {LEVELS.map((l) => (
          <button key={l.level} type="button" role="radio" aria-checked={level === l.level} onClick={() => change({ said: saidAt(l.level) })}>
            {l.title}
          </button>
        ))}
      </div>
      <fieldset className="oversee-card upd-field">
        <legend>Which kinds</legend>
        {TOLD.map((t) => (
          <label key={t.kind} className="oversee-check">
            <input
              type="checkbox"
              checked={spoken.said.includes(t.kind)}
              onChange={(e) => change({ said: TOLD.map((k) => k.kind).filter((k) => (k === t.kind ? e.target.checked : spoken.said.includes(k))) })}
            />
            <span className="oversee-check-text">
              <b>{t.title}</b>
              <span className="small faint"> · {t.about}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="oversee-card upd-field">{check(spoken.brief, "Say each roundup as a short summary: a few sentences, not a list", (brief) => ({ brief }))}</div>
      <UpdateVoice agent={agent} spoken={spoken} onChange={(voice) => change({ voice })} />
      <fieldset className="oversee-card upd-field">
        <legend>Stay quiet</legend>
        {check(spoken.quietInCall, "While I’m in a call or talking to an agent", (quietInCall) => ({ quietInCall }))}
        {check(spoken.quietAtNight, "From 22:00 to 07:00, unless it needs me", (quietAtNight) => ({ quietAtNight }))}
        {check(spoken.waitTurn, "While another agent is speaking: wait their turn", (waitTurn) => ({ waitTurn }))}
      </fieldset>
      <fieldset className="oversee-card upd-field">
        <legend>Start with</legend>
        {check(spoken.name, "Their name, so I know who’s talking", (name) => ({ name }))}
      </fieldset>
      <TestUpdate agent={agent} hub={hub} />
    </>
  );
}

/** The voice `agent`'s updates are said in: its own, or another. */
function UpdateVoice({ agent, spoken, onChange }: { agent: Agent; spoken: Spoken; onChange: (voice: VoiceSpec | null) => void }) {
  const agentVoices = useVoiceChoices((s) => s.agentVoices);
  const defaultVoice = useVoiceChoices((s) => s.defaultVoice);
  const theirs = voiceFor(agent, agentVoices, defaultVoice);
  const ownName = useVoiceName(theirs);
  const otherName = useVoiceName(spoken.voice ?? theirs);
  const ownLabel = `Their own voice (${ownName})`;
  const [choosing, setChoosing] = useState(false);
  const about = useId();
  const inUse: MenuEntry[] = spoken.voice ? [{ kind: "item", label: otherName, radio: true, checked: true }] : [];
  return (
    <div className="ability-row ability-row-center">
      <span className="ability-text">
        <b>Voice</b>
        <span id={about} className="ability-sub">
          The voice {agent.name}’s updates are said in.
        </span>
      </span>
      <MenuPicker
        label="Voice"
        chosen={spoken.voice ? otherName : ownLabel}
        describedBy={about}
        entries={[
          { kind: "item", label: ownLabel, radio: true, checked: !spoken.voice, onSelect: () => onChange(null) },
          ...inUse,
          { kind: "item", label: "Another voice…", onSelect: () => setChoosing(true) },
        ]}
      />
      {choosing && (
        <VoiceDialog
          title={`How ${agent.name}’s updates sound`}
          who={agent.name}
          current={spoken.voice}
          defaultVoice={theirs}
          offers={speaks}
          onUse={(spec) => onChange(spec)}
          onClose={() => setChoosing(false)}
        />
      )}
    </div>
  );
}

/** What `spec` is called: its voice's name, as its provider lists it. */
function useVoiceName(spec: VoiceSpec): string {
  const { voices } = useVoices(spec.provider);
  return voices.find((v) => v.id === spec.voice)?.name ?? spec.voice ?? spec.provider;
}

type Tried = { state: "idle" } | { state: "writing" } | ({ state: "playing" | "done" } & Heard) | { state: "failed"; problem: string };

const whyNot = (e: unknown): string => [e, ...(e instanceof Error && e.cause !== undefined ? [e.cause] : [])].map(plainError).join(" ");

/** Plays one of `agent`'s updates as it would be said, and shows it
 *  beside what it says. */
function TestUpdate({ agent, hub }: { agent: Agent; hub: HubRef | undefined }) {
  const [tried, setTried] = useState<Tried>({ state: "idle" });
  const busy = tried.state === "writing" || tried.state === "playing";
  const play = () => {
    if (!hub || busy) return;
    setTried({ state: "writing" });
    testUpdate(hub, agent, (heard) => setTried({ state: "playing", ...heard })).then(
      (heard) => setTried({ state: "done", ...heard }),
      (e: unknown) => setTried({ state: "failed", problem: whyNot(e) }),
    );
  };
  return (
    <div className="oversee-card spoken-test" aria-live="polite">
      <div className="spoken-test-head">
        <span>
          <b>How an update sounds</b>
          <br />
          <span className="small faint">Written for listening, by the same rules as their voice replies: no code, paths, links or punctuation read out.</span>
        </span>
        <button type="button" className="btn btn-signal" disabled={!hub || busy} aria-busy={busy} onClick={play}>
          {tried.state === "writing" ? "Writing it…" : tried.state === "playing" ? "Playing…" : "▶︎ Play a test update"}
        </button>
      </div>
      {(tried.state === "playing" || tried.state === "done") && (
        <div className="spoken-test-pair">
          <div className="spoken-test-raw">
            <span className="spoken-test-label">The update</span>
            <span className="mono">{tried.update}</span>
          </div>
          <div className="spoken-test-said">
            <span className="spoken-test-label">What {agent.name} says</span>
            <span>“{tried.said}”</span>
          </div>
        </div>
      )}
      {tried.state === "failed" && <p className="small state-blocked">{tried.problem}</p>}
    </div>
  );
}
