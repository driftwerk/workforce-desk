import type { ConversationState } from "../chat/conversation";
import { finishedSpeech } from "../chat/conversation";
import { agentKey, FEATURES, type Agent, type ChatMessage } from "../chat/types";
import type { VoiceSpec } from "../platform";
import type { Hearing, LearnLanguage, RosterMember } from "./api";
import { formerNamesOf } from "../rooms/mentions";
import { isLiveProvider, speaks } from "../settings/voiceCatalog";
import { speakable } from "./speakable";
import { atSpeed, NORMAL } from "./speed";

/** The names each agent had before, newest first. */
export type Former = (a: Agent) => readonly string[];

const same = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

/** Who `name` reaches, whole: those called it now, else those once called it. */
const calledBy = (name: string, roster: readonly Agent[], former: Former): Agent[] => {
  const now = roster.filter((a) => same(a.name, name));
  return now.length ? now : roster.filter((a) => former(a).some((was) => same(was, name)));
};

/** The names to wake on, each once: the roster's, then old names no one has now. */
export const wakeNames = (roster: Agent[], former: Former = formerNamesOf): string[] => {
  const now = roster.map((a) => a.name);
  const before = roster.flatMap((a) => former(a)).filter((was) => !now.some((n) => same(n, was)));
  return [...new Set([...now, ...before])];
};

/** Who an utterance is for: the agent it named (local first), else the
 *  one being talked to, else the open DM. */
export const resolveAgent = (
  named: string | null,
  roster: Agent[],
  current: Agent | null,
  activeKey: string | null,
  former: Former = formerNamesOf,
): Agent | null => {
  if (named) {
    const matches = calledBy(named, roster, former);
    return matches.find((a) => a.hubId === "local") ?? matches.find((a) => current && agentKey(a) === agentKey(current)) ?? matches[0] ?? null;
  }
  return current ?? roster.find((a) => agentKey(a) === activeKey) ?? null;
};

/** The answers that finished in this update of a conversation, given it was
 *  being waited on since `since` (ms): one that was already under way when the
 *  wait began counts; history brought in meanwhile isn't anything finishing. */
export const newAnswers = (before: ConversationState, after: ConversationState, since: number): ChatMessage[] => {
  const known = new Set(before.messages.map((m) => m.id));
  return finishedSpeech(before, after).filter((m) => known.has(m.id) || !m.at || Date.parse(m.at) >= since);
};

/** What a failed turn said, if this update brought one. */
export const failureIn = (before: ConversationState, after: ConversationState): string | null => {
  const known = new Set(before.messages.map((m) => m.id));
  return after.messages.find((m) => !known.has(m.id) && m.status === "error")?.content ?? null;
};

/** What's being waited on when a wait begins, to tell later what's its own. */
export interface Asked {
  turns: ReadonlySet<string>;
  absorbed: number;
}

export const asked = (s: ConversationState | undefined): Asked => ({
  turns: new Set(Object.keys(s?.turns ?? {})),
  absorbed: s?.absorbed ?? 0,
});

/** Whether this update ended what was said to the agent. The hub sends an
 *  answer's parts as separate streams, a line before a tool and the answer
 *  after it, so nothing but the turn's end says it's over. A thing said while
 *  a turn runs is absorbed into that turn, whose frames carry on, and gets none
 *  of its own; one that isn't starts its own, not ended yet. */
export const turnsOver = (before: ConversationState, after: ConversationState, since: Asked): boolean => {
  const turns = Object.values(after.turns);
  const ended = turns.some((t) => (t.state === "ended" || t.state === "failed") && before.turns[t.ref]?.state !== t.state);
  if (!ended) return false;
  const going = turns.filter((t) => t.state === "live" || t.state === "stalled");
  if (going.some((t) => t.acked)) return false;
  return going.filter((t) => !since.turns.has(t.ref)).length <= after.absorbed - since.absorbed;
};

/** Whether this conversation's hub says when turns end. */
export const saysWhenTurnsEnd = (s: ConversationState): boolean => !!s.features?.has(FEATURES.stream);

/** An agent's answer for a voice model to relay: formatting dropped, code left
 *  on screen, all of it. */
export const forModel = (answer: string): string => speakable(answer);

/** What `answer` adds to `quick`, a quick reply already said: the rest of
 *  it when it opens with the quick reply's words, else all of it. */
export const added = (quick: string, answer: string): string => {
  const words = (s: string) => s.split(/\s+/).filter(Boolean);
  const [said, told] = [words(quick), words(answer)];
  const repeats = said.length > 0 && said.length <= told.length && said.every((w, i) => same(w, told[i]!));
  return repeats ? told.slice(said.length).join(" ") : answer;
};

/** What a voice model hears when the agent it named isn't on the roster. */
export const missingAgent = (named: string | null, roster: string[]): string =>
  named
    ? `There's no agent called ${named}.${roster.length ? ` The agents are ${roster.join(", ")}.` : ""}`
    : "I'm not sure who that's for.";

/** The voice an agent's answer is read in: its own, else Desk's default, at
 *  the agent's speed in `voiceSpeeds`. */
export const voiceFor = (
  agent: Pick<Agent, "hubId" | "id">,
  agentVoices: Readonly<Record<string, VoiceSpec>>,
  defaultVoice: VoiceSpec,
  voiceSpeeds: Readonly<Record<string, number>> = {},
): VoiceSpec => {
  const key = agentKey(agent);
  const own = agentVoices[key];
  return atSpeed(own && speaks(own.provider) ? own : defaultVoice, voiceSpeeds[key] ?? NORMAL);
};

/** What an agent (by key) hears in: English, unless they're in
 *  `multilingual`; then a language someone's learning with them, if any. */
export const hearingIn = (agent: string, multilingual: readonly string[], learning: Readonly<Record<string, LearnLanguage>>): Hearing => {
  if (!multilingual.includes(agent)) return "english";
  const language = learning[agent];
  return language ? { learning: language } : "multilingual";
};

export const sameHearing = (a: Hearing, b: Hearing): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Who to wake on, each name once, with the live voice its agent has and
 *  what they hear in (`hearing`, by agent key), when that isn't English. */
export const voiceRoster = (
  roster: Agent[],
  agentVoices: Record<string, VoiceSpec>,
  former: Former = formerNamesOf,
  hearing: (agent: string) => Hearing = () => "english",
): RosterMember[] =>
  wakeNames(roster, former).map((name) => {
    const called = calledBy(name, roster, former);
    const voice = called.map((a) => agentVoices[agentKey(a)]).find((v) => v && isLiveProvider(v.provider));
    const heard = called.map((a) => hearing(agentKey(a)));
    const hears = heard.find((h) => typeof h === "object") ?? heard.find((h) => h === "multilingual");
    return { name, ...(voice ? { voice } : {}), ...(hears ? { hears } : {}) };
  });

/** The voice an answer is heard in, as a turn tells the hub: the agent's
 *  own (or Desk's default) when Desk reads it, the live engine when a
 *  cloud voice model relays it. */
export const speechOf = (spec: VoiceSpec): { provider: string; model?: string } =>
  spec.model ? { provider: spec.provider, model: spec.model } : { provider: spec.provider };
