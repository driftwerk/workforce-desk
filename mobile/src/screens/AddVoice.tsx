import { useEffect, useRef, useState, type FormEvent } from "react";
import { linkWithoutId, voiceIdFrom } from "../../../src/voice/voiceId";
import { useComputer } from "../computers";
import { useLive } from "../live";
import type { Computer } from "../native";
import { back } from "../nav";
import { partsOf } from "../keys";
import { placeOf } from "../places";
import { playSample, stopSample, Unplayed } from "../sample";
import { useSilence } from "../VoiceRows";
import { Bar, Button, Problem } from "../ui";
import { addVoice, chooseDefault, chooseVoice, DEFAULT, lookUp, noVoiceSince, ownOf, spokenIn, useSpeaker, type Lookup, type Provider, type Voices } from "../voices";
import { addKey, askedWords, cantSpeak, lookupWords, UNPLAYED } from "../voiceWords";
import { NoSpeaker, VoicesOf } from "./Sounds";

const WHERE: Readonly<Record<string, { find: string; like: string }>> = {
  fish_audio: { find: "Paste a voice’s link from fish.audio, yours or any public one, or its ID.", like: "https://fish.audio/m/…" },
  elevenlabs: { find: "Paste a voice’s link from elevenlabs.io, or its ID.", like: "https://elevenlabs.io/app/voice-library?voiceId=…" },
};

/** Any voice of a provider's, by its id: looked up and heard, then added, and
 *  given to the agent, or made the default, it is for. */
export function AddVoice({ computer: id, whose }: { computer: string; whose: string | null }) {
  const computer = useComputer(id);
  return (
    <main className="screen">
      <Bar title="Use a voice ID" note={computer?.name} />
      {computer ? <VoicesOf computer={computer}>{(voices) => <Adding computer={computer} voices={voices} whose={whose} />}</VoicesOf> : <NoSpeaker />}
    </main>
  );
}

/** What was found, and whether it was made to speak. */
interface Found {
  id: string;
  provider: string;
  lookup: Extract<Lookup, { state: "found" }>;
  speaks: boolean;
}

function Adding({ computer, voices, whose }: { computer: Computer; voices: Voices; whose: string | null }) {
  const at = whose === DEFAULT ? null : whose;
  const place = useSpeaker(at === null ? undefined : placeOf(partsOf(at).place))?.place;
  const own = at !== null && place !== undefined ? ownOf(voices, place, partsOf(at).id) : null;
  const providers = voices.providers.filter((p) => p.takesIds);
  const spoken = spokenIn(voices, own?.voice ?? null);
  const [providerId, setProvider] = useState((providers.find((p) => p.id === spoken.provider) ?? providers.find((p) => p.hasKey) ?? providers[0])?.id);
  const [pasted, setPasted] = useState("");
  /** What the person typed, once they did. */
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState<"looking" | "adding" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  const provider = providers.find((p) => p.id === providerId);
  const silence = useSilence(computer.id, { provider: providerId ?? "" });
  const asked = useRef(0);
  useEffect(
    () => () => {
      asked.current++;
    },
    [],
  );
  if (!provider) return null;

  const isOnline = computer.link === "online";
  const model = (spoken.provider === provider.id ? spoken.model : undefined) ?? provider.models[0]?.id;
  const hasNoId = linkWithoutId(pasted, provider.id);
  const id = voiceIdFrom(pasted, provider.id) ?? (hasNoId ? "" : pasted.trim());
  const shown = found?.id === id && found.provider === provider.id ? found : null;
  const mine = voices.custom.find((c) => c.provider === provider.id && c.id === id);
  const name = typed ?? mine?.name ?? shown?.lookup.name ?? "";
  const { find, like } = WHERE[provider.id] ?? { find: "Paste a voice’s ID.", like: "" };

  const changes = (change: () => void) => {
    asked.current++;
    stopSample();
    setBusy(null);
    setProblem(null);
    setFound(null);
    change();
  };

  /** Does `ask`, unless something was changed or left meanwhile; says `why` it
   *  failed. */
  const doing = async (step: "looking" | "adding", ask: (isMine: () => boolean) => Promise<void>, why: (e: unknown, isMine: () => boolean) => void) => {
    const mine = ++asked.current;
    const isMine = () => mine === asked.current;
    setBusy(step);
    setProblem(null);
    try {
      await ask(isMine);
    } catch (e) {
      console.warn("a voice wasn’t looked up or added:", e);
      why(e, isMine);
    }
    if (isMine()) setBusy(null);
  };

  const hears = async (isMine: () => boolean, of: Omit<Found, "speaks">) => {
    try {
      const isHeard = await playSample(computer.id, { provider: provider.id, ...(model ? { model } : {}), voice: id }, own?.speed ?? 1);
      if (isMine() && isHeard) setFound({ ...of, speaks: true });
    } catch (e) {
      if (!isMine()) return;
      if (e instanceof Unplayed) setFound({ ...of, speaks: true });
      setProblem(e instanceof Unplayed ? UNPLAYED : cantSpeak(e, provider.name, isOnline));
    }
  };

  const looksUp = (e: FormEvent) => {
    e.preventDefault();
    if (!id || silence || busy) return;
    void doing(
      "looking",
      async (isMine) => {
        const lookup = shown?.lookup ?? (await lookUp(computer.id, provider.id, id));
        if (!isMine()) return;
        if (lookup.state !== "found") return setProblem(lookupWords(lookup, provider));
        const of = { id, provider: provider.id, lookup };
        setFound({ ...of, speaks: false });
        await hears(isMine, of);
      },
      (e, isMine) => isMine() && setProblem(askedWords(e, isOnline)),
    );
  };

  const isntAdded = (isMine: () => boolean, why: string) => (isMine() ? setProblem(why) : useLive.setState({ news: `“${name.trim() || shown?.lookup.name}” wasn’t added. ${why}` }));

  const adds = () => {
    const isLatest = noVoiceSince(computer.id, own);
    void doing(
      "adding",
      async (isMine) => {
        const added = await addVoice(computer.id, provider.id, id, name.trim());
        if (added.state !== "found") return isntAdded(isMine, lookupWords(added, provider));
        const voice = { provider: provider.id, ...(model ? { model } : {}), voice: id };
        if (own && isLatest()) chooseVoice(computer.id, { place: own.place, agent: own.agent, voice });
        if (whose === DEFAULT && isLatest()) chooseDefault(computer.id, voice);
        if (isMine()) back();
      },
      (e, isMine) => isntAdded(isMine, askedWords(e, isOnline)),
    );
  };

  return (
    <>
      {providers.length > 1 && (
        <div className="chips" role="group" aria-label="Who makes the voice">
          {providers.map((p) => (
            <button key={p.id} type="button" aria-pressed={p.id === provider.id} disabled={busy === "adding"} onClick={() => changes(() => setProvider(p.id))}>
              {p.name}
            </button>
          ))}
        </div>
      )}
      {provider.hasKey ? (
        <form className="adding" aria-label="Use a voice ID" onSubmit={looksUp}>
          <p className="muted">{find}</p>
          <label className="field">
            The voice’s link, or its ID
            <input value={pasted} disabled={busy === "adding"} placeholder={like} autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false} enterKeyHint="search" onChange={(e) => changes(() => setPasted(e.target.value))} />
          </label>
          {hasNoId && (
            <Problem>{`That link has no ${provider.name} voice ID in it. Open the voice itself on ${provider.name} and copy its link, or paste its ID.`}</Problem>
          )}
          {shown && <FoundCard found={shown} provider={provider} isMine={!!mine} name={name} onName={setTyped} disabled={busy === "adding"} />}
          <Problem>{problem}</Problem>
          {!isOnline ? <p className="strip">Your computer isn’t connected. Connect it to add a voice.</p> : silence && <p className="muted">You hear a voice before you add it. {silence}</p>}
          <button type="submit" className={shown?.speaks ? "button" : "button main"} disabled={!id || !!silence || !!busy} aria-busy={busy === "looking"}>
            {busy === "looking" ? (shown ? "Getting a sample…" : "Looking it up…") : shown ? "Hear it again" : "Look it up"}
          </button>
          {shown && (
            <Button kind={shown.speaks ? "main" : "plain"} busy={busy === "adding"} disabled={!shown.speaks || !isOnline} onPress={adds}>
              {busy === "adding" ? "Adding it…" : !mine ? "Add voice" : whose ? "Use it" : "Save"}
            </Button>
          )}
        </form>
      ) : (
        <p className="muted">{addKey(provider)}</p>
      )}
    </>
  );
}

function FoundCard({ found: { lookup }, provider, isMine, name, disabled, onName }: { found: Found; provider: Provider; /** They added it before. */ isMine: boolean; name: string; disabled: boolean; onName: (name: string) => void }) {
  return (
    <div className="card found" role="status">
      <div>
        <b>{lookup.name}</b>
        <p className="muted">{lookup.description || `Found on ${provider.name}`}</p>
        {isMine && <p>You already have this voice.</p>}
      </div>
      <label className="field">
        What to call it
        <input value={name} maxLength={64} disabled={disabled} placeholder={lookup.name} onChange={(e) => onName(e.target.value)} />
      </label>
    </div>
  );
}
