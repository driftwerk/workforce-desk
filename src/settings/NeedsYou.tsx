import { useCallback, useEffect, useId, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { NEEDS_SOURCES_FEATURE, sourcesOf, type Loudness, type NeedsFrom, type Scope, type SourceChange, type SourceSetting } from "../needs/api";
import { LOUDNESS_WORDS, SOURCE_WORDS } from "../needs/words";
import { plainError } from "../ui/plainError";
import { SwitchRow } from "../ui/SwitchRow";
import { useEdited } from "../ui/useEdited";

/** The lists of names a source's scope keeps. */
type ListField = keyof Pick<Scope, "accounts" | "people" | "channels" | "boards">;

/** Which lists each source takes, what each is called, and what empty means. */
const LISTS: Partial<Record<NeedsFrom, { field: ListField; label: string; empty: string }[]>> = {
  email: [
    { field: "accounts", label: "Accounts", empty: "Every connected account" },
    { field: "people", label: "Only from", empty: "Anyone" },
  ],
  slack: [
    { field: "channels", label: "Channels", empty: "No channels" },
    { field: "people", label: "Only from", empty: "Anyone" },
  ],
  calendar: [{ field: "accounts", label: "Accounts", empty: "Every connected account" }],
  tickets: [{ field: "boards", label: "Boards", empty: "Every board" }],
};

/** Names as typed, comma-separated: trimmed, the empty ones gone. */
export const namesOf = (typed: string): string[] =>
  typed
    .split(",")
    .map((n) => n.trim())
    .filter(Boolean);

/** Settings → Needs you: where your Needs you list looks, on each
 *  workspace that keeps one, each source on or off, which of its items
 *  count, and how loudly they reach you. */
export function NeedsYou() {
  const hubs = useChat(useShallow((s) => s.hubs.filter((h) => s.hubFeatures[h.id]?.has(NEEDS_SOURCES_FEATURE))));
  return (
    <section className="settings-pane needs-settings" aria-label="Needs you">
      <h1 className="display-lg">Needs you</h1>
      <p className="muted">Where Needs you looks for what waits on you, and how loudly each kind reaches you.</p>
      {hubs.length === 0 ? (
        <p className="muted small">None of your workspaces keeps a Needs you list yet. Update its hub to set where it looks.</p>
      ) : (
        hubs.map((hub) => <HubSources key={hub.id} hub={hub} named={hubs.length > 1} />)
      )}
    </section>
  );
}

/** Every source of `hub`'s list, read when shown. */
function HubSources({ hub, named }: { hub: HubAccount; named: boolean }) {
  const [sources, setSources] = useState<SourceSetting[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ from: NeedsFrom; why: string } | null>(null);
  const [saving, setSaving] = useState<NeedsFrom | null>(null);

  const load = useCallback(async () => {
    try {
      setSources(await sourcesOf(hub).list());
      setProblem(null);
    } catch (e) {
      setProblem(plainError(e));
    }
  }, [hub]);
  useEffect(() => void load(), [load]);

  const change = async (from: NeedsFrom, c: SourceChange) => {
    setSaving(from);
    try {
      const now = await sourcesOf(hub).set(from, c);
      setSources((s) => s?.map((x) => (x.from === from ? now : x)) ?? null);
      setRefused(null);
    } catch (e) {
      setRefused({ from, why: plainError(e) });
    } finally {
      setSaving(null);
    }
  };

  return (
    <section className="prov-section" aria-label={named ? hub.label : "Sources"}>
      {named && <h2 className="field-label">{hub.label}</h2>}
      {problem && (
        <p className="small state-blocked" role="alert">
          {problem}
        </p>
      )}
      {sources === null ? (
        !problem && <p className="faint small">Loading…</p>
      ) : (
        <div className="prov-list">
          {sources.map((s) => (
            <SourceRow
              key={s.from}
              source={s}
              saving={saving === s.from}
              refused={refused?.from === s.from ? refused.why : null}
              onChange={(c) => void change(s.from, c)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

/** What a source that makes no items yet says under its name. */
export const NOT_YET = "Desk doesn't collect from here yet; a later version will.";

/** One source: its switch, then how loudly and which of its items, and
 *  what the hub refused of its last change. */
function SourceRow({ source, saving, refused, onChange }: { source: SourceSetting; saving: boolean; refused: string | null; onChange: (c: SourceChange) => void }) {
  const words = SOURCE_WORDS[source.from];
  const sub = source.live ? words.what : `${words.what} ${NOT_YET}`;
  return (
    <div className="needs-source">
      <SwitchRow label={words.name} sub={sub} on={source.enabled} saving={saving} onChange={(enabled) => onChange({ enabled })} />
      {refused && (
        <p className="small state-blocked needs-source-refused" role="alert">
          {refused}
        </p>
      )}
      {source.enabled && (
        <div className="needs-source-scope">
          <div className="seg" role="radiogroup" aria-label={`How ${words.name.toLowerCase()} reach you`}>
            {(Object.keys(LOUDNESS_WORDS) as Loudness[]).map((l) => (
              <button key={l} type="button" role="radio" aria-checked={source.loudness === l} disabled={saving} onClick={() => source.loudness !== l && onChange({ loudness: l })}>
                {LOUDNESS_WORDS[l]}
              </button>
            ))}
          </div>
          {source.from === "slack" && (
            <>
              <SwitchRow label="Direct messages" on={source.scope.dms} saving={saving} onChange={(dms) => onChange({ dms })} />
              <SwitchRow label="@mentions" on={source.scope.mentions} saving={saving} onChange={(mentions) => onChange({ mentions })} />
            </>
          )}
          {(LISTS[source.from] ?? []).map((l) => (
            <NamesField key={l.field} label={l.label} empty={l.empty} names={source.scope[l.field]} saving={saving} onChange={(names) => onChange({ [l.field]: names })} />
          ))}
        </div>
      )}
    </div>
  );
}

/** A list of names, typed comma-separated, kept once the person leaves the
 *  field or presses Enter, when it changed. */
function NamesField({ label, empty, names, saving, onChange }: { label: string; empty: string; names: string[]; saving: boolean; onChange: (names: string[]) => void }) {
  const id = useId();
  const shown = names.join(", ");
  const [typed, setTyped] = useEdited(shown);
  const keep = () => {
    const now = namesOf(typed);
    if (now.join(", ") !== shown) onChange(now);
  };
  return (
    <div className="ability-row needs-names">
      <label className="ability-text" htmlFor={id}>
        <b>{label}</b>
      </label>
      <input
        id={id}
        type="text"
        value={typed}
        placeholder={empty}
        disabled={saving}
        onChange={(e) => setTyped(e.target.value)}
        onBlur={keep}
        onKeyDown={(e) => e.key === "Enter" && keep()}
      />
    </div>
  );
}
