import type { RoomVerdict } from "../../src/voice/api";
import type { BossView, LineMessage, Need, Session, ShownRequest } from "../../src/hub/types";
import type { Need as Item } from "../../src/needs/api";
import type { Computer, Speech, SpeechModels, Workspace } from "../src/native";
import type { Said } from "../src/talk";
import type { Person } from "./hub";

const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();

export const session = (id: string, over: Partial<Session> = {}): Session => ({
  id,
  engine: "claude",
  name: id,
  goal: "",
  cwd: "~/code/shop",
  branch: null,
  origin: "desk",
  state: "idle",
  live: true,
  cliSessionId: null,
  lastPrompt: null,
  lastReply: null,
  currentTool: null,
  pending: null,
  approvals: "desk",
  createdAt: ago(200),
  updatedAt: ago(10),
  caps: { state: "hooks", approvals: "desk", resume: "byId", interrupt: "keys", plan: null, line: "submit", steer: "paste", notes: [] },
  ...over,
});

export const need = (id: string, over: Partial<Need> = {}): Need => ({
  id,
  kind: "approval",
  who: { kind: "agent", id: "desk", name: "Desk", engine: null },
  ask: `archive an email: ${id}`,
  options: null,
  since: ago(5),
  place: { kind: "agent" } as unknown as Need["place"],
  answer: { kind: "decide", at: { kind: "routed", requestId: id } },
  ...over,
});

export const request = (command: string, over: Partial<ShownRequest> = {}): ShownRequest => ({
  tool: "Bash",
  cwd: "~/code/shop",
  fields: [{ name: "command", value: command }],
  hidden: 0,
  whole: true,
  revision: command,
  ...over,
});

export const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  boss: "desk",
  kind: "decision",
  state: "open",
  blocking: false,
  title: id,
  what: "",
  since: ago(20),
  choices: [],
  forYou: false,
  undo: false,
  channel: "",
  ...over,
});

/** A message on session `to`'s line, of the person's own. */
export const tells = (id: string, to: string, text: string, over: Partial<LineMessage> = {}): LineMessage => ({
  id,
  at: new Date().toISOString(),
  from: { kind: "you", id: "you", name: "You" },
  to: { kind: "session", id: to, name: to },
  kind: "tell",
  text,
  inReplyTo: null,
  hop: 0,
  delivery: "queued",
  asked: null,
  escalation: null,
  deliveredAt: null,
  updatedAt: new Date().toISOString(),
  ...over,
});

export const boss = (over: Partial<BossView> = {}): BossView => ({
  scope: { kind: "ungrouped" },
  agent: "desk",
  name: "Desk",
  level: "act",
  state: "idle",
  ...over,
});

export const computer = (id: string, over: Partial<Computer> = {}): Computer => ({
  id,
  name: "Sam’s MacBook",
  link: "online",
  mayRun: false,
  seenAt: ago(0),
  unsent: 0,
  unsure: 0,
  ...over,
});

export const nobody = (): Person => ({ sessions: [], needs: [], items: [], bosses: [boss()], messages: [], dms: {}, agents: [{ id: "desk", name: "Desk", default: true }], talks: {}, lines: {}, working: [] });

export const says = (id: string, role: Said["role"], text: string, over: Partial<Said> = {}): Said => ({ id, role, text, at: ago(9), tools: [], hidden: 0, ...over });

const TESTS = `Good idea, I’ve set the limit to 20. The tests are still running:

\`\`\`sh
npm test -- search
\`\`\`

Next I’ll wait until you **pause typing** before asking the server.`;

const REPLY = `Will do. While you were out:

- The **welcome email** is done and ready to read.
- Search is much faster. Its tests are running.
- The billing fix wants to go to \`main\`: [see what it changes](https://example.com/shop/pull/42).`;

/** A day's work, for the dev page. */
export const sam = (): Person => ({
  ...nobody(),
  sessions: [
    session("billing-retry", {
      goal: "Retry failed card payments",
      state: "blocked",
      branch: "billing-retry",
      lastPrompt: "Cards that fail for a network error should be tried again.",
      lastReply: "The retry is in and its tests pass. It wants to go to `main` next.",
      pending: { id: "p1", tool: "Bash", detail: "git push origin main", since: ago(4), answerable: true },
      updatedAt: ago(4),
    }),
    session("search-speed", {
      engine: "codex",
      goal: "Make search feel instant",
      state: "working",
      branch: "search-speed",
      lastPrompt: "Keep it to the last 20 searches please",
      lastReply: "Good idea, I’ve set the limit to 20. The tests are still running:\n\n```sh\nnpm test -- search\n```\n\nNext I’ll wait until you **pause typing** before asking the server.",
      currentTool: "Running the tests",
      updatedAt: ago(0),
    }),
    session("welcome-email", { goal: "Write the email new customers get", state: "done", lastReply: "The email is ready to read.", updatedAt: ago(35) }),
    session("tidy-docs", { goal: "Bring the setup guide up to date", updatedAt: ago(190) }),
  ],
  needs: [
    need("push", {
      who: { kind: "session", id: "billing-retry", name: "billing-retry", engine: "claude" },
      ask: "Run git push origin main?",
      request: request("git push origin main"),
      since: ago(4),
      answer: { kind: "decide", at: { kind: "session", sessionId: "billing-retry", approvalId: "p1" } },
    }),
    need("budget", {
      ask: "Desk paused itself: it spent today’s budget",
      since: ago(50),
      answer: { kind: "decide", at: { kind: "breaker", subject: "agent:desk" } },
    }),
    need("receipts", {
      ask: "archive 12 emails",
      since: ago(90),
      answer: { kind: "decide", at: { kind: "batch", batch: "receipts", requestIds: Array.from({ length: 12 }, (_, i) => `r${i}`), from: "the scheduled job “Tidy the inbox”" } },
    }),
    need("currency", {
      kind: "question",
      who: { kind: "session", id: "search-speed", name: "search-speed", engine: "codex" },
      ask: "Which shops should search cover first?",
      options: ["The UK shop", "Every shop"],
      chose: "The UK shop, if nobody answers",
      since: ago(120),
      answer: { kind: "decide", at: { kind: "session", sessionId: "search-speed", approvalId: "q1" } },
    }),
  ],
  items: [
    item("plan", {
      title: "Which plan should new customers start on?",
      what: "The sign-up page needs one picked for people before it can go live.",
      source: "Desk",
      choices: [
        { label: "Monthly", then: "Most people try it first.", suggested: true },
        { label: "Yearly", then: "Cheaper overall, a bigger first bill.", suggested: false },
        { label: "Let them choose", then: "Nothing picked to start with.", suggested: false },
      ],
    }),
  ],
  bosses: [boss({ state: "working" }), boss({ agent: "juno", name: "Juno", scope: { kind: "group", group: "shop" } })],
  agents: [
    { id: "desk", name: "Desk", default: true },
    { id: "juno", name: "Juno", default: false },
    { id: "robin", name: "Robin", default: false },
  ],
  dms: {
    juno: [{ id: "j1", from: "assistant", text: "The shop’s new pages are ready to look at.", at: ago(240) }],
    robin: [{ id: "r1", from: "assistant", text: "Your notes from Monday are tidied up.", at: ago(1500) }],
  },
  talks: {
    "search-speed": [
      says("s1", "desk", "Make search feel instant. Start with what’s asked for most.", { at: ago(26) }),
      says("s2", "engine", "", { at: ago(25), tools: ["Read", "Grep"] }),
      says("s3", "engine", "Every keystroke asks the server. I’ll keep the last searches on the page instead.", { at: ago(24), tools: ["Edit", "Bash"], hidden: 1 }),
      says("s4", "session", "The billing page uses the same search box, so please keep its name.", { at: ago(12) }),
      says("s5", "person", "Keep it to the last 20 searches please", { at: ago(6) }),
      says("s6", "engine", TESTS, { at: ago(5), tools: ["Bash"] }),
    ],
  },
  messages: [
    { id: "m1", from: "user", text: "I’m heading out. Keep going on search and tell me if anything’s stuck.", at: ago(70) },
    { id: "m2", from: "assistant", text: REPLY, at: ago(69) },
    { id: "m3", from: "user", text: "Which one should I read first?", at: ago(2) },
    { id: "m4", from: "assistant", text: "The email. It’s short, and it goes to every new customer.", at: ago(1) },
  ],
});

/** Someone else on the same computer. */
export const priya = (): Person => ({
  ...nobody(),
  sessions: [session("price-list", { goal: "Priya’s price list", state: "working" })],
  needs: [need("priya-asks", { ask: "send an email: Priya’s price list" })],
  messages: [{ id: "p1", from: "assistant", text: "Your price list is nearly done, Priya.", at: ago(3) }],
});

export const workspace = (id: string, over: Partial<Workspace> = {}): Workspace => ({
  id,
  name: "Example Works",
  address: "https://hub.example.com",
  person: "Sam Example",
  state: "connected",
  ...over,
});

const VOICE_PARTS = [
  { does: "notices", bytes: 643_854 },
  { does: "understands", bytes: 108_035_095 },
  { does: "speaks", bytes: 148_710_413 },
] as const;

/** Desk's voice with the first `whole` of its models here, and `more` bytes
 *  of the next. */
export const speech = (whole: number, step: SpeechModels["step"], over: Partial<Speech> = {}, more = 0): Speech => {
  const sum = (parts: readonly { bytes: number }[]): number => parts.reduce((all, p) => all + p.bytes, 0);
  const here = sum(VOICE_PARTS.slice(0, whole)) + more;
  const parts = VOICE_PARTS.map((p, i) => ({ ...p, here: i < whole }));
  return { sets: [{ name: "talk", bytes: sum(VOICE_PARTS), here, parts, over: "free", step }], network: "free", onDisk: whole === VOICE_PARTS.length ? 285_844_688 : here, inUse: false, ...over };
};

const MINE_PARTS = [
  { does: "recognises", bytes: 29_281_678 },
  { does: "separates", bytes: 79_084_924 },
] as const;

/** `speech` with what tells voices apart: here once `step` is ready, else with
 *  `here` bytes of it. */
export const withMine = (speech: Speech, step: SpeechModels["step"], here = 0): Speech => {
  const isHere = step.type === "ready";
  const bytes = MINE_PARTS[0].bytes + MINE_PARTS[1].bytes;
  const parts = MINE_PARTS.map((p) => ({ ...p, here: isHere }));
  const had = isHere ? bytes : here;
  return { ...speech, sets: [...speech.sets, { name: "myVoice", bytes, here: had, parts, over: "free", step }], onDisk: speech.onDisk + had };
};

/** What a test came to, with so many times that Desk missed the person and
 *  took others for them, and how much was lost of what they read. */
export const verdict = (missed: number, accepted: number, lost = 1): RoomVerdict => ({
  passed: missed <= 1 && accepted <= 3 && lost <= 2,
  missed: { errors: missed, trials: 124, upper: (missed + 3) / 124 },
  accepted: { errors: accepted, trials: 380, upper: (accepted + 3) / 380 },
  missedShort: { errors: missed, trials: 31, upper: (missed + 3) / 31 },
  acceptedShort: { errors: accepted, trials: 96, upper: (accepted + 3) / 96 },
  roomVoices: 42,
  referenceVoices: 338,
  overlap: null,
  roomLevel: -44,
  speechAboveRoom: 18,
  ...(missed <= 1 && accepted <= 3 && { lost: { errors: lost, trials: 24, upper: (lost + 3) / 24 }, wrong: { errors: 9, trials: 118, upper: 0.13 } }),
});
