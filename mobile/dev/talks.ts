import type { TalkTimes, TalkView, VoiceMaker } from "../src/native";
import type { Outgoing } from "../src/outbox";

const LATE = { id: "late", agent: "desk", at: new Date().toISOString(), after: null, tried: false } as const;
const notSent: Outgoing = { ...LATE, text: "And tell Juno the pages look good", state: "refused" };
const unsure: Outgoing = { ...LATE, id: "unsure", text: "Move the email to tomorrow", state: "unsure", tried: true };

const ASKED = { text: "What’s waiting on me?", isFinal: true };
const ANSWER = "Your billing fix passed every test. It wants to go to main. Shall I open it for you?";
const LONG =
  "Before I start I looked at all four shops, and three of them already take the new address format, so only the one that still uses the old import needs changing, which I can do tonight while nobody is ordering, and then check every order from the last week again.";

/** A spoken conversation at each stand it can have, by the name `?talk=` gives
 *  it in the dev page. */
export const TALKS: Record<string, Partial<TalkView>> = {
  starting: {},
  ready: { microphone: "on" },
  listening: { phase: "listening" },
  hearing: { phase: "listening", hears: true, heard: { text: "What’s waiting on", isFinal: false } },
  makingOut: { phase: "listening", isHeardThere: true, heard: { text: "You now vo a praia", isFinal: false } },
  heldMakingOut: { phase: "listening", listens: "held", interrupts: "byTap", isHeardThere: true },
  thinking: { phase: "thinking", heard: ASKED },
  working: { phase: "thinking", heard: { text: "Run the search tests again, please", isFinal: true }, doing: "running a command" },
  speaking: { phase: "speaking", heard: ASKED, saying: ANSWER },
  byTap: { phase: "speaking", interrupts: "byTap", heard: ASKED, saying: ANSWER },
  long: { phase: "speaking", interrupts: "byTap", heard: { text: "Can you go through each of the shops and tell me which ones still need the new address format, and how long it would take you?", isFinal: true }, saying: LONG },
  muted: { phase: "listening", microphone: "muted", heard: ASKED },
  mutedSpeaking: { phase: "speaking", microphone: "muted", heard: ASKED, saying: ANSWER },
  held: { phase: "listening", listens: "held", interrupts: "byTap" },
  pressed: { phase: "listening", listens: "held", interrupts: "byTap", isHeld: true, hears: true, heard: { text: "Start the", isFinal: false } },
  heldSpeaking: { phase: "speaking", listens: "held", interrupts: "byTap", heard: ASKED, saying: ANSWER },
  call: { phase: "paused", microphone: "off", why: "phoneCall", heard: { text: "And then", isFinal: false } },
  tap: { phase: "paused", microphone: "off", why: "unplugged", needsTap: true, heard: ASKED },
  interrupted: { phase: "paused", microphone: "off", why: "interrupted", needsTap: true },
  notAllowed: { phase: "paused", microphone: "off", why: "notAllowed" },
  silent: { phase: "paused", microphone: "off", why: "microphoneSilent" },
  lost: { phase: "listening", connection: "lost", heard: ASKED, saying: null },
  builtIn: { phase: "speaking", heard: ASKED, saying: ANSWER, lacks: { why: "noCredit", provider: "Fish Audio" } },
  notConnected: { phase: "speaking", heard: ASKED, saying: ANSWER, lacks: { why: "notConnected", provider: "Fish Audio" } },
  slow: { phase: "speaking", heard: ASKED, saying: ANSWER, lacks: { why: "slow", provider: "Fish Audio" } },
  computerSilent: { phase: "speaking", heard: ASKED, saying: ANSWER, lacks: { why: "computerSilent", provider: "Fish Audio" } },
  phoneNotAllowed: { phase: "speaking", heard: ASKED, saying: ANSWER, lacks: { why: "phoneNotAllowed", provider: "Fish Audio" } },
  notMoved: { phase: "listening", heard: ASKED, lacks: { why: "notMoved", provider: null } },
  onlyEnglish: { phase: "listening", heard: ASKED, onlyEnglish: "notFetched" },
  cantLoad: { phase: "listening", heard: ASKED, onlyEnglish: "cantLoad" },
  onlyEnglishYet: { phase: "listening", heard: ASKED, onlyEnglish: "next" },
  hot: { phase: "listening", notice: "The phone is getting hot." },
  speakingApproval: { phase: "speaking", microphone: "on", saying: "I’d like to archive 12 emails. Is that all right?", heard: { text: "Tidy up the inbox", isFinal: true }, asks: [{ what: "approval", words: "archive 12 emails" }] },
  onlyEnglishApproval: { phase: "thinking", heard: { text: "Tidy up the inbox", isFinal: true }, onlyEnglish: "notFetched", asks: [{ what: "approval", words: "archive 12 emails" }] },
  approval: { phase: "thinking", heard: { text: "Tidy up the inbox", isFinal: true }, asks: [{ what: "approval", words: "archive 12 emails" }] },
  signIn: { phase: "thinking", heard: { text: "Is anything left to review?", isFinal: true }, asks: [{ what: "signIn", words: "Desk wants to read your pull requests on GitHub." }] },
  notSent: { phase: "listening", heard: ASKED, messages: [notSent, unsure] },
  ending: { phase: "listening", microphone: "off", why: "asked" },
  endedAsked: { phase: "ended", microphone: "off", why: "asked" },
  endedIdle: { phase: "ended", microphone: "off", why: "idle" },
  endedHot: { phase: "ended", microphone: "off", why: "tooHot" },
  endedLost: { phase: "ended", microphone: "off", why: "lost", messages: [notSent] },
  endedRefuses: { phase: "ended", microphone: "off", why: "refusesPhone" },
  endedMayNotHear: { phase: "ended", microphone: "off", why: "mayNotHear" },
  endedUpdate: { phase: "ended", microphone: "off", why: "updateDesk" },
  endedTooOld: { phase: "ended", microphone: "off", why: "tooOld" },
  endedNoVoice: { phase: "ended", microphone: "off", why: "noVoice" },
  endedFailed: { phase: "ended", microphone: "off", why: "failed" },
};

const timesOf = (decided: number, agent: number, voice: VoiceMaker, made: number): TalkTimes => ({
  on: new Date().toISOString().slice(0, 10),
  words: decided - 90,
  decided,
  judged: null,
  sent: decided + 10,
  kept: decided + 140,
  firstWords: decided + agent,
  firstSentence: decided + agent + 260,
  firstSound: decided + agent + 280 + made,
  voice,
  made,
  tried: null,
  triedFor: null,
  isInterrupted: false,
});

export const TIMES: TalkTimes[] = [
  timesOf(610, 700, "kokoro", 260),
  timesOf(630, 900, "kokoro", 310),
  timesOf(1210, 640, "fish_audio", 820),
  timesOf(620, 3100, "fish_audio", 940),
  timesOf(640, 760, "fish_audio", 780),
  timesOf(600, 820, "kokoro", 280),
  { ...timesOf(650, 800, "kokoro", 290), tried: "fish_audio", triedFor: 5_000 },
];
