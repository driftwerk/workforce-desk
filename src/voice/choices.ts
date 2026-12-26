// How each agent sounds, as the person chose it: kept on this computer's hub
// through Desk's state store (which has it in Desk's own file too, for a hub
// that's slow or away), one key for each thing so that two changes never
// overwrite each other. Older Desks kept it in Desk's settings: it's moved
// over once, and the settings are left as they were for a Desk put back to
// an older version.

import { create } from "zustand";
import { useChat } from "../chat/store";
import { agentKey, type Agent, type HubAccount } from "../chat/types";
import { setAgentVoice } from "../crew/local";
import { useDesk } from "../hub/store";
import type { CustomVoice, VoiceSpec } from "../platform";
import { deskState } from "../restore/boot";
import { stable, type DeskStateStore } from "../restore/store";
import { useSettings } from "../settings/store";
import { voiceFor } from "./route";
import { asSpeed, NORMAL } from "./speed";

export const VOICE_PREFIX = "voice.";
const DEFAULT_KEY = "voice.default";
/** On the hub last, once everything else is: until then a phone changes none. */
const MOVED_KEY = "voice.moved";
const AGENTS = "voice.agent.";
const CUSTOM = "voice.custom.";
const COMPUTER = "computer";
const LOCAL_AGENTS = `${AGENTS}${COMPUTER}/`;

export interface VoiceChoices {
  /** The voice agents speak with unless they have their own. */
  defaultVoice: VoiceSpec;
  /** Agents' own voices, by agent key. */
  agentVoices: Record<string, VoiceSpec>;
  /** How fast agents (by key) speak, where it isn't their voice's own pace. */
  voiceSpeeds: Record<string, number>;
  /** Voices added by id, by provider, the one added last at the end. */
  customVoices: Record<string, CustomVoice[]>;
}

/** One agent's choice; no voice is the default one. */
export interface AgentChoice {
  voice: VoiceSpec | null;
  speed: number;
}

type Hubs = readonly Pick<HubAccount, "id" | "url">[];

/** What a hub's agents are kept under: its address's origin, the same for
 *  Desk and a phone whatever each calls the hub; null for no web address. */
export const placeOf = (address: string): string | null => {
  try {
    const { protocol, origin } = new URL(address);
    return protocol === "https:" || protocol === "http:" ? origin : null;
  } catch {
    return null;
  }
};

const placeOfHub = (hubId: string, hubs: Hubs): string | null => {
  if (hubId === "local") return COMPUTER;
  const hub = hubs.find((h) => h.id === hubId);
  return hub ? placeOf(hub.url) : null;
};

/** Where agent `key`'s choice is kept; null while its hub isn't known. */
const agentEntry = (key: string, hubs: Hubs): string | null => {
  const slash = key.indexOf("/");
  const place = placeOfHub(key.slice(0, slash), hubs);
  return place && `${AGENTS}${place}/${key.slice(slash + 1)}`;
};

const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const text = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

const readSpec = (v: unknown): VoiceSpec | null => {
  const { provider, model, voice } = record(v);
  if (!text(provider)) return null;
  return { provider: text(provider)!, ...(text(model) && { model: text(model) }), ...(text(voice) && { voice: text(voice) }) };
};

export const readChoice = (v: unknown): AgentChoice => ({ voice: readSpec(record(v).voice), speed: asSpeed(record(v).speed) });

const choice = (voice: VoiceSpec | null, speed: number): AgentChoice => ({ voice: voice && readSpec(voice), speed: asSpeed(speed) });

const customValue = ({ name, description }: CustomVoice) => ({ name, ...(description && { description }) });

interface Kept {
  key: string;
  value: unknown;
}

/** `choices` as the hub keeps them, but for agents whose hub isn't in `hubs`. */
export const entriesOf = ({ defaultVoice, agentVoices, voiceSpeeds, customVoices }: VoiceChoices, hubs: Hubs): Kept[] => [
  { key: DEFAULT_KEY, value: readSpec(defaultVoice) },
  ...[...new Set([...Object.keys(agentVoices), ...Object.keys(voiceSpeeds)])].flatMap((agent) => {
    const key = agentEntry(agent, hubs);
    return key ? [{ key, value: choice(agentVoices[agent] ?? null, voiceSpeeds[agent] ?? NORMAL) }] : [];
  }),
  ...Object.entries(customVoices).flatMap(([provider, voices]) => voices.map((v) => ({ key: `${CUSTOM}${provider}.${v.id}`, value: customValue(v) }))),
];

/** The choices `entries` (oldest first) hold, for the agents of `hubs`; an
 *  entry that can't be read counts as unset. */
export const choicesOf = (entries: readonly Kept[], hubs: Hubs, fallback: VoiceSpec): VoiceChoices => {
  const places = [{ id: "local" }, ...hubs.filter((h) => h.id !== "local")].flatMap(({ id }) => {
    const place = placeOfHub(id, hubs);
    return place ? [{ id, prefix: `${AGENTS}${place}/` }] : [];
  });
  const agents = entries.flatMap(({ key, value }) =>
    places.filter((p) => key.startsWith(p.prefix)).map((p) => [`${p.id}/${key.slice(p.prefix.length)}`, readChoice(value)] as const),
  );
  const customVoices: Record<string, CustomVoice[]> = {};
  for (const { key, value } of entries) {
    if (!key.startsWith(CUSTOM)) continue;
    const [provider = "", ...id] = key.slice(CUSTOM.length).split(".");
    const { name, description } = record(value);
    if (text(name)) (customVoices[provider] ??= []).push({ id: id.join("."), name: text(name)!, ...(text(description) && { description: text(description) }) });
  }
  return {
    defaultVoice: readSpec(entries.find((e) => e.key === DEFAULT_KEY)?.value) ?? fallback,
    agentVoices: Object.fromEntries(agents.flatMap(([key, { voice }]) => (voice ? [[key, voice]] : []))),
    voiceSpeeds: Object.fromEntries(agents.flatMap(([key, { speed }]) => (speed === NORMAL ? [] : [[key, speed]]))),
    customVoices,
  };
};

const FIELDS = ["defaultVoice", "agentVoices", "voiceSpeeds", "customVoices"] as const;

const inSettings = (): VoiceChoices => {
  const { defaultVoice, agentVoices, voiceSpeeds, customVoices } = useSettings.getState();
  return { defaultVoice, agentVoices, voiceSpeeds, customVoices };
};

/** The choices as Desk has them now, wherever they were last changed. */
export const useVoiceChoices = create<VoiceChoices>(inSettings);

/** The voice `agent`'s words are spoken in, at its speed. */
export const spokenVoiceOf = (agent: Pick<Agent, "hubId" | "id">): VoiceSpec => {
  const { agentVoices, defaultVoice, voiceSpeeds } = useVoiceChoices.getState();
  return voiceFor(agent, agentVoices, defaultVoice, voiceSpeeds);
};

// ── Changing them ─────────────────────────────────────────────────────────

const chooseFor = (agent: string, patch: Partial<AgentChoice>, store: DeskStateStore): void => {
  const key = agentEntry(agent, useChat.getState().hubs);
  if (!key) return console.warn(`couldn't keep how ${agent} sounds: its workspace isn't connected`);
  // The half that isn't changed may still be in settings yet to be read.
  if (!useSettings.getState().loaded && store.get(key) === undefined) {
    const { load } = useSettings.getState();
    return void load().then(
      () => chooseFor(agent, patch, store),
      (e: unknown) => console.warn(`couldn't keep how ${agent} sounds:`, e),
    );
  }
  const { agentVoices, voiceSpeeds } = useVoiceChoices.getState();
  const now = { voice: agentVoices[agent] ?? null, speed: voiceSpeeds[agent] ?? NORMAL, ...patch };
  store.set(key, choice(now.voice, now.speed));
};

/** Has `agent` (by key) speak with `voice` from now on; null is the default. */
export const chooseVoice = (agent: string, voice: VoiceSpec | null, store: DeskStateStore = deskState): void => chooseFor(agent, { voice }, store);

/** How fast `agent` (by key) speaks. */
export const speedOf = (agent: string): number => useVoiceChoices.getState().voiceSpeeds[agent] ?? NORMAL;

/** Has `agent` (by key) speak at `speed` from now on: what it says next is
 *  heard at it. */
export const setSpeed = (agent: string, speed: number, store: DeskStateStore = deskState): void => chooseFor(agent, { speed }, store);

export const chooseDefaultVoice = (voice: VoiceSpec, store: DeskStateStore = deskState): void => store.set(DEFAULT_KEY, readSpec(voice));

/** Keeps a voice added by id under `provider` (once: adding it again
 *  renames it). */
export const addCustomVoice = (provider: string, voice: CustomVoice, store: DeskStateStore = deskState): void =>
  store.set(`${CUSTOM}${provider}.${voice.id}`, customValue(voice));

/** Forgets a voice added by id. Agents already speaking with it keep it:
 *  their voice is the id itself, which goes on working. */
export const removeCustomVoice = (provider: string, id: string, store: DeskStateStore = deskState): void =>
  store.set(`${CUSTOM}${provider}.${id}`, { removed: true });

/** Forgets how this computer's agent `id`, now removed, sounded. */
export const forgetVoiceOf = (id: string, store: DeskStateStore = deskState): void => store.remove(`${LOCAL_AGENTS}${id}`);

// ── Following and moving them ─────────────────────────────────────────────

const movedOver = (store: DeskStateStore): boolean => useSettings.getState().voicesOnHub === true && store.get(MOVED_KEY) === true;

/** What the settings hold that may not have been moved. After the move that
 *  is only a workspace's agents: one that wasn't connected then has no known
 *  place until it is again. */
const leftInSettings = (store: DeskStateStore): Kept[] => {
  const all = entriesOf(inSettings(), useChat.getState().hubs);
  return movedOver(store) ? all.filter(({ key }) => key.startsWith(AGENTS) && !key.startsWith(LOCAL_AGENTS)) : all;
};

/** What `store` holds, oldest first: what the hub hasn't dated is newest. */
const inOrder = (store: DeskStateStore): Kept[] => {
  const at = (key: string): string => {
    const e = store.entry(key);
    return e?.dirty || !e?.updatedAt ? "~" : e.updatedAt;
  };
  return store
    .list(VOICE_PREFIX)
    .map((e) => ({ ...e, at: at(e.key) }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
};

/** Keeps `useVoiceChoices` what `store` holds, over what the settings hold
 *  that was never moved. */
export const followVoiceChoices = (store: DeskStateStore = deskState): (() => void) => {
  let live = true;
  const show = () => {
    if (!live) return;
    const kept = inOrder(store);
    const has = new Set(kept.map((e) => e.key));
    const next = choicesOf(
      [...leftInSettings(store).filter((e) => !has.has(e.key)), ...kept],
      useChat.getState().hubs,
      useSettings.getState().defaultVoice,
    );
    const now = useVoiceChoices.getState();
    const changed = FIELDS.filter((f) => stable(now[f]) !== stable(next[f]));
    if (changed.length) useVoiceChoices.setState(Object.fromEntries(changed.map((f) => [f, next[f]])));
  };
  show();
  // Desk's file may be read only after the shell stopped waiting for it.
  void store.loaded.then(show);
  const stops = [
    store.subscribe(VOICE_PREFIX, show),
    store.onRead(show),
    useChat.subscribe((s, before) => s.hubs !== before.hubs && show()),
    useSettings.subscribe((s, before) => (s.loaded !== before.loaded || s.voicesOnHub !== before.voicesOnHub) && show()),
  ];
  return () => {
    live = false;
    stops.forEach((stop) => stop());
  };
};

/** Hands the hub what the settings hold that it has none of, whenever it is
 *  read, until it has it all: tried again after anything that stopped it. */
export const moveVoicesToHub = (store: DeskStateStore = deskState): (() => void) => {
  let moving = false;
  let again = false;
  const move = async (): Promise<void> => {
    if (!useSettings.getState().loaded || store.hubHas !== "yes") return;
    if (moving) {
      again = true;
      return;
    }
    const moved = movedOver(store);
    const left = leftInSettings(store).filter(({ key }) => store.get(key) === undefined);
    if (moved && !left.length) return;
    moving = true;
    const kept = (await store.fill(VOICE_PREFIX, left)) && (moved || (await store.fill(VOICE_PREFIX, [{ key: MOVED_KEY, value: true }])));
    moving = false;
    if (kept && !useSettings.getState().voicesOnHub) useSettings.getState().set({ voicesOnHub: true });
    if (again) {
      again = false;
      await move();
    }
  };
  void move();
  const stops = [
    store.onRead(() => void move()),
    useChat.subscribe((s, before) => void (s.hubs !== before.hubs && move())),
    useSettings.subscribe((s, before) => void (s.loaded && !before.loaded && move())),
  ];
  return () => stops.forEach((stop) => stop());
};

/** Has this computer's agents send their voice notes in a voice chosen
 *  elsewhere (a phone, another window); one chosen in this window is
 *  written where it is chosen, which says so if it fails. */
export const followAgentConfigs = (store: DeskStateStore = deskState): (() => void) => {
  let writing: Promise<void> = Promise.resolve();
  const write = async (id: string) => {
    const { hub } = useDesk.getState();
    if (!hub || store.get(`${LOCAL_AGENTS}${id}`) === undefined) return;
    const { agentVoices, defaultVoice } = useVoiceChoices.getState();
    await setAgentVoice(hub, id, agentVoices[agentKey({ hubId: "local", id })] ?? defaultVoice).catch((e: unknown) =>
      console.warn(`couldn't give ${id} its voice for voice notes:`, e),
    );
  };
  return useVoiceChoices.subscribe(({ agentVoices: now }, { agentVoices: was }) => {
    if (now === was) return;
    for (const { key } of store.list(LOCAL_AGENTS)) {
      const id = key.slice(LOCAL_AGENTS.length);
      const agent = agentKey({ hubId: "local", id });
      if (stable(now[agent]) !== stable(was[agent]) && !store.entry(key)?.dirty) writing = writing.then(() => write(id));
    }
  });
};
