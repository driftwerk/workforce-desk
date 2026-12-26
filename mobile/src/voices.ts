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
}

/** What the person chose that its computer hasn't taken yet: the latest for
 *  each agent. */
export interface Choices {
  default?: Voice;
  agents: Record<string, AgentVoice>;
}

interface State {
  voices: Record<string, Voices>;
  /** Whether each computer makes voices for phones, once it has said. */
  makes: Record<string, boolean>;
  /** The computers whose voices couldn’t be read as they are now. */
  unread: Record<string, boolean>;
  choices: Record<string, Choices>;
  /** The computers that didn’t take the last choice they were given. */
  untaken: Record<string, boolean>;
  /** Why a choice wasn't taken, by its computer and {@link choiceKey}. */
  problems: Record<string, string>;
  /** The phone's own; null until they are read. */
  here: VoiceHere[] | null;
  /** The computer that speaks for the workspaces' agents, where the person
   *  chose one. */
  speaker: string | null;
}

const SPEAKER = "voices-speaker";
/** The voice of every agent nobody has set. */
export const DEFAULT = "default";
const NO_CHOICES: Choices = { agents: {} };
const PATH = "/api/desk/voices";

/** The feature of a hub that makes voices for phones. */
export const MAKES_VOICES = "desk.phone_voices";

/** The provider of the phone's own voices. */
export const HERE = "kokoro";

export const useVoices = create<State>(() => ({ voices: {}, makes: {}, unread: {}, choices: {}, untaken: {}, problems: {}, here: null, speaker: localStorage.getItem(SPEAKER) }));

export const agentKey = ({ place, agent }: Pick<AgentVoice, "place" | "agent">): string => `${place}/${agent}`;

const problemKey = (computer: string, choice: string): string => `${computer}/${choice}`;

const putVoices = (computer: string, voices: Voices): void => useVoices.setState((s) => ({ voices: { ...s.voices, [computer]: voices } }));

const putChoices = (computer: string, choices: Choices): void => useVoices.setState((s) => ({ choices: { ...s.choices, [computer]: choices } }));

/** What the voices of a workspace's agents are kept under, on any computer;
 *  null for an address that isn't one. */
export const placeAt = (address: string): string | null => {
  if (!URL.canParse(address)) return null;
  const { protocol, origin } = new URL(address);
  return protocol === "https:" || protocol === "http:" ? origin : null;
};

const OWN_AGENTS = "computer";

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

/** The computer that speaks for the agents at `place` in a conversation begun
 *  now: the one its voice screens show. */
export const speakerFor = (place: Place | undefined): string | undefined =>
  place && speakerAmong(place, paired(useComputers.getState().list), useVoices.getState().speaker)?.computer.id;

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
  agents: [...voices.agents.filter((a) => !(agentKey(a) in choices.agents)), ...Object.values(choices.agents)],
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
  problem: string | null;
}

export const useChoosing = (computer: string, of: Pick<AgentVoice, "place" | "agent"> | null): Choosing => {
  const key = of ? agentKey(of) : DEFAULT;
  const isKept = useVoices(({ choices }) => (of ? key in (choices[computer]?.agents ?? {}) : !!choices[computer]?.default));
  const isUntaken = useVoices((s) => s.untaken[computer] ?? false);
  const isAway = useComputer(computer)?.link !== "online";
  return { waits: !isKept ? null : isAway ? "away" : isUntaken ? "untaken" : null, problem: useVoices((s) => s.problems[problemKey(computer, key)] ?? null) };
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

const setUntaken = (computer: string, untaken: boolean): void => useVoices.setState((s) => ({ untaken: { ...s.untaken, [computer]: untaken } }));

/** Reads the voices of `computer` as they are there. */
export const readVoices = takingTurns(async (computer): Promise<void> => {
  try {
    const voices = await ask<unknown>(computer, "GET");
    if (!isVoices(voices)) throw new Error("they aren’t what this app knows");
    keep(computer, voices);
    setUnread(computer, false);
  } catch (e) {
    console.warn("the voices couldn’t be read:", e);
    if (computerOf(computer)) setUnread(computer, true);
  }
});

const choose = (computer: string, key: string, change: (was: Choices) => Choices): void => {
  putChoices(computer, change(useVoices.getState().choices[computer] ?? NO_CHOICES));
  useVoices.setState(({ problems }) => ({ problems: without(problems, (k) => k === problemKey(computer, key)) }));
  keepChoices(computer);
  void sendChoices(computer);
};

const keepChoices = (computer: string): void => {
  save(computer, "voiceChoices", useVoices.getState().choices[computer] ?? NO_CHOICES).catch((e: unknown) => console.warn("a chosen voice wasn’t kept:", e));
};

export const chooseVoice = (computer: string, choice: AgentVoice): void => {
  const key = agentKey(choice);
  choose(computer, key, (was) => ({ ...was, agents: { ...was.agents, [key]: choice } }));
};

export const chooseDefault = (computer: string, voice: Voice): void => choose(computer, DEFAULT, (was) => ({ ...was, default: voice }));

/** The first choice `computer` hasn't taken: under what, and giving it. */
const nextOf = (computer: string): { key: string; choice: AgentVoice | Voice; give: () => Promise<Choices> } | null => {
  const { default: standard, agents } = useVoices.getState().choices[computer] ?? NO_CHOICES;
  if (standard) return { key: DEFAULT, choice: standard, give: async () => ({ default: await ask<Voice>(computer, "PUT", "/default", standard), agents: {} }) };
  const [first] = Object.entries(agents);
  if (!first) return null;
  const [key, choice] = first;
  return { key, choice, give: async () => ({ agents: { [key]: await ask<AgentVoice>(computer, "PUT", "/agent", choice) } }) };
};

/** `choice` is settled, unless the person has chosen again since. */
const settles = (computer: string, key: string, choice: AgentVoice | Voice): void => {
  const was = useVoices.getState().choices[computer] ?? NO_CHOICES;
  const { default: standard, agents } = was;
  if (key === DEFAULT ? standard !== choice : agents[key] !== choice) return;
  putChoices(computer, key === DEFAULT ? { agents } : { ...was, agents: without(agents, (k) => k === key) });
  keepChoices(computer);
};

/** Whether asking again later may end otherwise. */
const mayPass = (e: unknown): boolean => unanswered(e) || (e as HubError).status >= 500 || [401, 429].includes((e as HubError).status);

/** Gives `computer` what was chosen while it couldn't be asked, one after the
 *  other. */
export const sendChoices = takingTurns(async (computer): Promise<void> => {
  for (let next = nextOf(computer); next && isOnline(computer) && useVoices.getState().makes[computer]; next = nextOf(computer)) {
    const { key, choice, give } = next;
    try {
      const kept = await give();
      setUntaken(computer, false);
      const voices = useVoices.getState().voices[computer];
      if (voices) keep(computer, chosenOver(voices, kept));
    } catch (e) {
      if (mayPass(e)) {
        if (computerOf(computer)) setUntaken(computer, true);
        return console.warn("a chosen voice wasn’t taken yet:", e);
      }
      setUntaken(computer, false);
      const isLatest = nextOf(computer)?.choice === choice;
      if (isLatest) useVoices.setState(({ problems }) => ({ problems: { ...problems, [problemKey(computer, key)]: notTaken(e as HubError) } }));
    }
    settles(computer, key, choice);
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
  const [voices, choices] = await Promise.all([restore<unknown>(computer, "voices"), restore<Choices>(computer, "voiceChoices")]);
  if (!computerOf(computer)) return;
  const now = useVoices.getState();
  if (isVoices(voices) && !now.voices[computer]) putVoices(computer, voices);
  if (choices) {
    const since = now.choices[computer] ?? NO_CHOICES;
    putChoices(computer, { ...choices, ...since, agents: { ...choices.agents, ...since.agents } });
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
  useVoices.setState(({ voices, makes, unread, choices, untaken, problems }) => ({
    voices: without(voices, (k) => k === computer),
    makes: without(makes, (k) => k === computer),
    unread: without(unread, (k) => k === computer),
    untaken: without(untaken, (k) => k === computer),
    choices: without(choices, (k) => k === computer),
    problems: without(problems, (k) => k.startsWith(`${computer}/`)),
  }));
