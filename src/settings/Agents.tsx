import { useCallback, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useSyncHubs } from "../board/syncStore";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { syncHubId } from "../hub/boardSync";
import { TALKS_HELD_FEATURE, talksOf, type GrantView, type TalkSettings } from "../talks/api";
import { inWords, keepsTalks, useTalks } from "../talks/store";
import { HubError } from "../hub/client";
import { PairMarks } from "../talks/TalkCard";
import { lastTalked, namesOf, scopeWords, type Names } from "../talks/words";
import { plainError } from "../ui/plainError";
import { SwitchRow } from "../ui/SwitchRow";
import "../styles/talks.css";

/** How long a revoke can be taken back, as the hub allows. */
export const UNDO_FOR_MS = 10 * 60_000;

/** How long a talk runs before it stops by itself, when you turn that on. */
export const STOP_AFTER = 30;

/** The hubs of your own machines, by the ids their talks know them by. */
export const ownHubsOf = (hubs: readonly HubAccount[]): string[] => hubs.filter((h) => h.machine).map((h) => syncHubId(h.id));

/** Your pairs, each grant as listed with those you revoked here kept in
 *  their place for Undo, newest first. */
export const pairRows = (grants: readonly GrantView[], revoked: Readonly<Record<string, GrantView>>): GrantView[] =>
  [...grants.filter((g) => !revoked[g.id]), ...Object.values(revoked)].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

/** Settings → Agents: on each workspace that keeps talks between agents,
 *  the pairs you allowed, and how new pairs ask and talks run. */
export function Agents() {
  const hubs = useChat(useShallow((s) => s.hubs.filter((h) => keepsTalks(s.hubFeatures, h.id))));
  return (
    <section className="settings-pane agents-settings" aria-label="Agents">
      <h1 className="display-lg">Agents</h1>
      <p className="muted">What your agents may do with agents on other hubs.</p>
      {hubs.length === 0 ? (
        <p className="muted small">None of your workspaces lets its agents talk to agents on other hubs yet. Update its hub to allow it.</p>
      ) : (
        hubs.map((hub) => <HubAgents key={hub.id} hub={hub} named={hubs.length > 1} />)
      )}
    </section>
  );
}

/** One pair: who, how long they may talk, about what, when last, and
 *  Revoke (Remove for a single talk's OK), or Undo once revoked here,
 *  where its hub holds the pair to its limits. */
function PairRow({ grant, names, gone, busy, onRevoke, onUndo }: { grant: GrantView; names: Names; gone: boolean; busy: boolean; onRevoke: () => void; onUndo: (() => void) | null }) {
  const { scope, sub } = gone ? { scope: "Revoked", sub: "just now" } : scopeWords(grant);
  return (
    <tr className={gone ? "talk-pair-gone" : undefined}>
      <td>
        <span className="talk-pair-who">
          <PairMarks names={names} />
          <span className="talk-card-title">
            <b>
              {names.agent} ↔ {names.peer}
            </b>
            <span className="small faint">
              {names.peer} is on {names.hub}
            </span>
          </span>
        </span>
      </td>
      <td>
        <span className="talk-card-title">
          <span className={gone ? "state-blocked" : undefined}>{scope}</span>
          <span className="small faint">{sub}</span>
        </span>
      </td>
      <td className="muted">{grant.topics.length ? grant.topics.join(", ") : "Nothing yet"}</td>
      <td className="faint">{lastTalked(grant.lastTalkedAt)}</td>
      <td className="talk-pair-act">
        {(!gone || onUndo) && (
          <button type="button" className="btn btn-sm" aria-disabled={busy} onClick={gone ? onUndo! : onRevoke} aria-label={`${gone ? "Undo revoking" : grant.scope === "once" ? "Remove" : "Revoke"} ${names.agent} and ${names.peer}`}>
            {gone ? "Undo" : grant.scope === "once" ? "Remove" : "Revoke"}
          </button>
        )}
      </td>
    </tr>
  );
}

/** Whether `hub` holds talks to the limits a request's card promises. */
const useHeld = (hub: HubAccount): boolean => useChat((s) => !!s.hubFeatures[hub.id]?.has(TALKS_HELD_FEATURE));

/** `hub`'s pairs and talk settings, read when shown and whenever its talks
 *  change. */
function HubAgents({ hub, named }: { hub: HubAccount; named: boolean }) {
  const [grants, setGrants] = useState<GrantView[] | null>(null);
  const [revoked, setRevoked] = useState<Record<string, GrantView>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const moved = useTalks((s) => s.lists[hub.id]);
  const settings = useTalks((s) => s.settings[hub.id]);
  const roster = useChat((s) => s.roster);
  const hubs = useChat((s) => s.hubs);
  const kept = useSyncHubs((s) => s.hubs);
  const held = useHeld(hub);
  const api = talksOf(hub);

  const load = useCallback(async () => {
    try {
      const [listed, rules] = await Promise.all([talksOf(hub).grants(), talksOf(hub).settings()]);
      setGrants(listed);
      useTalks.setState((s) => ({ settings: { ...s.settings, [hub.id]: rules } }));
    } catch (e) {
      setProblem(plainError(inWords(e)));
    }
  }, [hub]);
  useEffect(() => void load(), [load, moved]);

  const undoing = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = undoing.current;
    return () => timers.forEach(clearTimeout);
  }, []);
  const forget = (id: string) => {
    clearTimeout(undoing.current.get(id));
    undoing.current.delete(id);
    setRevoked(({ [id]: _was, ...rest }) => rest);
  };

  const change = async (id: string, go: () => Promise<void>) => {
    setBusy(id);
    setProblem(null);
    try {
      await go();
      await load();
    } catch (e) {
      setProblem(plainError(inWords(e)));
    }
    setBusy(null);
  };
  const revoke = (g: GrantView) =>
    change(g.id, async () => {
      await api.revoke(g.id);
      if (g.scope === "once") return setSaid("Removed. Its conversation has stopped.");
      setRevoked((r) => ({ ...r, [g.id]: g }));
      undoing.current.set(
        g.id,
        setTimeout(() => forget(g.id), UNDO_FOR_MS),
      );
      setSaid("Revoked. Any conversation that pair had open has stopped, and next time they will have to ask you again.");
    });
  const undo = (g: GrantView) =>
    change(g.id, async () => {
      try {
        await api.restore(g.id);
      } catch (e) {
        if (!(e instanceof HubError && (e.status === 404 || e.status === 422))) throw e;
        forget(g.id);
        throw e.status === 404 ? new Error("Too late to undo: allow the pair again when its agent next asks.") : e;
      }
      forget(g.id);
      setSaid("Allowed again. The conversations it stopped stay stopped.");
    });

  const rows = grants ? pairRows(grants, revoked) : null;
  const allowed = (grants ?? []).filter((g) => g.active && g.scope !== "once").length;
  return (
    <>
      <section className="prov-section talk-pairs-section" aria-labelledby={`pairs-${hub.id}`}>
        <div className="talk-pairs-head">
          <div>
            <h2 id={`pairs-${hub.id}`} className="field-label">
              {named ? `Agents may talk to, on ${hub.label}` : "Agents Desk may talk to"}
            </h2>
            <p className="small muted">Pairs you have allowed. Anyone not listed has to ask first, with a card in the chat.</p>
          </div>
          {grants && <span className="small faint">{allowed} allowed now</span>}
        </div>
        {problem && (
          <p className="small state-blocked" role="alert">
            {problem}
          </p>
        )}
        {rows === null ? (
          !problem && <p className="faint small">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="small muted">No pairs yet. When an agent asks to talk to another, its card in the chat lets you allow it.</p>
        ) : (
          <table className="talk-pairs">
            <thead>
              <tr>
                <th scope="col">Pair</th>
                <th scope="col">Allowed</th>
                <th scope="col">What they talk about</th>
                <th scope="col">Last talked</th>
                <th scope="col">
                  <span className="sr-only">Change</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((g) => (
                <PairRow
                  key={g.id}
                  grant={g}
                  names={namesOf(g, hub.id, roster, hubs, kept)}
                  gone={!!revoked[g.id]}
                  busy={busy === g.id}
                  onRevoke={() => void revoke(g)}
                  onUndo={held ? () => void undo(g) : null}
                />
              ))}
            </tbody>
          </table>
        )}
        <p className="small talk-pairs-said" role="status">
          {said}
        </p>
      </section>
      {settings && <TalkRules hub={hub} settings={settings} />}
    </>
  );
}

/** How new pairs ask, and how talks run: kept on `hub` as you change them. */
function TalkRules({ hub, settings }: { hub: HubAccount; settings: TalkSettings }) {
  const hubs = useChat((s) => s.hubs);
  const held = useHeld(hub);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const put = async (change: Partial<TalkSettings>) => {
    setSaving(true);
    setProblem(null);
    try {
      const now = await talksOf(hub).putSettings({ ...settings, ...change, ownHubs: ownHubsOf(hubs) });
      useTalks.setState((s) => ({ settings: { ...s.settings, [hub.id]: now } }));
    } catch (e) {
      setProblem(plainError(inWords(e)));
    }
    setSaving(false);
  };
  return (
    <div className="talk-rules">
      <section className="talk-rule" aria-labelledby={`ask-${hub.id}`}>
        <h2 id={`ask-${hub.id}`} className="field-label">
          When a new pair wants to talk
        </h2>
        <div className="move-opts" role="radiogroup" aria-labelledby={`ask-${hub.id}`}>
          <label className="move-opt">
            <input type="radio" name={`ask-${hub.id}`} checked={!settings.ownHubsFree} disabled={saving} onChange={() => void put({ ownHubsFree: false })} />
            <span className="need-opt">
              <b>Ask me every time</b>
              <span className="small muted">A card in the boss chat: Allow once, Allow for this pair, or No.</span>
            </span>
          </label>
          <label className="move-opt">
            <input type="radio" name={`ask-${hub.id}`} checked={settings.ownHubsFree} disabled={saving || !held} onChange={() => void put({ ownHubsFree: true })} />
            <span className="need-opt">
              <b>Allow agents on my own machines, ask for the rest</b>
              <span className="small muted">{held ? "Hubs on your own machines don’t need a card." : settings.ownHubsFree ? "You can switch this off. You can’t switch it back on until the workspace that keeps it is updated." : "The workspace that keeps these needs updating before you can choose this."}</span>
            </span>
          </label>
        </div>
      </section>
      <section className="talk-rule" aria-label="While they talk">
        <h2 className="field-label">While they talk</h2>
        <SwitchRow label="Show each conversation in the boss chat" on={settings.showInChat} saving={saving} onChange={(showInChat) => void put({ showInChat })} />
        <SwitchRow label="Tell me when an allowed pair starts talking" on={settings.tellOnStart} saving={saving} onChange={(tellOnStart) => void put({ tellOnStart })} />
        <SwitchRow
          label={`Stop a conversation after ${settings.stopAfterMinutes ?? STOP_AFTER} minutes`}
          on={settings.stopAfterMinutes !== null}
          saving={saving}
          onChange={(on) => void put({ stopAfterMinutes: on ? STOP_AFTER : null })}
        />
        <p className="small faint">{held && "Agents are told never to share keys, passwords or sign-ins, whatever is allowed here. "}Keys and passwords Desk recognises are taken out of what your agents send.</p>
        {problem && (
          <p className="small state-blocked" role="alert">
            {problem}
          </p>
        )}
      </section>
    </div>
  );
}
