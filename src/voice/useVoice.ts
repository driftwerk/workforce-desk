import { useEffect } from "react";
import { acknowledgement } from "./ack";
import { shown } from "./heard";
import { hubOf, useChat } from "../chat/store";
import type { HubMessage } from "../chat/history";
import { mainKey, threadKey } from "../chat/thread";
import { agentKey, FEATURES, type Agent, type DeliveryKind, type DeskVoice } from "../chat/types";
import { openChannel } from "../rooms/picked";
import { deskCall } from "../hub/client";
import type { HubRef } from "../hub/net";
import { useSettings } from "../settings/store";
import { useAppHold, useAppShortcut, useGlobalShortcut } from "../shortcuts/manager";
import {
  audioNow,
  claimVoice,
  disableVoice,
  enableVoice,
  onUnheard,
  onSpeechStopped,
  onUtterance,
  onVoiceError,
  onCloudVoiceFailed,
  onVoiceNotice,
  onOnlyMyVoice,
  onVoiceHeard,
  onlyMyVoiceStatus,
  onVoiceState,
  playAside,
  pushToTalk,
  sayMeanwhile,
  setVoiceRoster,
  speak,
  stopSpeaking,
  toolResult,
  voiceStatus,
  type StopReason,
  type Utterance,
  type VoiceStatus,
  type Hearing,
  type LearnLanguage,
} from "./api";
import { announcement, movedRows, movedTo, spokenIn, switchAsked, switchSaid, type SwitchAsked } from "./channels";
import { titleOf } from "../rooms/workList";
import { targetDm } from "./dms";
import { voiceEngine } from "./engines";
import { claimMode, forget, holdDone, micFailed, owner, pressHold, releaseHold, repliesOver, replyStarted, switchTalk, toggleMute, toggleTalk, useMic } from "./mic";
import type { VoiceSpec } from "../platform";
import { added, asked, failureIn, forModel, missingAgent, newAnswers, resolveAgent, saysWhenTurnsEnd, hearingIn, sameHearing, speechOf, turnsOver, voiceFor, voiceRoster, wakeNames } from "./route";
import { ERROR_IN_CHAT, speakable } from "./speakable";
import { atSpeed, NORMAL, withSpeed } from "./speed";
import { atNight, heardBy, newsOf, SAMPLE_UPDATE, SPEECH_FEATURE, SPOKEN, updateInChat, type Spoken } from "./updates";
import { useVoiceStore } from "./store";
import { audioAmiss, NOTHING_AMISS } from "./view";
import { moodOf, type Mood } from "../face/mood";
import { failureKey, whoseVoice, type CloudVoiceFailed } from "./cloudVoice";

/** The cloud voice failures already told, each once while Desk runs. */
const told = new Set<string>();

const ANSWER_WAIT_MS = 10 * 60_000;
const SEND_TRIES = 60;
const SEND_RETRY_MS = 150;
/** How long an engine given something to say may go without saying it's speaking. */
export const REPLY_SILENCE_MS = 10_000;
/** How long a boss given what was said may go with no turn of its own,
 *  or without its closing words after one, before its answer is over. */
export const BOSS_QUIET_MS = 10_000;

const failed = (e: unknown) => useVoiceStore.setState({ error: e instanceof Error ? e.message : String(e) });

/** Starts voice again as turning it on does, when it's on: once the person
 *  let Desk use the microphone. */
export const retryVoice = (): void => {
  const { voice, voiceEngine: engine } = useSettings.getState();
  if (!voice) return;
  useVoiceStore.setState({ error: null });
  enableVoice(voiceEngine(engine).id).catch(failed);
};

/** Where an answer goes: read aloud (the cascade), back to the cloud voice
 *  model that asked, which says it in its own words, or nowhere but the
 *  DM, where it's read. */
interface Reply {
  /** `meanwhile`: said while the answer is still to come. */
  answer: (text: string, meanwhile?: boolean) => void;
}

/** An answer on its way to the engine, which is told before it's over. */
let saying = 0;
/** The claim on the way to the engine, if any: what's said next waits for it. */
let claiming: Promise<unknown> | null = null;

/** How an answer left the talking head feeling, while it's on. */
const feel = (mood: Mood): void => {
  if (useSettings.getState().talkingHead) useVoiceStore.setState({ mood });
};

let replyWatch: ReturnType<typeof setTimeout> | null = null;

const unwatchReply = (): void => {
  if (replyWatch) clearTimeout(replyWatch);
  replyWatch = null;
};

/** Holding the engine for an answer ends when it reports it has finished
 *  speaking, which an engine that never reports speaking won't. So a while after
 *  it was given something, it must be speaking, or still being given it. */
const watchReply = (): void => {
  unwatchReply();
  replyWatch = setTimeout(() => {
    replyWatch = null;
    if (useMic.getState().replying === 0) return;
    if (saying > 0 || claiming) watchReply();
    else if (useVoiceStore.getState().status.state !== "speaking") repliesOver();
  }, REPLY_SILENCE_MS);
};

/** Read aloud in `agent`'s voice as it is when each part is said, so a
 *  speed the agent changes mid-answer is heard at once. An answer to a DM
 *  (`held`) keeps the engine up to say it, starting it again if nobody has
 *  the microphone now. */
const aloud = (agent: Agent | null, held = false, voice?: VoiceSpec): Reply => ({
  answer: (text, meanwhile = false) => {
    if (!text.trim()) return;
    useVoiceStore.setState({ speakingFor: agent && agentKey(agent) });
    if (held) replyStarted();
    void toEngine(text, () => voice ?? (agent ? voiceOf(agent) : undefined), meanwhile).then(
      () => {
        if (held) watchReply();
      },
      (e: unknown) => {
        failed(e);
        if (held) repliesOver();
      },
    );
  },
});

/** Gives `text` to the engine to say in the voice `voice` gives as it's
 *  said, once any claim on the engine is through; whether the engine took
 *  it, not when a stop came first. */
const toEngine = (text: string, voice: () => VoiceSpec | undefined, meanwhile: boolean): Promise<boolean> => {
  const say = () => {
    saying++;
    return (meanwhile ? sayMeanwhile : speak)(text, voice()).finally(() => saying--);
  };
  return claiming ? claiming.then(say) : say();
};

const toModel = (callId: string): Reply => ({
  answer: (text) => void toolResult(callId, text).catch(failed),
});

/** Dictated: the answer is on screen in the DM. */
const inWriting: Reply = { answer: () => undefined };

/** The voice an agent's answers are read in, from Desk's settings. */
const voiceOf = (agent: Agent): VoiceSpec => {
  const { agentVoices, defaultVoice, voiceSpeeds } = useSettings.getState();
  return voiceFor(agent, agentVoices, defaultVoice, voiceSpeeds);
};

/** How `agent` (by key) answers what's said in its DM. */
export const replyOf = (agent: string): "spoken" | "written" =>
  useSettings.getState().writtenReplies.includes(agent) ? "written" : "spoken";

/** Has `agent` answer what's said in its DM aloud or in writing, from now on. */
export const setReply = (agent: string, reply: "spoken" | "written"): void => {
  const { writtenReplies, set } = useSettings.getState();
  const others = writtenReplies.filter((a) => a !== agent);
  set({ writtenReplies: reply === "written" ? [...others, agent] : others });
};

/** Whether `agent` (by key) is heard in more than English. */
export const hearsMore = (agent: string): boolean => useSettings.getState().multilingual.includes(agent);

/** Has `agent` heard in more than English (Portuguese, Spanish, French…),
 *  or in English alone, from now on. */
export const setHearsMore = (agent: string, on: boolean): void => {
  const { multilingual, set } = useSettings.getState();
  const others = multilingual.filter((a) => a !== agent);
  set({ multilingual: on ? [...others, agent] : others });
  if (!on) setLearning(agent, null);
};

/** What `agent` (by key) hears what's said to them in. */
export const hearingOf = (agent: string): Hearing => {
  const { multilingual, learning } = useSettings.getState();
  return hearingIn(agent, multilingual, learning);
};

/** Has `agent` (by key) talked to by someone learning `language`, heard by
 *  OpenAI, or by nobody learning anything (`null`), from now on. */
export const setLearning = (agent: string, language: LearnLanguage | null): void => {
  const { [agent]: _was, ...others } = useSettings.getState().learning;
  useSettings.getState().set({ learning: language ? { ...others, [agent]: language } : others });
};

/** How fast `agent` (by key) speaks. */
export const speedOf = (agent: string): number => useSettings.getState().voiceSpeeds[agent] ?? NORMAL;

/** Has `agent` (by key) speak at `speed` from now on: what it says next is
 *  heard at it. */
export const setSpeed = (agent: string, speed: number): void => {
  const { voiceSpeeds, set } = useSettings.getState();
  set({ voiceSpeeds: withSpeed(voiceSpeeds, agent, speed) });
};

/** How `agent`'s (by key) updates are read aloud, if they are. */
export const spokenOf = (agent: string): Spoken | null => useSettings.getState().spokenUpdates[agent] ?? null;

/** Has `agent`'s (by key) updates read aloud as `spoken` says, or none,
 *  from now on. */
export const setSpoken = (agent: string, spoken: Spoken | null): void => {
  const { spokenUpdates, set } = useSettings.getState();
  const { [agent]: _was, ...others } = spokenUpdates;
  set({ spokenUpdates: spoken ? { ...others, [agent]: spoken } : others });
};

/** Whether voice is on and its engine running, to say anything with. */
const voiceOn = (): boolean => useSettings.getState().voice && useVoiceStore.getState().status.state !== "off";

/** Reads `text`, something delivered to be spoken, aloud in `agent`'s voice,
 *  or `voice`, while voice is on. */
export const readAloud = (agent: Agent, text: string, voice?: VoiceSpec): void => {
  if (!voiceOn()) return;
  aloud(agent, false, voice).answer(speakable(text));
};

/** The voice `agent`'s updates are said in, as `spoken` chooses: another,
 *  at the agent's own speed, or its own. */
const updateVoice = (agent: Agent, spoken: Spoken): VoiceSpec => {
  const own = voiceOf(agent);
  return spoken.voice ? atSpeed(spoken.voice, own.speed ?? NORMAL) : own;
};

/** Whether `status` is a call, or talking with an agent: a cloud session,
 *  a conversation open, or something said to one being heard. */
const callIn = (status: VoiceStatus): boolean =>
  status.state === "live" ||
  status.state === "heard-name" ||
  status.state === "transcribing" ||
  (status.state === "listening" && status.conversation !== null);

/** Whether an engine with `status` is up to say what it's given. */
const upIn = (status: VoiceStatus): boolean => status.state !== "off" && status.state !== "downloading";

const engineUp = (): boolean => upIn(useVoiceStore.getState().status);

let asideTimer: ReturnType<typeof setTimeout> | undefined;

/** The speakers alone are quiet: stopped, played out, or taken over by an
 *  engine. */
const asideOver = (): void => {
  clearTimeout(asideTimer);
  if (useVoiceStore.getState().aside) useVoiceStore.setState({ aside: null });
};

/** Whether a call was going on as an agent began speaking: its answer in a
 *  conversation is part of the call. */
let callWhileSpeaking = false;
useVoiceStore.subscribe(({ status }, { status: before }) => {
  if (status?.state === "speaking" && before?.state !== "speaking") callWhileSpeaking = !!before && callIn(before);
  if (status && upIn(status) && before && !upIn(before)) asideOver();
});

/** Whether you're in a call or talking with an agent: as the engine says,
 *  the microphone held, or an answer to you still to come. */
const inCall = (): boolean => {
  const { status } = useVoiceStore.getState();
  const { talk, hold, replying } = useMic.getState();
  return (status.state === "speaking" ? callWhileSpeaking : callIn(status)) || talk !== null || hold !== null || replying > 0;
};

/** Whether an agent other than `agent` (by key) is speaking now. */
const anotherSpeaking = (agent: string): boolean => {
  const { status, speakingFor, aside } = useVoiceStore.getState();
  const engine = (saying > 0 || status.state === "speaking") && speakingFor !== null && speakingFor !== agent;
  return engine || (aside !== null && aside !== agent);
};

/** How long an update waits for a call to end before it's only said to be
 *  in the chat. */
export const CALL_WAIT_MS = 10 * 60_000;

/** Resolves true once you're out of any call, or false at `until` (ms since
 *  the epoch), if given, if you're still in one. */
const outOfCall = (until?: number): Promise<boolean> =>
  new Promise((resolve) => {
    if (!inCall()) return resolve(true);
    const done = (free: boolean) => {
      clearTimeout(timer);
      stops.forEach((stop) => stop());
      resolve(free);
    };
    const check = () => !inCall() && done(true);
    const stops = [useVoiceStore.subscribe(check), useMic.subscribe(check)];
    const timer = until === undefined ? undefined : setTimeout(() => done(false), Math.max(0, until - Date.now()));
  });

/** Updates read aloud lately, by hub, agent and message: each of a hub's
 *  replicas signals a delivery. */
const updatesRead = new Set<string>();
const UPDATES_KEPT = 500;

/** The last update on its way to being said: each waits for the one before,
 *  so they're heard in the order they came. */
let updatesSaid: Promise<void> = Promise.resolve();

interface SaidAs {
  voice: VoiceSpec;
  brief: boolean;
  name: boolean;
}

/** `text`, `agent`'s words on `hub`, as the hub writes them to be heard in
 *  `voice`, in brief when `brief`, opening with `agent`'s name when `name`;
 *  rejects where the hub doesn't write them. */
const written = async (hub: HubRef, agent: Agent, text: string, { voice, brief, name }: SaidAs): Promise<string> => {
  const { speech } = await deskCall<{ speech: string }>(hub, "POST", `/api/desk/agents/${encodeURIComponent(agent.id)}/speech`, {
    text,
    voice: speechOf(voice),
    brief,
  });
  const words = speech.trim();
  if (!words) throw new Error(`${agent.name} found nothing to say.`);
  return name ? `${agent.name} here. ${words}` : words;
};

/** `text` as `written` has it heard; that it's in the chat where the hub
 *  can't write it. */
const toHear = async (hub: HubRef, agent: Agent, text: string, how: SaidAs): Promise<string> =>
  useChat.getState().hubFeatures[hub.id]?.has(SPEECH_FEATURE)
    ? written(hub, agent, text, how).catch(() => updateInChat(agent.name))
    : updateInChat(agent.name);

/** Has the speakers alone say `words` in `voice` as `agent`'s, the
 *  microphone left closed: how many milliseconds until they have, none when
 *  an engine came up to say it, null when a stop came first. */
const sayAside = async (agent: Agent, words: string, voice: VoiceSpec): Promise<number | null> => {
  const left = await playAside(voice, words);
  if (left !== null && left > 0 && !engineUp()) {
    clearTimeout(asideTimer);
    useVoiceStore.setState({ aside: agentKey(agent) });
    asideTimer = setTimeout(asideOver, left);
  }
  return left;
};

/** Resolves once the speakers alone are quiet, or at `most` ms. */
const asideQuiet = (most: number): Promise<void> =>
  new Promise((resolve) => {
    const done = () => {
      clearTimeout(longest);
      stop();
      resolve();
    };
    const longest = setTimeout(done, most);
    const stop = useVoiceStore.subscribe((s) => !s.aside && done());
    if (!useVoiceStore.getState().aside) done();
  });

/** Says `text` in `voice` as one of `agent`'s updates, whether or not voice
 *  is on: through the engine while it's up, else through the speakers alone.
 *  Rejects with what kept it from being said. */
const sayUpdate = async (agent: Agent, text: string, voice: VoiceSpec): Promise<void> => {
  const words = speakable(text);
  if (!words.trim()) return;
  if (engineUp()) aloud(agent, false, voice).answer(words);
  else await sayAside(agent, words, voice);
};

/** Says `words` in `voice` as `agent`'s, after the updates before it. */
const sayInTurn = (agent: Agent, words: Promise<string>, voice: VoiceSpec): void => {
  updatesSaid = updatesSaid.then(() => words).then((w) => sayUpdate(agent, w, voice).catch(failed));
};

/** Updates that waited out a call too long, by agent key: said to be in the
 *  chat once you're out of it. */
const behind = new Map<string, { agent: Agent; count: number; voice: VoiceSpec }>();

/** Says the updates that waited out a call too long are in the chat, once
 *  you're out of any call when their turn comes. */
const tellBehind = (): void =>
  void outOfCall().then(() => {
    updatesSaid = updatesSaid.then(() => {
      if (inCall()) return tellBehind();
      const told = [...behind.values()];
      behind.clear();
      return told.reduce(
        (before, { agent, count, voice }) => before.then(() => sayUpdate(agent, updateInChat(agent.name, count), voice).catch(failed)),
        Promise.resolve(),
      );
    });
  });

/** Has `agent`'s update, which waited out a call too long, said to be in
 *  the chat once you're out of it, with any others that did. */
const tellLater = (agent: Agent, voice: VoiceSpec): void => {
  const key = agentKey(agent);
  const first = behind.size === 0;
  behind.set(key, { agent, voice, count: (behind.get(key)?.count ?? 0) + 1 });
  if (first) tellBehind();
};

/** Reads `said` (its text `text`), delivered as `kind` by `agent` on `hub`,
 *  aloud as an update, once, while `agent` says updates of its news, as it
 *  chooses: in the words the hub writes for hearing it, in turn after the
 *  ones before, or once you're out of a call. */
export const readUpdate = (hub: HubRef, agent: Agent, kind: DeliveryKind, said: HubMessage, text: string): void => {
  const key = `${agentKey(agent)}/${said.id}`;
  const spoken = spokenOf(agentKey(agent));
  const news = newsOf(kind, said);
  if (!spoken || updatesRead.has(key) || !news || !heardBy(spoken, news)) return;
  updatesRead.add(key);
  if (updatesRead.size > UPDATES_KEPT) updatesRead.delete(updatesRead.values().next().value!);
  if (spoken.quietAtNight && atNight(new Date()) && !news.includes("needs_you")) return;
  if (!spoken.waitTurn && anotherSpeaking(agentKey(agent))) return;
  const voice = updateVoice(agent, spoken);
  const until = Date.now() + CALL_WAIT_MS;
  const words = () => toHear(hub, agent, text, { voice, brief: spoken.brief && news.includes("roundup"), name: spoken.name });
  if (!spoken.quietInCall || !inCall()) return sayInTurn(agent, words(), voice);
  void outOfCall(until).then((free) => (free ? sayInTurn(agent, words(), voice) : tellLater(agent, voice)));
};

/** What was announced lately, by conversation and message. */
const announced = new Set<string>();

/** Announces `said`, delivered as `kind` (its text `text`) in `agent`'s
 *  conversation `key`, while you're in a call with that boss in another of
 *  its conversations: what needs you with its question, a word that
 *  notifies by the conversation's name, each once; the rest of it is left
 *  for the chat. False when you're not, for it to be read as ever. */
export const announceElsewhere = (agent: Agent, key: string, kind: DeliveryKind, said: HubMessage, text: string): boolean => {
  const base = agentKey(agent);
  const chat = useChat.getState();
  const elsewhere =
    !!chat.conversations[base]?.features?.has(FEATURES.workChannels) &&
    inCall() &&
    useVoiceStore.getState().talkingWith === base &&
    mainKey(key) === base &&
    spokenIn(base) !== key;
  if (!elsewhere) return false;
  const words = announcement(base, key, kind, said, text);
  const once = `${key}/${said.id}`;
  if (words && !announced.has(once)) {
    announced.add(once);
    if (announced.size > UPDATES_KEPT) announced.delete(announced.values().next().value!);
    sayInTurn(agent, Promise.resolve(words), voiceOf(agent));
  }
  return true;
};

/** Told of each cloud voice that couldn't speak and was read by Kokoro
 *  instead. */
const fellBack = new Set<(failed: CloudVoiceFailed) => void>();

/** The longest a test update is waited for once it's being said. */
export const SAYING_MAX_MS = 2 * 60_000;

/** Resolves once the engine has said what it was given for `agent`, all
 *  of it, in `voice`; rejects if it hasn't started within
 *  `REPLY_SILENCE_MS`, is still going at `SAYING_MAX_MS`, or another voice
 *  said it. */
const untilSaid = (agent: Agent, voice: VoiceSpec): Promise<void> =>
  new Promise((resolve, reject) => {
    const speaking = () => useVoiceStore.getState().status.state === "speaking";
    let started = speaking();
    let otherVoice = false;
    const fell = (failed: CloudVoiceFailed) => {
      if (failed.provider === voice.provider && failed.voice === (voice.voice ?? null)) otherVoice = true;
    };
    const done = (end: () => void) => {
      clearTimeout(silence);
      clearTimeout(longest);
      stop();
      fellBack.delete(fell);
      end();
    };
    const over = () =>
      done(otherVoice ? () => reject(new Error(`${agent.name}’s chosen voice couldn’t say it, so Desk’s own voice did. Try again, or pick another voice.`)) : resolve);
    fellBack.add(fell);
    const stop = useVoiceStore.subscribe(() => {
      if (speaking()) started = true;
      else if (started) over();
    });
    const silence = setTimeout(() => {
      if (!started) done(() => reject(new Error("Voice didn’t say it. Try again, or check Settings → Voice.")));
    }, REPLY_SILENCE_MS);
    const longest = setTimeout(
      () => done(() => reject(new Error("Voice was still speaking after two minutes, so Desk stopped waiting. Try again."))),
      SAYING_MAX_MS,
    );
  });

/** An update and what its agent says of it. */
export interface Heard {
  update: string;
  said: string;
}

/** Agents, by key, whose test update is being written or said. */
const testing = new Set<string>();

/** What `agent`'s last words to you in its DM, or a sample, sound like as
 *  one of its updates, said now as it chooses (or as one starts) whatever
 *  else is going on: through the engine while it's up, else through the
 *  speakers alone. `onWritten` has the words and what it says once the
 *  hub has written them; resolves with them once they've been said, and
 *  rejects, in words for the person, when they can't be. */
export const testUpdate = async (hub: HubRef, agent: Agent, onWritten: (heard: Heard) => void): Promise<Heard> => {
  const key = agentKey(agent);
  if (testing.has(key)) throw new Error(`${agent.name}’s test update is already playing.`);
  testing.add(key);
  try {
    const spoken = spokenOf(key) ?? SPOKEN;
    const last = useChat.getState().conversations[key]?.messages.findLast((m) => m.role === "assistant" && m.content.trim());
    const update = last?.content.trim() ?? SAMPLE_UPDATE;
    const voice = updateVoice(agent, spoken);
    const unwritten = (cause: unknown) => new Error(`${agent.name} couldn’t write it to be heard.`, { cause });
    const said = await written(hub, agent, update, { voice, brief: false, name: spoken.name }).catch((e: unknown) => {
      throw unwritten(e);
    });
    const words = speakable(said);
    if (!words.trim()) throw unwritten(new Error(`${agent.name} found nothing to say.`));
    const heard = { update, said };
    onWritten(heard);
    const stopped = () => new Error("Stopped before it was said.");
    if (engineUp()) {
      useVoiceStore.setState({ speakingFor: key });
      if (!(await toEngine(words, () => voice, false))) throw stopped();
      await untilSaid(agent, voice);
    } else {
      const left = await sayAside(agent, words, voice);
      if (left === null) throw stopped();
      if (left > 0) await asideQuiet(SAYING_MAX_MS);
      else await untilSaid(agent, voice);
    }
    return heard;
  } finally {
    testing.delete(key);
  }
};

/** Stops whatever is being said, by the engine or the speakers alone. */
export const stopSaying = (): void => {
  asideOver();
  void stopSpeaking().catch(failed);
};

/** Agents whose answers aren't wanted aloud any more: stopped, or the
 *  conversation ended. Saying something to them again wants them back. */
const hushed = new Set<string>();

/** Ends `agent`'s spoken conversation: its answers stop being read out,
 *  whatever is left of them. */
export const endConversation = (agent: string): void => {
  hushed.add(agent);
  if (useMic.getState().talk === agent) toggleTalk(agent);
  stopSaying();
};

/** Moves the spoken conversation to `agent`: what the one before it was
 *  saying stops. */
export const switchConversation = (agent: string): void => {
  const was = useMic.getState().talk;
  if (!was || was === agent) return;
  hushed.add(was);
  switchTalk(agent);
  stopSaying();
};

/** Starts `agent`'s spoken conversation, moves the one going on to it, or
 *  ends it. */
export const talkOrEnd = (agent: string): void => {
  const { talk } = useMic.getState();
  if (talk === agent) endConversation(agent);
  else if (talk) switchConversation(agent);
  else toggleTalk(agent);
};

/** Hold to talk in `agent`'s DM: the microphone is its until what's said
 *  has gone. */
export const startHold = (agent: string): void => {
  pressHold(agent);
  void pushToTalk(true).catch(failed);
};

export const endHold = (): void => {
  if (!useMic.getState().pressed) return;
  releaseHold();
  void pushToTalk(false).catch(failed);
};

/** The latest Turns, until it stops, for `sayInTalk` and `bossTold`. */
let running: Turns | null = null;

/** Your answer to an exercise or form in `key`'s DM while you're talking
 *  with it: sent as part of the talk, so the agent answers it aloud and the
 *  talk goes on. `shown` is what the voice bar shows you said. False when
 *  that DM isn't talking, or answers in writing: send it as typed. */
export const sayInTalk = (key: string, text: string, shown: string): boolean => {
  const { talk, hold } = useMic.getState();
  if (!running || talk !== key || hold || replyOf(key) === "written") return false;
  running.heard({ agent: null, text }, false);
  useVoiceStore.setState({ transcript: shown });
  return true;
};

/** Takes `text`, a boss's own words to you in its conversation `key` (its
 *  DM, or a work channel of it; message `id`), as its answer to what was
 *  said to it aloud there. Closing words reach here only when the hub told
 *  them you, never as a second copy of what it already told. False when
 *  nothing said to it there waits for one. */
export const bossTold = (key: string, id: string, text: string): boolean => running?.told(key, id, text) ?? false;

/** Takes `text`, a quick reply (message `id`) in conversation `key` to what
 *  was said aloud there, on a hub that has it heard: said at once, and the
 *  answer still waited for, said only for what it adds. False when nothing
 *  said aloud there waits for one, or the hub doesn't have it heard. */
export const quickTold = (key: string, id: string, text: string): boolean => running?.quick(key, id, text) ?? false;

/** A part of an answer a voice model is given at its end, by the message it
 *  came in where it has one. */
interface Part {
  id?: string;
  text: string;
}

/** An answer waited for: `told` takes a boss's own words to you as part of
 *  it, and `quick` a quick reply ahead of it. */
interface Wait {
  done: () => void;
  told: (id: string, text: string) => boolean;
  quick: (id: string, text: string) => boolean;
}

/** Spoken turns: each utterance goes to its agent's DM through the chat
 *  store — the DM holding the microphone's, else the agent it named; for a
 *  boss, the work channel open in it — and the answer goes back when it
 *  finishes. Answers are waited for by conversation; what's hushed and
 *  waiting is by agent. */
export class Turns {
  private current: Agent | null = null;
  private waiting = new Map<string, Wait>();
  /** Agents nothing has been said for yet but what was said at once. */
  private acked = new Set<string>();
  private speaking = false;
  /** The name the engine last said it heard called, or opened a cloud
   *  session for. */
  private named: string | null = null;

  constructor() {
    running = this;
  }

  status(s: VoiceStatus) {
    if (s.state === "off" || (s.state === "listening" && s.conversation === null)) this.current = null;
    if (s.state === "off" && useVoiceStore.getState().talkingWith) useVoiceStore.setState({ talkingWith: null });
    if (s.state !== "speaking") this.calling(s.state === "heard-name" || s.state === "live" ? s.agent : null);
    if (s.state !== "listening" && s.state !== "speaking" && useVoiceStore.getState().notice) useVoiceStore.setState({ notice: null });
    if (s.state !== "speaking" && useVoiceStore.getState().speakingFor) useVoiceStore.setState({ speakingFor: null });
    if (s.state === "speaking") this.speaking = true;
    else if (this.speaking && saying === 0) {
      this.speaking = false;
      repliesOver();
    }
  }

  /** Whoever is newly called by name, or opened a cloud session, is who
   *  the person is talking with, until something said goes to someone else. */
  private calling(named: string | null) {
    if (named === this.named) return;
    this.named = named;
    const agent = named && resolveAgent(named, useChat.getState().roster, null, null);
    if (agent) useVoiceStore.setState({ talkingWith: agentKey(agent) });
  }

  /** What was being read out was stopped: the rest of those answers aren't
   *  wanted, unless something more is said to the agent, and the engine needn't
   *  stay up to say them. What was said at once, stopped by anything but
   *  Desk asking, leaves the answer to come. */
  stopped(reason: StopReason) {
    for (const key of this.waiting.keys()) if (!this.acked.delete(key) || reason === "asked") hushed.add(mainKey(key));
    unwatchReply();
    repliesOver();
  }

  /** `acknowledge`: say at once, to a spoken request that takes work, that
   *  it was taken. */
  heard(u: Utterance, acknowledge = true) {
    const chat = useChat.getState();
    const mic = owner();
    if (mic?.mode === "hold") holdDone();
    const agent = mic ? (chat.roster.find((a) => agentKey(a) === mic.agent) ?? null) : resolveAgent(u.agent, chat.roster, this.current, chat.activeAgent);
    const written = !!mic && !u.callId && replyOf(mic.agent) === "written";
    const reply = u.callId ? toModel(u.callId) : written ? inWriting : aloud(agent, !!mic);
    const quickly = u.callId ? aloud(agent) : reply;
    useVoiceStore.setState({ transcript: u.text, heardBy: agent?.name ?? null, mood: "neutral", error: null, notice: null });
    if (!agent) {
      feel("sorry");
      reply.answer(missingAgent(u.agent, wakeNames(chat.roster, () => [])));
      return;
    }
    const key = agentKey(agent);
    hushed.delete(key);
    useVoiceStore.setState({ talkingWith: key });
    if (mic) chat.watchDm(key);
    else {
      this.current = agent;
      chat.openDm(key);
    }
    const place = chat.conversations[key]?.features?.has(FEATURES.workChannels) ? switchAsked(u.text, chat.channels[key] ?? []) : null;
    if (place) return this.switched(key, place, reply);
    const to = spokenIn(key);
    const ack = acknowledge && !u.callId && !written ? acknowledgement(u.text) : null;
    if (ack) reply.answer(ack, true);
    const voice: DeskVoice = written
      ? { reply: "written" }
      : { reply: "spoken", speech: u.callId ? { provider: voiceEngine(useSettings.getState().voiceEngine).id } : speechOf(voiceOf(agent)) };
    const done = this.awaitAnswer(to, agent.name, reply, quickly, Boolean(u.callId), u.text);
    if (ack) this.acked.add(to);
    const attempt = (n: number) => {
      if (useChat.getState().send(to, u.text, { voice })) return;
      if (n < SEND_TRIES) setTimeout(() => attempt(n + 1), SEND_RETRY_MS);
      else {
        done();
        feel("sorry");
        if (written) useVoiceStore.setState({ error: `Couldn’t reach ${agent.name}.` });
        else reply.answer(`I couldn't reach ${agent.name}.`);
      }
    };
    attempt(0);
  }

  /** Boss `base`'s DM shows the place `asked` names, and says so: what was
   *  said to its other conversations is waited for no more. Places it
   *  could be are named, for the person to say which. */
  private switched(base: string, asked: SwitchAsked, reply: Reply) {
    if ("to" in asked) {
      openChannel(base, asked.to.anchor);
      const to = spokenIn(base);
      for (const [key, wait] of [...this.waiting]) if (mainKey(key) === base && key !== to) wait.done();
    }
    reply.answer(switchSaid(asked));
  }

  /** A boss's own words to you in its conversation `key`, `id`, for the
   *  answer waited for there. */
  told(key: string, id: string, text: string): boolean {
    return this.waiting.get(key)?.told(id, text) ?? false;
  }

  /** A quick reply in conversation `key`, `id`, for the answer waited for there. */
  quick(key: string, id: string, text: string): boolean {
    return this.waiting.get(key)?.quick(id, text) ?? false;
  }

  /** Waits for the agent to answer, until its turn ends: each part of the
   *  answer is read out as it finishes, or for a voice model, which can take
   *  one result, all of it at the end. A boss that runs its DM as one
   *  conversation and takes what was said into it answers in its own words
   *  (`told`), until the closing words its own turn ended with come, or it
   *  has been `BOSS_QUIET_MS` without a turn. What was said (`words`) in a
   *  boss's main and moved to one of its work channels is answered there:
   *  where it went is said, and the answer waited for there, after what a
   *  voice model was given already (`given`). A quick reply on a hub that
   *  has it heard is said at once through `quickly`, and the answer's next
   *  part only for what it adds. */
  private awaitAnswer(
    key: string,
    name: string,
    reply: Reply,
    quickly: Reply,
    cloud: boolean,
    words: string,
    given: readonly Part[] = [],
  ): () => void {
    this.waiting.get(key)?.done();
    const base = mainKey(key);
    const since = Date.now();
    const baseline = asked(useChat.getState().conversations[key]);
    const kept = key === base ? movedRows(base) : null;
    const whole: Part[] = [...given];
    const toldIds = new Set<string>();
    const heardIds = new Set<string>();
    const quickIds = new Set<string>();
    let quickSaid: string | null = null;
    let closing: ReturnType<typeof setTimeout> | null = null;
    let closingId: string | undefined;
    let inTurn = false;
    const giveUp = setTimeout(() => done(), ANSWER_WAIT_MS);
    const unclose = () => {
      if (closing) clearTimeout(closing);
      closing = null;
      closingId = undefined;
    };
    const quiet = () => {
      closing ??= setTimeout(answered, BOSS_QUIET_MS);
    };
    const ownEnded = (id: string | undefined) => {
      closingId = id;
      if (id !== undefined && toldIds.has(id)) answered();
      else quiet();
    };
    const hear = (parts: readonly { id?: string; content: string; speech?: string }[]) => {
      const fresh = parts.filter((p) => p.id === undefined || !quickIds.has(p.id));
      if (!fresh.length) return;
      fresh.forEach((p) => p.id !== undefined && heardIds.add(p.id));
      this.acked.delete(key);
      feel(moodOf(fresh.map((p) => p.content).join(" ")));
      for (const part of fresh) {
        const text = cloud ? forModel(part.content) : speakable(part.speech ?? part.content);
        const adds = quickSaid === null ? text : added(quickSaid, text);
        const repeated = quickSaid !== null && !adds.trim();
        quickSaid = null;
        if (repeated) continue;
        if (cloud) whole.push({ ...(part.id !== undefined ? { id: part.id } : {}), text: adds });
        else if (!hushed.has(base)) reply.answer(adds);
      }
    };
    const quick = (id: string, text: string): boolean => {
      if (!useChat.getState().conversations[base]?.features?.has(FEATURES.quickVoice)) return false;
      if (quickIds.has(id)) return true;
      quickIds.add(id);
      quickSaid = speakable(text);
      const given = whole.findIndex((p) => p.id === id);
      if (given >= 0) whole.splice(given, 1);
      else if (heardIds.has(id)) return true;
      this.acked.delete(key);
      if (!hushed.has(base)) quickly.answer(quickSaid, true);
      return true;
    };
    const answered = () => {
      done();
      if (cloud) reply.answer(whole.length ? whole.map((p) => p.text).join(" ") : `${name} had ${quickIds.size > 0 ? "nothing to add" : "nothing to say"}.`);
    };
    const unsubscribe = useChat.subscribe((s, prev) => {
      const went = kept && s.histories[key] !== prev.histories[key] ? movedTo(base, words, kept) : undefined;
      if (went) {
        done();
        const where = `Moved to ${titleOf(went)}.`;
        if (!cloud && !hushed.has(base)) reply.answer(where);
        this.awaitAnswer(threadKey(base, went.anchor), name, reply, quickly, cloud, words, cloud ? [...whole, { text: where }] : []);
        return;
      }
      const before = prev.conversations[key];
      const after = s.conversations[key];
      if (!before || !after || before === after) return;
      const answers = newAnswers(before, after, since).filter((m) => !after.endsOwn || m.replyTo !== undefined);
      if (answers.length) inTurn = true;
      hear(answers);
      const failure = failureIn(before, after);
      if (failure !== null) {
        feel("sorry");
        done();
        if (cloud && whole.length) reply.answer(whole.map((p) => p.text).join(" "));
        else if (!hushed.has(base)) reply.answer(`${name} couldn't answer. ${ERROR_IN_CHAT}`);
        return;
      }
      const over = saysWhenTurnsEnd(after) ? turnsOver(before, after, baseline) : answers.length > 0;
      if (!after.endsOwn || inTurn) {
        if (over) answered();
      } else if (after.ownSince !== undefined) unclose();
      else if (before.ownSince !== undefined) ownEnded(after.closedWith);
      else if (over) quiet();
    });
    const told = (id: string, text: string): boolean => {
      if (!useChat.getState().conversations[key]?.endsOwn) return false;
      if (toldIds.has(id)) return true;
      toldIds.add(id);
      hear([{ id, content: text }]);
      if (id === closingId) answered();
      return true;
    };
    const done = () => {
      clearTimeout(giveUp);
      unclose();
      unsubscribe();
      if (this.waiting.get(key) === wait) {
        this.waiting.delete(key);
        this.acked.delete(key);
      }
      // The turn is over, but its last part may only now be starting to be said.
      if (useMic.getState().replying > 0) watchReply();
      if ([...this.waiting.keys()].some((k) => mainKey(k) === base)) return;
      useVoiceStore.setState((s) => {
        const { [base]: _gone, ...waiting } = s.waiting;
        return { thinking: this.waiting.size > 0, waiting };
      });
    };
    const wait: Wait = { done, told, quick };
    this.waiting.set(key, wait);
    useVoiceStore.setState((s) => ({ thinking: true, waiting: { ...s.waiting, [base]: true } }));
    return done;
  }

  stop() {
    if (running === this) running = null;
    for (const wait of [...this.waiting.values()]) wait.done();
    this.current = null;
  }
}

/** Gives the engine to whoever has the microphone (see `mic.ts`) whenever
 *  that changes; one that can't be had goes back to voice by name, saying
 *  why (`micFailed`). */
const followMic = (): (() => void) => {
  // Whose language to hear in: the owner's, or, while nobody has the
  // microphone and their answer is still read out, the last owner's.
  let last = owner()?.agent ?? null;
  const hearing = (): Hearing => (last ? hearingOf(last) : "english");
  let mode = claimMode();
  let hears = hearing();
  const claim = (next: typeof mode) => {
    const claimed: Promise<unknown> = claimVoice(next, hears)
      .catch((e: unknown) => {
        const who = owner();
        if (who) micFailed(who, e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (claiming === claimed) claiming = null;
      });
    claiming = claimed;
    return claimed;
  };
  if (mode) void claim(mode);
  const stopMic = useMic.subscribe((s) => {
    last = owner(s)?.agent ?? last;
    const next = claimMode(s);
    const h = hearing();
    if (next === mode && sameHearing(h, hears)) return;
    mode = next;
    hears = h;
    void claim(next);
  });
  const stopSettings = useSettings.subscribe(() => {
    const h = hearing();
    if (sameHearing(h, hears)) return;
    hears = h;
    void claim(mode);
  });
  return () => {
    stopMic();
    stopSettings();
  };
};

/** How often what's amiss with the audio is read while a DM has the
 *  microphone. */
const AUDIO_MS = 1000;

/** Keeps the voice store's `audio` current while a DM has the microphone. */
const watchAudio = (): (() => void) => {
  let reading = false;
  const t = setInterval(() => {
    const { talk, hold } = useMic.getState();
    if (!talk && !hold) {
      if (useVoiceStore.getState().audio !== NOTHING_AMISS) useVoiceStore.setState({ audio: NOTHING_AMISS });
      return;
    }
    if (reading) return;
    reading = true;
    Promise.resolve()
      .then(audioNow)
      .then((now) => {
        const audio = audioAmiss(now);
        if (JSON.stringify(audio) !== JSON.stringify(useVoiceStore.getState().audio)) useVoiceStore.setState({ audio });
      })
      .catch(() => undefined)
      .finally(() => {
        reading = false;
      });
  }, AUDIO_MS);
  return () => clearInterval(t);
};

/** Voice, while `enabled`: wake on roster names, push-to-talk on the
 *  `pushToTalk` shortcut, requests to the named agent, answers read
 *  aloud or handed back to the cloud voice model, on the engine Desk's
 *  settings name. Whatever `enabled` is, a DM can take the microphone
 *  (`talkHere`, `holdToTalkHere`, or its own buttons), pausing voice by
 *  name until it gives it back.
 *  Mount once in the main window, e.g. `useVoice(useSettings((s) => s.voice))`. */
/** When "Ignored someone" was last shown. */
let lastSomeone: number | null = null;

export function useVoice(enabled: boolean) {
  const engine = voiceEngine(useSettings((s) => s.voiceEngine)).id;
  const roster = useChat((s) => s.roster);
  const agentVoices = useSettings((s) => s.agentVoices);
  const formerNames = useSettings((s) => s.formerNames);
  const multilingual = useSettings((s) => s.multilingual);
  const learning = useSettings((s) => s.learning);
  const members = voiceRoster(roster, agentVoices, (a) => formerNames[agentKey(a)] ?? [], (key) => hearingIn(key, multilingual, learning));
  const membersKey = JSON.stringify(members);

  useEffect(() => {
    if (enabled) {
      useVoiceStore.setState({ error: null, notice: null });
      enableVoice(engine).catch(failed);
    } else void disableVoice().catch(failed);
  }, [enabled, engine]);

  useEffect(() => {
    setVoiceRoster(members).catch(failed);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the roster is tracked through `membersKey`
  }, [membersKey]);

  useEffect(() => {
    const turns = new Turns();
    const stops: Promise<() => void>[] = [
      onVoiceState((status) => {
        turns.status(status);
        useVoiceStore.setState({ status });
      }),
      onUtterance((u) => turns.heard(u)),
      onUnheard(holdDone),
      onSpeechStopped((reason) => turns.stopped(reason)),
      onVoiceError((message) => useVoiceStore.setState({ error: message })),
      onCloudVoiceFailed((failed) => {
        const problem = { ...failed, agent: whoseVoice(failed, useVoiceStore.getState().speakingFor, useSettings.getState().agentVoices) };
        fellBack.forEach((f) => f(failed));
        if (told.has(failureKey(problem))) return;
        told.add(failureKey(problem));
        useVoiceStore.setState({ cloudVoice: problem });
      }),
      onVoiceNotice((notice) => useVoiceStore.setState({ notice })),
      onOnlyMyVoice((onlyMyVoice) => useVoiceStore.setState({ onlyMyVoice })),
      onVoiceHeard((who) => {
        const now = Date.now();
        if (!shown(who, now, lastSomeone)) return;
        if (who === "someone") lastSomeone = now;
        useVoiceStore.setState({ heard: { who } });
      }),
    ];
    const unfollow = followMic();
    const unwatchAudio = watchAudio();
    // A talk with an agent its hub no longer lists, or whose hub is gone,
    // ends; one whose hub couldn't be read goes on.
    const unwatchRoster = useChat.subscribe((s, prev) => {
      if (s.roster === prev.roster || !s.rosterRead) return;
      const { talk, hold, problem } = useMic.getState();
      const gone = (agent: string) => {
        const hub = hubOf(agent);
        return !s.hubs.some((h) => h.id === hub) || (!s.rosterErrors[hub] && !s.roster.some((a) => agentKey(a) === agent));
      };
      for (const agent of new Set([talk, hold, problem?.agent])) if (agent && gone(agent)) forget(agent);
    });
    useVoiceStore.setState({ here: true });
    voiceStatus()
      .then((status) => useVoiceStore.setState({ status }))
      .catch(failed);
    onlyMyVoiceStatus()
      .then((onlyMyVoice) => useVoiceStore.setState({ onlyMyVoice }))
      .catch(() => undefined);
    return () => {
      turns.stop();
      unfollow();
      unwatchAudio();
      unwatchRoster();
      useVoiceStore.setState({ here: false });
      for (const stop of stops) void stop.then((f) => f());
    };
  }, []);

  const holdKeys = useSettings((s) => (s.loaded ? s.keys.pushToTalk : null));
  useGlobalShortcut("pushToTalk", enabled ? holdKeys : null, (e) => void pushToTalk(e.state === "Pressed").catch(failed));
  useAppShortcut(
    "talkHere",
    () => {
      const dm = targetDm();
      const talk = useMic.getState().talk;
      if (dm) talkOrEnd(dm);
      else if (talk) endConversation(talk);
    },
    true,
    { fromFields: false },
  );
  useAppShortcut("muteTalk", toggleMute, useMic((m) => m.talk !== null), { fromFields: false });
  useAppHold(
    "holdToTalkHere",
    () => {
      const dm = targetDm();
      if (dm) startHold(dm);
    },
    endHold,
  );
}
