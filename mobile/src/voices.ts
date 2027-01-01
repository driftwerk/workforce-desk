import { useEffect } from "react";
import { create } from "zustand";
import { HubError, hubCall } from "../../src/hub/client";
import { asSpeed, NORMAL } from "../../src/voice/speed";
import { computerOf, isOnline, paired, useComputer, useComputers } from "./computers";
import { unanswered } from "./errors";
import { without } from "./keys";
import { voicesHere, type Computer, type VoiceHere } from "./native";
import { hubOf, isWorkspace, type Place } from "./places";
import { restore, save, saveSoon } from "./saved";
import { takingTurns } from "./turns";
import { notTaken } from "./voiceWords";

/** A voice as a computer's hub keeps it: who makes it, by which model, and
 *  its id there. */
export interface Voice {
  provider: string;
  model?: string;
  voice?: string;
}

/** How one agent sounds; no voice is the default one. */
export interface AgentVoice {
  /** Where the agent is, as {@link voicesPlace} names it. */
  place: string;
  agent: string;
  voice: Voice | null;
  speed: number;
}

/** What an agent is heard in, which is chosen in Desk on the computer. */
export interface AgentHearing {
  place: string;
  agent: string;
  /** More languages than English. */
  more: boolean;
  /** The one that the person learns with it, by its code: OpenAI hears them
   *  then. */
  learning: string | null;
}

export interface Listed {
  id: string;
  name: string;
  description?: string;
}

export interface CustomVoice extends Listed {
  provider: string;
}

export interface Provider {
  id: string;
  name: string;
  hasKey: boolean;
  /** Whether any voice of its can be used by its id. */
  takesIds: boolean;
  models: { id: string; name: string; note: string; ownSpeedOnly: boolean }[];
  voices: Listed[];
}

/** The voices of a computer (`GET /api/desk/voices`). */
export interface Voices {
  /** Whether Desk there has handed them over: until then none can be
   *  chosen. */
  movedOver: boolean;
  default: Voice | null;
  agents: AgentVoice[];
  custom: CustomVoice[];
  providers: Provider[];
  /** What agents are heard in, but for those in English; an older Desk doesn't
   *  say. */
  hearing?: AgentHearing[];
  /** Whether the computer has a key to have learners heard with. */
  hears?: boolean;
}

/** An agent, by where the computer that speaks for it keeps its voice. */
export type Whose = Pick<AgentVoice, "place" | "agent">;

/** Only what the person changed of how an agent sounds. */
export type Change = Whose & Partial<Pick<AgentVoice, "voice" | "speed">>;

/** What the person chose that its computer hasn't taken yet, under
 *  {@link agentKey}, and why it refused a choice, under {@link choiceKey}. */
export interface Choices {
  default?: Voice;
  agents: Record<string, Change>;
  refused: Record<string, string>;
}

/** A choice that was refused; whose is null for the default voice. */
export interface Refusal {
  computer: string;
  whose: Whose | null;
  why: string;
}

interface State {
  voices: Record<string, Voices>;
  /** Whether each computer makes voices for phones, once it has said. */
  makes: Record<string, boolean>;
  /** The computers whose voices couldn’t be read as they are now. */
  unread: Record<string, boolean>;
  choices: Record<string, Choices>;
  /** The choices that weren’t taken when they were given last, though they may
   *  be yet: by their computer and {@link choiceKey}. */
  untaken: Record<string, boolean>;
  /** The last one that came. */
  refusal: Refusal | null;
  /** The phone's own; null until they are read. */
  here: VoiceHere[] | null;
  /** The computer that speaks for the workspaces' agents, where the person
   *  chose one. */
  speaker: string | null;
}

const SPEAKER = "voices-speaker";
/** The voice of every agent nobody has set, among the choices. */
export const DEFAULT = "default";
const NO_CHOICES: Choices = { agents: {}, refused: {} };
const PATH = "/api/desk/voices";

/** The feature of a hub that makes voices for phones. */
export const MAKES_VOICES = "desk.phone_voices";

/** The provider of the phone's own voices. */
export const HERE = "kokoro";

export const useVoices = create<State>(() => ({ voices: {}, makes: {}, unread: {}, choices: {}, untaken: {}, refusal: null, here: null, speaker: localStorage.getItem(SPEAKER) }));

export const agentKey = ({ place, agent }: Whose): string => `${place}/${agent}`;

const choiceKey = (whose: Whose | null): string => (whose ? agentKey(whose) : DEFAULT);

/** A choice, by its {@link choiceKey}, at one computer. */
const keyAt = (computer: string, choice: string): string => `${computer}/${choice}`;

const putVoices = (computer: string, voices: Voices): void => useVoices.setState((s) => ({ voices: { ...s.voices, [computer]: voices } }));

const putChoices = (computer: string, choices: Choices): void => useVoices.setState((s) => ({ choices: { ...s.choices, [computer]: choices } }));

/** What the voices of a workspace's agents are kept under, on any computer;
 *  null for an address that isn't one. */
export const placeAt = (address: string): string | null => {
  if (!URL.canParse(address)) return null;
  const { protocol, origin } = new URL(address);
  return protocol === "https:" || protocol === "http:" ? origin : null;
};

export const OWN_AGENTS = "computer";

/** Who makes the voices of the agents at a place, and what they are kept
 *  under there. */
export interface Speaker {
  computer: Computer;
  place: string;
}

const speakerAmong = (place: Place, computers: readonly Computer[], chosen: string | null): Speaker | null => {
  if (!isWorkspace(place)) return { computer: place, place: OWN_AGENTS };
  const computer = computers.find((c) => c.id === chosen) ?? computers[0];
  const at = placeAt(place.address);
  return computer && at !== null ? { computer, place: at } : null;
};

/** The computer that makes the voices of the agents at `place`: a computer its
 *  own, and for a workspace the one the person chose, else the first. */
export const useSpeaker = (place: Place | undefined): Speaker | null => {
  const computers = paired(useComputers((s) => s.list));
  const chosen = useVoices((s) => s.speaker);
  return place ? speakerAmong(place, computers, chosen) : null;
};

/** Who makes the voices of the agents at `place` in a conversation begun now:
 *  the one its voice screens show. */
export const speakerNow = (place: Place | undefined): Speaker | null =>
  place ? speakerAmong(place, paired(useComputers.getState().list), useVoices.getState().speaker) : null;

export const speakerFor = (place: Place | undefined): string | undefined => speakerNow(place)?.computer.id;

export const chooseSpeaker = (computer: string): void => {
  localStorage.setItem(SPEAKER, computer);
  useVoices.setState({ speaker: computer });
};

/** Whether a phone can have `voice`: a live engine's is heard only in its own
 *  sessions, on the computer. */
export const isSpoken = ({ providers }: Voices, voice: Voice | null): voice is Voice => voice?.provider === HERE || providers.some((p) => p.id === voice?.provider);

/** What an agent speaks in: its `own` voice if a phone can have it, else the
 *  default, else the phone's own. */
export const spokenIn = (voices: Voices, own: Voice | null): Voice => {
  const spoken = [own, voices.default].find((v) => isSpoken(voices, v));
  return spoken ?? { provider: HERE };
};

/** How `agent` of `place` was set to sound. */
export const ownOf = (voices: Voices, place: string, agent: string): AgentVoice => {
  const kept = voices.agents.find((a) => a.place === place && a.agent === agent);
  return { place, agent, voice: kept?.voice ?? null, speed: asSpeed(kept?.speed ?? NORMAL) };
};

const chosenOver = (voices: Voices, choices: Choices): Voices => ({
  ...voices,
  default: choices.default ?? voices.default,
  agents: [...voices.agents.filter((a) => !(agentKey(a) in choices.agents)), ...Object.values(choices.agents).map((change) => ({ ...ownOf(voices, change.place, change.agent), ...change }))],
});

/** Who has a computer make the voice of an agent, and so is sent its words;
 *  null while the phone makes it, or nobody has said. */
export const useMaker = (place: Place | undefined, agent: string): Provider | null => {
  const speaker = useSpeaker(place);
  const voices = useVoicesOf(speaker?.computer.id ?? "");
  const makes = useVoices((s) => s.makes[speaker?.computer.id ?? ""]);
  if (!speaker || !voices?.movedOver || makes === false) return null;
  const { provider } = spokenIn(voices, ownOf(voices, speaker.place, agent).voice);
  return voices.providers.find((p) => p.id === provider && p.hasKey) ?? null;
};

/** The voices of `computer` as the person last chose them; none until it was
 *  first heard of them. */
export const useVoicesOf = (computer: string): Voices | null => {
  const voices = useVoices((s) => s.voices[computer]);
  const choices = useVoices((s) => s.choices[computer]);
  return voices ? chosenOver(voices, choices ?? NO_CHOICES) : null;
};

/** The choice of the default voice, or of the agent `of`. */
export interface Choosing {
  /** Whether its computer, away or not, can't take the last one yet. */
  waits: "away" | "untaken" | null;
  /** Whether that one is of another voice, and not only of its speed. */
  isVoice: boolean;
  problem: string | null;
}

export const useChoosing = (computer: string, whose: Whose | null): Choosing => {
  const key = choiceKey(whose);
  const choices = useVoices((s) => s.choices[computer]) ?? NO_CHOICES;
  const isUntaken = useVoices((s) => s.untaken[keyAt(computer, key)] ?? false);
  const isAway = useComputer(computer)?.link !== "online";
  const waits = !choiceIn(choices, key) ? null : isAway ? "away" : isUntaken ? "untaken" : null;
  return { waits, isVoice: !whose || choices.agents[key]?.voice !== undefined, problem: choices.refused[key] ?? null };
};

/** The phone's own voices, read the first time they are shown. */
export const useVoicesHere = (): VoiceHere[] => {
  const here = useVoices((s) => s.here);
  useEffect(() => {
    if (here) return;
    voicesHere().then(
      (here) => useVoices.setState({ here }),
      (e: unknown) => console.warn("the phone’s own voices couldn’t be read:", e),
    );
  }, [here]);
  return here ?? NONE_HERE;
};

const NONE_HERE: VoiceHere[] = [];

const ask = <T>(computer: string, method: string, path = "", body?: unknown): Promise<T> => {
  const at = computerOf(computer);
  if (!at) throw new Error("the computer isn’t on this phone any more");
  return hubCall<T>(hubOf(at), method, `${PATH}${path}`, body);
};

const isVoices = (x: unknown): x is Voices => {
  const { movedOver, agents, custom, providers } = (x ?? {}) as Partial<Voices>;
  return typeof movedOver === "boolean" && [agents, custom, providers].every(Array.isArray);
};

const keep = (computer: string, voices: Voices): void => {
  if (!computerOf(computer)) return;
  putVoices(computer, voices);
  saveSoon(computer, "voices", () => useVoices.getState().voices[computer]);
};

const setUnread = (computer: string, unread: boolean): void => useVoices.setState((s) => ({ unread: { ...s.unread, [computer]: unread } }));

const setUntaken = (computer: string, choice: string, untaken: boolean): void => useVoices.setState((s) => ({ untaken: { ...s.untaken, [keyAt(computer, choice)]: untaken } }));

const freshVoices = async (computer: string): Promise<Voices> => {
  const voices = await ask<unknown>(computer, "GET");
  if (!isVoices(voices)) throw new Error("they aren’t what this app knows");
  keep(computer, voices);
  setUnread(computer, false);
  return voices;
};

/** Reads the voices of `computer` as they are there. */
export const readVoices = takingTurns(async (computer): Promise<void> => {
  try {
    await freshVoices(computer);
  } catch (e) {
    console.warn("the voices couldn’t be read:", e);
    if (computerOf(computer)) setUnread(computer, true);
  }
});

const choose = (computer: string, key: string, change: (was: Choices) => Choices): void => {
  const was = useVoices.getState().choices[computer] ?? NO_CHOICES;
  putChoices(computer, change({ ...was, refused: without(was.refused, (k) => k === key) }));
  keepChoices(computer);
  void sendChoices(computer);
};

const keepChoices = (computer: string): void => {
  save(computer, "voiceChoices", useVoices.getState().choices[computer] ?? NO_CHOICES).catch((e: unknown) => console.warn("a chosen voice wasn’t kept:", e));
};

/** How often a voice was chosen for each agent, and as each default. */
const voicesChosen = new Map<string, number>();

const countVoice = (computer: string, choice: string): void => {
  const key = keyAt(computer, choice);
  voicesChosen.set(key, (voicesChosen.get(key) ?? 0) + 1);
};

/** Asked later, whether the person chose no other voice for `whose` since. */
export const noVoiceSince = (computer: string, whose: Whose | null): (() => boolean) => {
  const key = keyAt(computer, choiceKey(whose));
  const count = voicesChosen.get(key);
  return () => voicesChosen.get(key) === count;
};

export const chooseVoice = (computer: string, change: Change): void => {
  const key = agentKey(change);
  if (change.voice !== undefined) countVoice(computer, key);
  choose(computer, key, (was) => ({ ...was, agents: { ...was.agents, [key]: { ...was.agents[key], ...change } } }));
};

export const chooseDefault = (computer: string, voice: Voice): void => {
  countVoice(computer, DEFAULT);
  choose(computer, DEFAULT, (was) => ({ ...was, default: voice }));
};

const choiceIn = (choices: Choices, key: string): Change | Voice | undefined => (key === DEFAULT ? choices.default : choices.agents[key]);

/** `change` with what the person left as it was, which may have been changed
 *  on the computer since they last saw it. */
const wholeOf = async (computer: string, change: Change): Promise<AgentVoice> => {
  const { place, agent, voice, speed } = change;
  return voice !== undefined && speed !== undefined ? { place, agent, voice, speed } : { ...ownOf(await freshVoices(computer), place, agent), ...change };
};

/** Gives `computer` the choice under `key`; what it keeps of it. */
const give = async (computer: string, key: string, { default: standard, agents }: Choices): Promise<Choices> =>
  key === DEFAULT
    ? { ...NO_CHOICES, default: await ask<Voice>(computer, "PUT", "/default", standard) }
    : { ...NO_CHOICES, agents: { [key]: await ask<AgentVoice>(computer, "PUT", "/agent", await wholeOf(computer, agents[key]!)) } };

/** `choice` is taken, or refused for a reason, unless the person has chosen
 *  again since. */
const settles = (computer: string, key: string, choice: Change | Voice, why?: string): void => {
  const was = useVoices.getState().choices[computer] ?? NO_CHOICES;
  if (choiceIn(was, key) !== choice) return;
  const { default: standard, agents, refused } = was;
  putChoices(computer, {
    ...(standard && key !== DEFAULT ? { default: standard } : {}),
    agents: without(agents, (k) => k === key),
    refused: why === undefined ? refused : { ...refused, [key]: why },
  });
  keepChoices(computer);
  if (why !== undefined) useVoices.setState({ refusal: { computer, whose: key === DEFAULT ? null : (choice as Change), why } });
};

/** Whether asking again later may end otherwise. */
const mayPass = (e: unknown): boolean => unanswered(e) || (e as HubError).status >= 500 || [401, 429].includes((e as HubError).status);

/** Gives `computer` what was chosen while it couldn't be asked, one after the
 *  other; one that it can't take yet holds up no other. */
export const sendChoices = takingTurns(async (computer): Promise<void> => {
  const passed = new Set<Change | Voice>();
  const next = () => {
    const choices = useVoices.getState().choices[computer] ?? NO_CHOICES;
    const keys = [DEFAULT, ...Object.keys(choices.agents)];
    const key = keys.find((k) => ((choice) => choice && !passed.has(choice))(choiceIn(choices, k)));
    return key === undefined ? null : { key, choices, choice: choiceIn(choices, key)! };
  };
  for (let now = next(); now && isOnline(computer) && useVoices.getState().makes[computer]; now = next()) {
    const { key, choices, choice } = now;
    try {
      const kept = await give(computer, key, choices);
      const voices = useVoices.getState().voices[computer];
      if (voices) keep(computer, chosenOver(voices, kept));
      settles(computer, key, choice);
      setUntaken(computer, key, false);
    } catch (e) {
      const isYetToPass = mayPass(e);
      if (computerOf(computer)) setUntaken(computer, key, isYetToPass);
      if (isYetToPass) {
        passed.add(choice);
        console.warn("a chosen voice wasn’t taken yet:", e);
      } else settles(computer, key, choice, notTaken(e as HubError));
    }
  }
});

/** What a provider said of a voice. */
export type Lookup =
  | { state: "found"; name: string; description?: string }
  | { state: "not-found" }
  | { state: "no-key" }
  | { state: "key-refused"; message: string }
  | { state: "failed"; message: string };

export const lookUp = async (computer: string, provider: string, id: string): Promise<Lookup> => ask<Lookup>(computer, "POST", "/lookup", { provider, id });

/** Keeps the voice under `name`, or its provider's name for it where that is
 *  blank, if the provider still has it. */
export const addVoice = async (computer: string, provider: string, id: string, name: string): Promise<Lookup> => {
  const added = await ask<Lookup>(computer, "POST", "/custom", { provider, id, name });
  if (added.state === "found") await readVoices(computer);
  return added;
};

export const removeVoice = async (computer: string, { provider, id }: CustomVoice): Promise<void> => {
  await ask(computer, "POST", "/custom/remove", { provider, id });
  await readVoices(computer);
};

/** What was kept of the voices of `computer`, behind what it said since. */
export const restoreVoices = async (computer: string): Promise<void> => {
  const [voices, choices] = await Promise.all([restore<unknown>(computer, "voices"), restore<Partial<Choices>>(computer, "voiceChoices")]);
  if (!computerOf(computer)) return;
  const now = useVoices.getState();
  if (isVoices(voices) && !now.voices[computer]) putVoices(computer, voices);
  if (choices) {
    const { agents: agentsKept, refused: refusedKept, ...kept } = { ...NO_CHOICES, ...choices };
    const since = now.choices[computer] ?? NO_CHOICES;
    const agents = Object.entries(since.agents).map(([key, change]) => [key, { ...agentsKept[key], ...change }] as const);
    const refused = without(refusedKept, (key) => choiceIn(since, key) !== undefined);
    putChoices(computer, { ...kept, ...since, agents: { ...agentsKept, ...Object.fromEntries(agents) }, refused: { ...refused, ...since.refused } });
  }
  void sendChoices(computer);
};

/** `computer` is there, and says whether it makes voices for phones. */
export const hearVoices = (computer: string, makes: boolean): void => {
  useVoices.setState((s) => ({ makes: { ...s.makes, [computer]: makes } }));
  if (!makes) return;
  void readVoices(computer);
  void sendChoices(computer);
};

export const forgetVoices = (computer: string): void =>
  useVoices.setState(({ voices, makes, unread, choices, untaken }) => ({
    voices: without(voices, (k) => k === computer),
    makes: without(makes, (k) => k === computer),
    unread: without(unread, (k) => k === computer),
    untaken: without(untaken, (k) => k.startsWith(`${computer}/`)),
    choices: without(choices, (k) => k === computer),
  }));
