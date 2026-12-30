import type { Attachment, DeliveryKind, DeskBatch } from "../chat/types";
import type { Layout } from "../groups/model";

export type Engine = "claude" | "codex" | "gemini" | "copilot" | "opencode" | "cursor" | "devin" | "custom";

/** Where a session runs: a terminal, or Desk's own view of it. */
export type View = "terminal" | "desk";

/** What an engine can do in a view, as the hub drives it today. */
export interface Caps {
  state: "hooks" | "server" | "none";
  approvals: "desk" | "terminal" | "none";
  resume: "byId" | "none";
  interrupt: "keys" | "none";
  /** Whose plan windows its sessions report. */
  plan: "claude" | "codex" | null;
  /** It can start with its own reviewer answering its approvals
   *  ("Approve for me"); absent from older hubs. */
  approveForMe?: boolean;
  /** It can start asking its plan's faster tier ("Fast mode"); absent from
   *  older hubs. */
  fast?: boolean;
  /** Whether its sessions can each run on one of the person's accounts
   *  (`token`: a `setup-token` sign-in per account); absent from older hubs. */
  accounts?: "token" | "none";
  /** How Desk's line reaches its sessions: Desk's plugin submits, or it is
   *  typed in at the prompt; `none`, it has no line. Absent from older hubs. */
  line?: "submit" | "paste" | "none";
  /** How the person's Send now reaches a working turn; `none`: queue only.
   *  Absent from older hubs. */
  steer?: "paste" | "turnSteer" | "none";
  /** What the person reads beside it. */
  notes: string[];
}

/** Who an engine on the hub's computer is signed in as. `plan` is the
 *  plan's name as the engine says it ("ultra", "pro"): shown as it is. */
export type SignIn =
  | { state: "in"; via: "plan" | "key" | "vendor"; who: string | null; plan: string | null }
  | { state: "out" }
  | { state: "unknown" };

/** One engine as Settings → Engines and the new session dialog show it. */
export interface EngineInfo {
  engine: Engine;
  title: string;
  program: string | null;
  /** Whether its program runs; null until the hub has looked. */
  installed: boolean | null;
  version: string | null;
  signIn: SignIn;
  /** The views the hub starts it in, the default first: none while it can't. */
  views: View[];
  caps: Partial<Record<View, Caps>>;
}

export type SessionState =
  | "starting"
  | "working"
  | "blocked"
  /** Its turn ended waiting on the person: a tool auto mode refused, or a
   *  reply that asks them something. */
  | "asking"
  | "done"
  | "idle"
  | "interrupted"
  | "stopped"
  | "closed";

export type Origin = "desk" | "external";

/** Sub-agents or background shells a turn started that still run after
 *  its main turn ended: until they finish, it isn't done. */
export interface Background {
  count: number;
  since: string;
}

/** Its folder's dependencies, as Desk installs them when a plan's ticket
 *  starts: the command it runs (and the session may run again), and why it
 *  failed or installed none, in Desk's words. */
export type Deps =
  | { state: "installing"; command: string }
  | { state: "installed"; command: string }
  | { state: "failed"; command: string; why: string }
  | { state: "left"; why: string };

/** A session restarted with work of its own running, which the restart
 *  stopped: Desk told it, and it re-checks that work. */
export interface Restarted {
  at: string;
  /** How many background tasks and subagents were stopped. */
  stopped: number;
}

export interface PendingApproval {
  id: string;
  tool: string;
  detail: string;
  since: string;
  /** False when the terminal is the one asking. */
  answerable: boolean;
  /** What Codex offers to answer it with; absent: allow or deny. */
  choices?: Choice[];
  /** What Codex said of it: where it runs, and why. */
  why?: string;
  /** The answers a question it asks in its terminal offers (Claude Code's
   *  AskUserQuestion, Codex's request for input); absent from older hubs. */
  options?: string[];
}

/** One question of a dialog that a session shows in its terminal. */
export interface DialogQuestion {
  question: string;
  options: { label: string; description?: string }[];
  /** Whether it takes more than one of them. */
  many: boolean;
  /** Whether it takes other words than its options. */
  other: boolean;
}

/** What answers one: its options, by their place, and your own words. */
export interface DialogAnswer {
  options: number[];
  text: string;
}

/** A tool auto mode refused in the turn a session stopped on. */
export interface Denied {
  /** Its label: "Bash(security find-generic-password …)". */
  tool: string;
  detail: string;
  /** Why auto mode refused it: "[Credential Exploration]". */
  reason: string;
  /** Whether Desk can allow it for the session: a classifier's verdict,
   *  not a safety check only the person can pass in the terminal. */
  allowable: boolean;
}

/** Why a session's turn is waiting on the person. */
export interface Asked {
  /** What it needs: "Stopped: Bash was not allowed", or its question. */
  ask: string;
  /** Why Desk read it so: "asked you to choose between 2 options". */
  why: string;
  options: string[] | null;
  denied: Denied | null;
}

export interface Session {
  id: string;
  /** The machine it runs on, stamped by Desk as its engine is read (see
   *  hub/machines.ts); none for this computer's. */
  machine?: string;
  engine: Engine;
  /** Where it runs and what Desk can do with it; absent from older hubs. */
  view?: View;
  caps?: Caps;
  name: string;
  goal: string;
  cwd: string;
  branch: string | null;
  origin: Origin;
  state: SessionState;
  live: boolean;
  cliSessionId: string | null;
  lastPrompt: string | null;
  lastReply: string | null;
  currentTool: string | null;
  pending: PendingApproval | null;
  approvals: "desk" | "terminal";
  /** Codex's own reviewer answers its approvals; absent from older hubs. */
  approveForMe?: boolean;
  /** Codex asks its plan's faster tier ("Fast mode"); absent from older hubs. */
  fast?: boolean;
  /** The model it runs, as its engine names it; null is the engine's own
   *  default. Absent from older hubs. */
  model?: string | null;
  /** The person's account it runs on; null: the CLI's own sign-in. */
  account?: AccountRef | null;
  /** The account it moves to once its turn ends, while a switch waits. */
  switchingTo?: AccountRef | null;
  /** The terminal ground, light or dark, its CLI took its colours from at
   *  its start, for a CLI that reads them only then (Codex): a change of
   *  ground shows once it restarts. Absent for one that follows the
   *  terminal as it runs (Claude Code), one started before Desk said its
   *  colours or taken back after the hub restarted, and from older hubs. */
  fixedGround?: "light" | "dark" | null;
  /** The Desk terminal it runs in, when it was started there by hand and
   *  Desk's hooks registered it (a tracked terminal). */
  terminalId?: string | null;
  /** The name the person gave it (kept by the hub), shown in place of
   *  `name`; absent from hubs that don't keep names. */
  displayName?: string | null;
  /** The sidebar group it's in, as the hub has the layout. */
  group?: { id: string; name: string } | null;
  /** Background work still running after its turn ended; absent from older hubs. */
  background?: Background | null;
  /** What a working session has been held up on for 2+ min ("waiting for a
   *  build slot"); absent while it isn't, and from older hubs. */
  waits?: { words: string; since: string } | null;
  /** Restarted over work it had running, until the turn that re-checks it
   *  ends; absent from older hubs. */
  restarted?: Restarted | null;
  /** Present only while it runs in a non-asking mode an unbound boss set. */
  mode?: "auto" | "bypassPermissions";
  /** How its last turn failed, in the hub's words ("It stopped on its
   *  plan's usage limit"), until its next turn starts; absent while it
   *  hasn't, and from older hubs. */
  failed?: string | null;
  /** While it is asking: what, and why Desk read it so; absent from older hubs. */
  asked?: Asked | null;
  /** Why what it waits on is the person's though a boss runs it ("Desk
   *  left this to you."); absent while the boss has it, and from older hubs. */
  waitsOnYou?: string;
  /** The boss that has it now, by name: it runs it, has the wheel, and
   *  nothing it waits on is the person's. While set, nothing of it calls
   *  for the person's attention: shown calm, "Desk has it"; absent from
   *  older hubs. */
  bossHas?: string;
  /** Its folder's dependencies, when Desk installs them as it starts;
   *  absent otherwise, and from older hubs. */
  deps?: Deps | null;
  /** While it starts: that its CLI doesn't trust its folder yet, so you
   *  approve it in its terminal, in words; absent otherwise, and from
   *  older hubs. */
  untrusted?: string;
  /** Its login has run out for the model it uses, or may be using: Desk, a
   *  boss and agents send it nothing, and a turn there may be charged.
   *  Absent while nothing is held, and from older hubs. */
  modelHeld?: ModelHeld;
  createdAt: string;
  updatedAt: string;
}

/** What a session's login is held for. */
export interface ModelHeld {
  /** The model's family, in lower case: "fable". */
  model: string;
  /** When the hold ends; null when no end was given. */
  until: string | null;
  /** Why the person's yes isn't enough and the session is restarted first:
   *  the computer has another sign-in now than it was started on, or Desk
   *  can't read which. Any other value reads as if it were absent. */
  restartFor?: "other_sign_in" | "sign_in_unread" | (string & {});
}

/** A session removed from Desk: Desk no longer tracks it, and never takes
 *  it back from another terminal until it's tracked again. */
export interface HiddenSession {
  engine: Engine;
  cliSessionId: string;
  /** What Desk called it, and where it ran, when it was removed. */
  name: string;
  cwd: string;
  hiddenAt: string;
}

/** What a removal did: sessions removed, transcript files deleted. */
export interface Removed {
  removed: number;
  transcripts: number;
}

/** What ending a session would leave, as its hub reads it. */
export interface Closing {
  folder: string;
  /** Its turn under way, or what it waits on you for. */
  work: string | null;
  /** Its folder's uncommitted or unpushed work. */
  changes: string | null;
  /** Its pull requests still open, by number. */
  pulls: number[];
  /** Its tickets still open, by key. */
  tickets: string[];
}

export interface NewSession {
  engine: Engine;
  view?: View;
  name: string;
  cwd: string;
  goal?: string;
  worktree?: string;
  /** The separate copy is a new branch: `worktree` is where its name
   *  starts, and the hub takes the first free one (`-2`, `-3`, …). */
  freshWorktree?: boolean;
  prompt?: string;
  approvals?: "desk" | "terminal";
  /** Codex's own reviewer answers its approvals ("Approve for me"). */
  approveForMe?: boolean;
  /** Codex asks its plan's faster tier ("Fast mode"). */
  fast?: boolean;
  /** The model it runs, as its engine names it; absent, the engine's own
   *  default. Only a hub with the `session-model` feature applies it. */
  model?: string;
  /** The person's account it runs on: absent, the engine's default;
   *  null, the CLI's own sign-in on the hub's computer. */
  account?: string | null;
  /** Added to the session's environment, as for a terminal: Desk's Claude
   *  Code plugin folder, joined by the hub to the person's own. */
  env?: Record<string, string>;
  /** The session it starts as, with `handed`: work handed on from the
   *  person's own computer, whose hub kept its brief for this id. */
  id?: string;
  handed?: boolean;
}

/** A login shell the hub hosts for one of Desk's grid panes. */
export interface TerminalInfo {
  id: string;
  name: string;
  /** Where its shell is (followed as it moves): where it reopens. */
  cwd: string;
  /** The names (never the values) of what Desk added to its environment. */
  envKeys: string[];
  shell: string;
  /** `exited`: its shell ended; `lost`: a reboot ended it. */
  state: "running" | "exited" | "lost";
  /** Its shell is running now. */
  live: boolean;
  exitCode: number | null;
  /** The shell's process id, for seeing what runs in it (Codex); asked of
   *  the hub, and absent until it sends it. */
  pid?: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface NewTerminal {
  /** Desk's own id for it, so a pane knows it before the shell starts. */
  id?: string;
  name?: string;
  /** An existing folder on the hub's machine. */
  cwd: string;
  /** Added to the shell's environment: Desk's Claude Code plugin folder
   *  (the hub adds it to the person's own). The hub adds the terminal's id,
   *  a token for its hooks and where they post. */
  env?: Record<string, string>;
}

export interface RestoreOffer {
  sessions: Session[];
}

export interface RoomMemberRef {
  hub: string;
  agent: string;
}

export interface Room {
  id: string;
  slug: string;
  name: string;
  /** The channel its agents' conversations are on, frozen when it was
   *  made; an older hub doesn't say (`desk:<slug>`). */
  channel?: string;
  members: RoomMemberRef[];
  defaultMember: string | null;
  /** The sidebar group it belongs to; absent when none, and from older
   *  hubs. One with a boss of its own takes only that group's agents. */
  group?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RoomMessage {
  id: string;
  roomId: string;
  threadId: string | null;
  /** `you`, `desk`, or a member's `hub/agent`. */
  author: string;
  content: string;
  hop: number;
  createdAt: string;
  /** Its files, each naming the hub and agent whose store holds it. */
  attachments?: Attachment[];
  /** The agent's session message it is: `<hub>/<agent>/<message id>`. */
  source?: string;
  /** Why it was delivered outside a turn. */
  delivery?: DeliveryKind;
  /** The routed approval an `approval` delivery asks you to decide, on
   *  the hub of its author. */
  requestId?: string;
  /** The batch of routed approvals its card asks, on the hub of its author. */
  batch?: DeskBatch;
  /** On a main-timeline message, how many replies its thread has, and
   *  when the last came; absent from a hub that doesn't count them. */
  replyCount?: number;
  lastReplyAt?: string | null;
  /** Who wrote its thread's replies, latest first (at most three). */
  replyAuthors?: string[];
  /** The message it answers: the ask an agent's answer is to, the form
   *  your answer fills in, the post a hand-off answers. */
  inReplyTo?: string | null;
  /** The thread message this main-timeline copy was posted from. */
  copyOf?: string | null;
  /** The tools the agent's turn ran on the way, in order. */
  steps?: Step[];
  /** Whether it is for you: what Desk wrote, an answer to you, a delivery
   *  to you. Absent from a hub that doesn't say. */
  forYou?: boolean;
  /** A form you have answered. */
  answered?: boolean;
  /** A thread message with a copy in the room's timeline. */
  postedToRoom?: boolean;
}

/** A room message search found, and the text around its matches, each
 *  match between U+E000 and U+E001. */
export interface SearchHit {
  roomId: string;
  message: RoomMessage;
  snippet: string;
}

/** One tool an agent's turn ran: what it was, whether it worked, how long. */
export interface Step {
  tool: string;
  ok: boolean;
  ms: number;
  /** For a call of the advisor: what it was asked and said (its secrets
   *  hidden by the hub, each part clipped). */
  advice?: Advice;
}

/** What an agent asked its advisor and what the advisor answered. */
export interface Advice {
  /** The question the agent sent; absent for a review with none. */
  question?: string;
  /** The answer (markdown), or why there was none. */
  answer: string;
  model?: string;
  /** The answer says why there was no advice. */
  unavailable?: boolean;
  /** The answer was longer than a step keeps. */
  clipped?: boolean;
}

/** A room message to keep. */
export interface NewRoomMessage {
  author: string;
  content: string;
  threadId?: string | null;
  hop?: number;
  attachments?: Attachment[];
  source?: string;
  delivery?: DeliveryKind;
  requestId?: string;
  batch?: DeskBatch;
  inReplyTo?: string;
  steps?: Step[];
  /** A thread reply of yours, also posted to the room's timeline. */
  alsoInRoom?: boolean;
}

export type DeskEvent =
  | {
      type: "snapshot";
      sessions: Session[];
      restore: Session[];
      rooms: Room[];
      terminals?: TerminalInfo[];
      /** The sidebar's groups, from hubs that keep them. */
      layout?: Layout;
    }
  /** The sidebar's groups changed on the hub. */
  | { type: "layout"; layout: Layout }
  /** One of the person's settings changed (`memory.paused`, `memory.group.<id>`, `memory.session.<id>`). */
  | { type: "setting"; key: string }
  | { type: "terminal"; terminal: TerminalInfo }
  | { type: "terminalRemoved"; id: string }
  | { type: "session"; session: Session }
  | { type: "removed"; id: string }
  | { type: "room"; room: Room }
  | { type: "roomRemoved"; id: string }
  | { type: "roomMessage"; message: RoomMessage }
  | { type: "activity"; event: ActivityEvent }
  /** A key of Desk's restorable state changed on the hub (null: removed). */
  | { type: "state"; key: string; value: unknown }
  /** A place's read point moved, in this window or another. */
  | { type: "read"; place: string; point: ReadPoint }
  /** A session's spend changed: what its engine recorded was read. */
  | { type: "spend"; session: string }
  /** The person's engine accounts changed: all of them as they now are. */
  | { type: "accounts"; accounts: EngineAccount[]; problems?: SignInProblem[]; needs?: AccountNeed[]; autoSwitch?: boolean; ownPlanKey?: string | null }
  /** Signing in to a new account moved on. */
  | { type: "accountSignIn"; signIn: AccountSignIn }
  /** The budgets changed: all of them as they now are. */
  | { type: "budgets"; budgets: Budget[] }
  /** Where one of Desk's breakers stands changed. */
  | { type: "breaker"; breaker: BreakerView }
  /** A message on a session's line was sent or moved on; `removed` once
   *  you took it back. */
  | { type: "line"; message: LineMessage; removed?: boolean }
  /** A boss took a session on or let it go (`releasedAt` set), or its
   *  wheel changed hands. */
  | { type: "charge"; charge: ChargeView }
  /** A board's ticket was made or changed. */
  | { type: "ticket"; ticket: Ticket }
  | { type: "ticketRemoved"; id: string }
  /** A board was made or changed. */
  | { type: "board"; board: Board }
  | { type: "boardRemoved"; id: string }
  /** A boss's plan was made or changed: proposed, approved, edited,
   *  paused, ended or done. */
  | { type: "plan"; plan: BossPlan }
  /** A finished or ended plan was taken off the board; its tickets stay. */
  | { type: "planRemoved"; id: string };

// ── Engine accounts: several subscription logins per engine ──────────────

/** A session's account, as it names it. */
export interface AccountRef {
  id: string;
  name: string;
}

/** One of the person's accounts. Its sign-in stays on the hub's computer:
 *  Desk is never sent it. */
export interface EngineAccount {
  id: string;
  engine: Engine;
  name: string;
  isDefault: boolean;
  /** Its sign-in is still where the hub keeps it. */
  signedIn: boolean;
  /** The sessions running on it now. */
  sessions: string[];
  /** The key its plan readings have (a plan card's `claude:<key>`). */
  planKey?: string | null;
  /** Which Anthropic account it is, when known: the person said so, or its
   *  usage matched this computer's own Claude Code sign-in. */
  identity?: AccountIdentity | null;
  /** What its hub knows of its plan: passed to the person's other
   *  computers' hubs, which have the same account. */
  standing?: AccountStanding | null;
  /** The provider turned the account away: why, and when the hub tries it
   *  again. */
  refused?: { reason: string; recheckAt: string } | null;
  createdAt: string;
}

export interface AccountIdentity {
  /** Its identity's key: a hash, never its organization or email. */
  key: string;
  email: string | null;
  /** Its organisation's name, when the provider says. */
  orgName?: string | null;
  /** Its plan ("max", "pro", "team"), when the provider says. */
  plan?: string | null;
  linkedBy: "manual" | "usage";
  /** This computer's own Claude Code is signed in to it. */
  thisComputer: boolean;
}

/** What a hub knows of one account's plan, as it keeps it. */
export interface AccountStanding {
  windows: { usedPercent: number; resetsAt: string | null; minutes: number }[];
  readAt: string | null;
  hitAt: string | null;
  hitUntil: string | null;
  hitWindow: number | null;
  /** When it was last signed in; absent from older hubs. */
  signedInAt?: string | null;
  /** The models it is held for, ended ones among them (see
   *  engines/holds.ts); absent when there are none, and from older hubs. */
  modelHolds?: ModelHold[];
  /** Holds from before this no longer count. */
  modelHoldsFrom?: string | null;
}

/** One model an account is held for. */
export interface ModelHold {
  /** The model's family, in lower case: "fable". */
  model: string;
  /** The plan window it stopped on; null where the model needs credits. */
  window: string | null;
  until: string;
  /** Whether `until` is an end the provider gave, not one Desk picked. */
  said: boolean;
  /** When it was heard. */
  at: string;
  /** Since when there is room for the model again. */
  overAt?: string | null;
}

/** One account's standing as another of the person's computers knew it. */
export interface StandingElsewhere {
  engine: Engine;
  name: string;
  identity?: string | null;
  standing: AccountStanding;
}

/** One side of a switch: an account, or (`id` null) the CLI's own sign-in. */
export interface AccountSide {
  id: string | null;
  name: string;
}

/** A need about the person's accounts. */
export type AccountNeed =
  | { kind: "limit"; id: string; engine: Engine; from: AccountSide; to: AccountSide; sessions: string[]; resetsAt: string | null }
  | { kind: "allFull"; id: string; engine: Engine; resets: [AccountSide, string | null][] }
  | { kind: "reset"; id: string; engine: Engine; account: AccountSide; from: AccountSide; sessions: string[] }
  /** An account's sign-in can't be used: nothing switches to it. */
  | { kind: "signIn"; id: string; engine: Engine; account: AccountSide; problem: SignInProblem["problem"] }
  /** The provider turned an account's login away; `using` takes over. */
  | { kind: "refused"; id: string; engine: Engine; account: AccountSide; who: string | null; reason: string; using: AccountSide | null }
  /** A session in a terminal of its own sits on a full plan: Desk can't
   *  move it. */
  | { kind: "inTerminal"; id: string; engine: Engine; session: string; name: string; account: AccountSide; resetsAt: string | null }
  /** Which of the person's accounts this computer's Claude Code is signed
   *  in to isn't known, and a switch depends on it. */
  | { kind: "whichSignIn"; id: string; engine: Engine; email: string | null };

/** What moving every session off an account did. */
export interface SwitchedAll {
  now: string[];
  afterTurn: string[];
  nextStart: string[];
  inTerminals: string[];
}

/** What is wrong with an account's sign-in on the hub's computer: gone,
 *  unreadable just now, or left behind when the account was removed. */
export interface SignInProblem {
  account: string;
  name: string;
  problem: "gone" | "unreadable" | "notRemoved";
}

/** Where signing in through the engine's own command is. */
export type AccountSignInState =
  | { state: "starting" }
  | { state: "open"; url: string | null }
  | { state: "code"; url: string | null }
  | { state: "checking" }
  | { state: "done"; account: string }
  | { state: "failed"; why: string };

export type AccountSignIn = {
  id: string;
  engine: Engine;
  name: string;
  /** For a sign-in made from another computer: the page that comes back to
   *  the hub's computer by itself (`http://localhost:{port}/callback`
   *  there) can be asked for. Only the native side asks for it. */
  directReady?: boolean;
} & AccountSignInState;

/** An engine's own sign-in, run by its hub: Codex's device page and the
 *  code to type there; Devin's page, which finishes by itself (`page`), or
 *  gives a token to paste back (`paste`, on a computer with no browser). */
export type EngineSignIn = { id: string; engine: Engine } & (
  | { state: "starting" }
  | { state: "device"; url: string; code: string }
  | { state: "page"; url: string }
  /** Devin opened its page in this computer's browser itself (no address):
   *  `say` is what to tell the person, `instead` the label of the way out,
   *  a new sign-in with a code to paste (`manual`). */
  | { state: "browser"; say: string; instead: string }
  | { state: "paste"; url: string }
  | { state: "done" }
  /** `instead`, when there is one, is the label of the way on beside it
   *  (Devin's: a new sign-in with a code to paste, `manual`). */
  | { state: "failed"; why: string; instead?: string }
);

export interface AccountsInfo {
  accounts: EngineAccount[];
  /** Where the sign-ins are kept ("the keychain"); null: this Desk keeps none. */
  store: string | null;
  signIns: AccountSignIn[];
  needs?: AccountNeed[];
  autoSwitch?: boolean;
  /** The key this computer's CLI sign-in's plan card has. */
  ownPlanKey?: string | null;
  problems?: SignInProblem[];
}

/** What adding an account did. */
export type AccountAdded = { kind: "account"; account: EngineAccount } | { kind: "signIn"; signIn: AccountSignIn };

// ── Spend: what sessions cost, from the hub's ledger ─────────────────────

/** A call's tokens; `reasoning` is already inside `output`. */
export interface Tokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
}

export type Billing = "plan" | "key" | "vendor" | "unknown";

export interface SpendTotals {
  tokens: Tokens;
  /** At API list prices from the hub's table: what a key pays, and what a
   *  plan's calls are worth ("API-equivalent"). */
  usd: number;
  calls: number;
  unpricedCalls: number;
  /** Models with no price in the hub's table. */
  unpricedModels: string[];
  billing: Billing[];
}

export interface SpendRow {
  key: string;
  label: string;
  session: string | null;
  engine: Engine | null;
  folder: string | null;
  totals: SpendTotals;
}

/** `work`: one row per piece of work, a session and every session it was
 *  handed on to, named as it goes on now. */
export type SpendBy = "session" | "project" | "day" | "engine" | "account" | "work";
export type SpendPeriod = "five_hours" | "day" | "week" | "month";

export interface SpendView {
  from: string;
  to: string;
  by: SpendBy;
  total: SpendTotals;
  rows: SpendRow[];
  /** Rows past the limit, left out. */
  more: number;
}

// ── Budgets and Desk's breaker ───────────────────────────────────────────

/** What a budget applies to: everything together (`desk`), the default for
 *  each session or agent without its own, or one session's or agent's own. */
export type BudgetScope =
  | { kind: "desk" }
  | { kind: "each_session" }
  | { kind: "each_agent" }
  | { kind: "session"; id: string }
  | { kind: "agent"; id: string }
  /** A boss's plan's own budget, set as it is approved. */
  | { kind: "plan"; id: string };

/** A budget's period: a plan's may be its whole run (`total`), which never
 *  resets. */
export type BudgetPeriod = SpendPeriod | "total";

export type BudgetUnit = "usd" | "tokens";
/** Over a budget: `pause` the turn after (agents' new turns; a total's new
 *  starts) until you say Continue, or only `warn`. */
export type OnExceed = "pause" | "warn";

export interface Budget {
  id: string;
  scope: BudgetScope;
  /** The sidebar group it is the budget of; null is ungrouped. */
  group: string | null;
  period: BudgetPeriod;
  unit: BudgetUnit;
  amount: number;
  /** The share it warns at, between 0 and 1. */
  warnAt: number;
  onExceed: OnExceed;
  updatedAt: string;
}

export type BudgetStatus = "under" | "warn" | "over";

/** Where what a budget counts stands now. */
export interface Standing {
  budget: string;
  /** A `total`'s `to` is far off (2200): it never resets. */
  period: BudgetPeriod;
  unit: BudgetUnit;
  used: number;
  of: number;
  status: BudgetStatus;
  onExceed: OnExceed;
  from: string;
  to: string;
  /** Counted over many sessions together (a plan's), not one's own alone. */
  shared?: boolean;
}

export interface BudgetView extends Budget {
  standing: Standing | null;
}

export type BreakerReason = { kind: "loop" } | { kind: "errors" } | { kind: "budget"; budget: string };

export type BreakerLevel =
  | { level: "clear" }
  | { level: "steered"; reason: BreakerReason; at: string }
  | { level: "held"; reason: BreakerReason; since: string; until: string; kept: boolean };

/** One of Desk's breakers: what it holds, and what the Unread page asks of it. */
export interface BreakerView {
  /** `session:<id>`, `agent:<id>`, `pool:desk`, `pool:group:<id>`. */
  subject: string;
  name: string;
  level: BreakerLevel;
  ask: string | null;
  why: string | null;
}

export interface BreakerRules {
  /** Watch sessions for loops and repeated failures. */
  loops: boolean;
}

export interface BudgetsView {
  budgets: BudgetView[];
  breakers: BreakerView[];
  rules: BreakerRules;
  /** The percent of the weekly subscription plan at which Desk stops starting
   *  new background work; null is the default, 90. Absent from an older hub. */
  planPauseAt?: number | null;
  /** Whether a boss keeps coordinating what runs past that limit, starting
   *  nothing new; null is the default, on. Absent from a hub without it. */
  coordinatePast?: boolean | null;
}

/** What `PUT /api/desk/breaker/plan` sets: the plan limit, whether bosses
 *  keep coordinating past it, or both. */
export interface PlanSetting {
  percent?: number;
  coordinatePast?: boolean;
}

export interface NewBudget {
  scope: BudgetScope;
  group: string | null;
  period: SpendPeriod;
  unit: BudgetUnit;
  amount: number;
  warnAt?: number;
  onExceed?: OnExceed;
}

/** One kept call, as the Ledger lists it. */
export interface LedgerRow {
  session: string;
  key: string;
  at: string;
  engine: Engine;
  model: string | null;
  tokens: Tokens;
  usd: number | null;
  priced: "priced" | "reported" | "none";
  billing: Billing;
  account: string | null;
  /** The board's ticket the session worked on when it made the call. */
  ticket?: string | null;
}

export interface LedgerPage {
  rows: LedgerRow[];
  /** The next page's start, when there is one. */
  next: string | null;
}

// ── Unread: read points and what's after them ────────────────────────────

/** Read through `at`: the message, event or version seen last, when there is one. */
export interface ReadPoint {
  at: string;
  message: string | null;
}

/** How a write moves a point: never back, or exactly there (Mark unread). */
export type ReadMark = "advance" | "set";

export interface ReadPut {
  /** A place's string form (`room:<id>`, `thread:<room>/<thread>`, …). */
  place: string;
  point: ReadPoint;
  mark: ReadMark;
}

/** A read point the hub keeps. */
export interface ReadRow extends ReadPoint {
  place: string;
}

export type Urgency = "needs" | "forYou" | "new";

/** What's unread in a room's main timeline or a thread. */
export interface Unread {
  count: number;
  forYou: number;
  /** The earliest unread message, to jump to when it isn't loaded. */
  first: string | null;
  lastAt: string | null;
}

export interface ThreadUnread {
  parent: RoomMessage;
  unread: Unread;
}

export interface RoomSummary {
  roomId: string;
  main: Unread;
  threads: ThreadUnread[];
}

export interface SessionUnread {
  id: string;
  since: string;
  urgency: Urgency;
}

export interface Count {
  count: number;
  lastAt: string | null;
}

/** `GET /api/desk/unread`: what's unread of this computer's places. */
export interface UnreadSummary {
  /** When Desk began keeping read points: older content counts as read. */
  floor: string;
  rooms: RoomSummary[];
  sessions: SessionUnread[];
  activity: Count;
  /** The brief's time, while it's unread. */
  brief: string | null;
  /** The update's point, for Desk to compare with its updater. */
  update: ReadPoint | null;
}

export type Decision = "allow" | "deny" | "terminal" | "allow_for_session" | "cancel";

// ── The crew overview: activity, the overview, the manager ────────────────

/** Who or what an activity event is by or about. */
export interface ActivityParty {
  /** `desk`: Desk itself, its breaker. */
  kind: "agent" | "session" | "manager" | "you" | "desk";
  id: string;
  name: string;
  engine?: Engine | null;
  origin?: Origin | null;
  /** Which of a boss's turns acted; none for Desk's own rules acting in
   *  its name, and for anyone else. */
  turn?: BossTurn | null;
}

/** What one call to a boss's model spent. */
export interface BossSpend {
  model: string;
  tokens_in: number;
  tokens_out: number;
}

/** Which of a boss's turns said or did something: its main conversation
 *  with you, a work channel or a thread beside it, a classic turn, a call
 *  of its own outside any conversation, or a turn on the hub it runs on. */
export type BossTurn =
  | { kind: "main" }
  | { kind: "channel"; title: string }
  | { kind: "thread" }
  | { kind: "classic" }
  | { kind: "call"; spent?: BossSpend | null }
  | { kind: "elsewhere" };

export type ActivityKind =
  | "started"
  | "working"
  | "needs_you"
  | "question"
  | "answered"
  | "finished"
  | "failed"
  | "limit"
  | "quiet"
  | "stopped"
  | "interrupted"
  | "resumed"
  | "restarted"
  | "nudged"
  | "approved"
  | "denied"
  | "suggested"
  | "dismissed"
  | "summary"
  | "assigned"
  /** An agent on another hub answered in one of your rooms. */
  | "replied"
  /** A delivery reached one of your rooms. */
  | "delivered"
  /** Desk's breaker told a session in its turn to stop or wrap up. */
  | "steered"
  /** Desk's breaker paused a session or agent, or held new sessions. */
  | "paused"
  /** You let what the breaker paused go on. */
  | "continued"
  /** A budget was set, changed or removed. */
  | "budgeted"
  /** A question on a session's line. */
  | "asked"
  /** A message on a session's line. */
  | "told"
  /** A boss took a session on, or the person handed it one. */
  | "taken_on"
  /** A boss let a session go, or the person took it back. */
  | "released"
  /** The person took the wheel of a session a boss runs. */
  | "driving"
  /** The wheel went back to the boss. */
  | "handed_back"
  /** A board's ticket was made, moved, given to someone, changed,
   *  commented on or deleted. */
  | "ticket_created"
  | "ticket_moved"
  | "ticket_assigned"
  | "ticket_edited"
  | "ticket_commented"
  | "ticket_deleted"
  /** Something the boss told you of was settled since: by you, or in its
   *  session. `detail` names it. */
  | "settled"
  /** The boss's own work on one of the person's machines: a folder made
   *  there, or a check run there. */
  | "on_machine";

/** Something that happened on the crew, as the hub recorded it. */
export interface ActivityEvent {
  id: string;
  at: string;
  kind: ActivityKind;
  /** Who did it. */
  actor: ActivityParty;
  /** What it is about; absent for a summary. */
  subject?: ActivityParty | null;
  text: string;
  /** Why, for the overseer's own actions. */
  reason?: string | null;
  suggestionId?: string | null;
  approvalId?: string | null;
  /** Where in Desk it happened: a room, its thread. */
  place?: Place | null;
  /** The room message it's about. */
  message?: string | null;
  /** The board's ticket it's about: the ticket's history. */
  ticket?: string | null;
  /** What the hub kept beside the text: a comment's own words; for
   *  `settled`, the item and by whom. */
  detail?: { comment?: string; itemId?: string; by?: "you" | "session"; messageId?: string } | null;
  /** The sidebar group it was in when it happened, as the hub stamped it
   *  (null: ungrouped); absent from hubs that don't stamp. */
  group?: string | null;
}

export type ActivityFilter = "all" | "needs_you" | "manager";

export interface ActivityPage {
  /** Newest first. */
  events: ActivityEvent[];
  more: boolean;
}

export type OverviewState = "needs_you" | "working" | "quiet" | "idle" | "done" | "failed" | "stopped";

/** An agent or a session, as the overview shows it. */
export interface OverviewItem {
  kind: "session" | "agent";
  id: string;
  name: string;
  engine?: Engine | null;
  origin?: Origin | null;
  state: OverviewState;
  task?: string | null;
  detail?: string | null;
  since?: string | null;
  lastActivity?: string | null;
  approval?: { id: string; summary: string } | null;
  question?: { text: string; options?: string[] | null } | null;
  /** Background work still running after its turn ended (the item is then
   *  working); absent from older hubs. */
  background?: Background | null;
}

export interface Brief {
  text: string;
  at: string;
  by: { id: string; name: string };
}

export interface Counts {
  working: number;
  needsYou: number;
  doneToday: number;
}

export interface Overview {
  brief: Brief | null;
  counts: Counts;
  items: OverviewItem[];
}

/** `full` is Act fully: Act, and shipping in the repos the person names
 *  (an older hub knows only the first three). */
export type OversightLevel = "watch" | "suggest" | "act" | "full";

/** How a boss runs: its classic loops, or one continuous conversation
 *  whose DM is that conversation. */
export type BossRuntime = "classic" | "conversation";

/** What paused a boss's conversation: your Stop, Desk's global stop, its
 *  config, a spent plan, your plan limit, its budget, running far more than
 *  usual, or failing turns. */
export type BossPauseWhy = "stop" | "global_stop" | "config" | "channels" | "plan" | "limit" | "budget" | "runaway" | "failing";

/** What a boss's Resume did: the pauses it lifted, and why each that stays
 *  paused does, in its hub's words. */
export interface BossResumed {
  lifted: BossPauseWhy[];
  stays: string[];
}

/** One of your conversations with a boss, as its banner shows it. */
export interface BossStanding {
  /** `main`, or the bossed group's key: never shown. */
  scope: string;
  doing: "running" | "waiting" | "paused";
  paused: { why: BossPauseWhy | (string & {}); at: string; until: string | null } | null;
  /** Turns failed in a row. */
  failures: number;
  pending: number;
  openWork: number;
  openWatches: number;
  /** The banner's words, in plain words and Desk's timezone. */
  said: string;
  /** Whether Resume lifts its pause, or reads it again now; absent from an
   *  older hub. */
  resumable?: boolean;
}

/** A boss's conversations with you, and how it runs. */
export interface BossState {
  runtime: BossRuntime;
  conversations: BossStanding[];
}

/** Who holds an item of a boss's work list: one of your sessions, you,
 *  the boss itself, or someone outside Desk. */
export type BossHolder = { kind: "session"; session: string } | { kind: "person" } | { kind: "boss" } | { kind: "outside"; who: string };

/** One item of a boss's work list, its children under it: what it owes,
 *  who holds it and what it waits on. */
export interface BossWorkItem {
  kind: "goal" | "task" | "ask" | "promise";
  title: string;
  detail: string;
  state: "open" | "doing" | "waiting" | "done" | "dropped";
  holder: BossHolder;
  ticket: string | null;
  pr: string | null;
  waitsOn: string | null;
  dueAt: string | null;
  /** What shows it done, or why it was dropped. */
  evidence: string | null;
  children: BossWorkItem[];
}

/** A wait a boss started itself: a pull request, a CI run, a branch or a
 *  time, with its own note. */
export interface BossWatch {
  kind: "pr" | "run" | "branch" | "time";
  repo: string | null;
  number: number | null;
  branch: string | null;
  untilMerged: boolean;
  note: string;
  dueAt: string | null;
  expiresAt: string;
  /** Reads of it on GitHub in a row that failed. */
  failures: number;
}

/** One of your conversations with a boss, as the floor reads it. */
export interface BossWorkOf {
  /** `main`, or the bossed group's key: never shown. */
  scope: string;
  /** Its first items, in the list's order, up to as many as the hub shows,
   *  and each a session holds past those. */
  work: BossWorkItem[];
  /** How many items of the list were not sent. */
  moreWork: number;
  watches: BossWatch[];
}

/** A conversation boss's update settings for you, as its hub answers them
 *  (`/api/desk/boss/{agent}/updates`). */
export interface BossUpdates {
  /** Its `[oversight.updates]` keys, as they stand for you. */
  settings: Record<string, unknown>;
  /** The preset they are; null for Custom. */
  preset: string | null;
  /** What the hub understands beyond the classic settings. */
  options: string[];
  nextRoundup: string | null;
  /** What waits for the next roundup, what is kept for your asking, and
   *  what needs you. */
  held: { roundup: number; kept: number; needsYou: number };
  quietNow: boolean;
  /** Where they are kept: its config (your own boss), or your own row
   *  over its owner's defaults. */
  store: "config" | "person";
}

/** What came of asking for a roundup now: one is on its way, or there is
 *  nothing new, in the hub's words. */
export type RoundupAsked = { asked: true } | { nothing: string };

/** A boss's work lists and watches in its conversations with you. */
export interface BossWork {
  runtime: BossRuntime;
  conversations: BossWorkOf[];
}

/** The agent overseeing the crew, if any. */
export interface Manager {
  agentId: string | null;
  level: OversightLevel | null;
  /** Each sidebar group's boss; an older hub says none. */
  bosses?: GroupBoss[];
  /** Groups closed to everyone but the person: named for a boss that
   *  oversees nothing now. */
  sealed?: string[];
  /** What the main boss handled today; none when the hub can't say. */
  handled?: Handled | null;
}

/** Of the needs a boss met (approvals, questions, stalls): settled itself,
 *  by your preferences, given to you, and ones you got to first. */
export interface Handled {
  own: number;
  preference: number;
  escalated: number;
  personFirst: number;
}

/** A line, in the person's words, that still calls an agent by an old name. */
export interface NameMention {
  /** The agent whose text it is, by id. */
  agent: string;
  /** A file ("SOUL.md"), "its instructions", or `job “<name>”`. */
  place: string;
  line: string;
}

/** A sidebar group's boss: an agent of this computer's hub that oversees
 *  only that group. */
export interface GroupBoss {
  agentId: string;
  name: string;
  /** The group's id. */
  group: string;
  level: OversightLevel;
  /** What it handled today; none when the hub can't say. */
  handled?: Handled | null;
}

export interface Suggestion {
  id: string;
  at: string;
  text: string;
  action: Record<string, unknown>;
  state: "open" | "done" | "dismissed";
  subject?: ActivityParty | null;
}

/** What an overseer's DM message mentions that can be acted on in place. */
export interface DeskExtras {
  approvals?: { sessionId: string; approvalId: string; summary: string }[];
  suggestions?: { id: string; text: string; state: Suggestion["state"] }[];
  /** Questions sessions asked on their line that the overseer gave you. */
  questions?: MentionedQuestion[];
  /** The boss's plan a plan card shows, as of the revision it was posted
   *  for. */
  plan?: { id: string; revision: number };
  /** What the boss decided, each with its Undo where it has one. */
  decisions?: DecisionLine[];
  /** What the boss asks of you (needs you, still waiting), with its
   *  answers. */
  item?: MentionedItem;
  /** A boss's update, shown in place of its text. */
  update?: MentionedUpdate;
  /** A catch-up on your return, beside its `update`. */
  away?: MentionedAway;
  /** Act fully's directives card: the boss whose directives it asks, read
   *  live. */
  directives?: { bossScope: string };
  /** The one line an update adds on the directives still open. */
  directivesOpen?: DirectivesOpen;
  /** A morning roundup's items of your Needs you list, in its order. */
  needsList?: string[];
}

/** What an update says of the directives still open. */
export interface DirectivesOpen {
  bossScope: string;
  open: number;
  topics?: string[];
}

/** One of Act fully's directives, as it stands for a boss. */
export interface DirectiveQuestion {
  key: string;
  topic: string;
  question: string;
  answers: { key: string; label: string }[];
  /** The answer's key, when answered. */
  answer: string | null;
  /** Answered for Desk's main boss, not this group's own. */
  inherited: boolean;
  preferenceId: string | null;
  applied: number;
}

/** A boss's directives: the starter questions, your own, and the asking. */
export interface Directives {
  bossScope: string;
  questions: DirectiveQuestion[];
  own: { id: string; text: string; inherited: boolean }[];
  stopAsking: boolean;
  skipped: boolean;
}

/** A decision of the boss's, said as its row says it. */
export interface DecisionLine {
  id: string;
  /** What it did ("told it to wait for green CI"), as one line. */
  text: string;
  /** What it did, short, when the hub says it apart from the message it
   *  sent; `text` otherwise. */
  action?: string | null;
  /** Why, as said to you. */
  why?: string;
  /** The message it sent, in full, when it sent one: shown on asking. */
  message?: string | null;
  /** `left_alone`: it chose to do nothing ("let it wait"); `escalated`:
   *  it gave it to you; `undone`: you undid one; `refused`: it meant to do
   *  something and Desk didn't (`text` says what, `why` why). */
  kind?: "acted" | "left_alone" | "escalated" | "undone" | "refused" | null;
  /** The button that undoes it; none when it can't be undone. */
  undo?: "undo" | "correct" | "stop" | "resume" | null;
  undone?: boolean;
  /** The preference it applied, by id. */
  preference?: string | null;
  /** When it was decided (a newer hub says): its line shows the time. */
  at?: string | null;
}

/** Something the boss asks of you, as its message carries it. */
export interface MentionedItem {
  itemId: string;
  /** What kind of ask it is: `move` offers to move your words in a boss's
   *  main DM to one of its work channels. Unsaid by an older hub. */
  kind?: string;
  /** The work channel's conversation a `move` is to. */
  channel?: string;
  recommendation?: string | null;
  options?: AnswerOption[];
  /** The question in one line, when the hub says it apart. */
  question?: string | null;
  /** What the question is about, one by one. */
  items?: NeedItem[];
  /** What doesn't wait on it. */
  notBlocking?: string | null;
  /** The longer part, behind "more". */
  detail?: string | null;
  /** Something only you can do (rotate a key, sign a form): marked Done
   *  when done, with nothing to answer. */
  forYou?: boolean;
  /** The kind of case your answer would settle from then on. */
  generalizes?: string | null;
  /** Set aside after it was said three times: still answered or dropped
   *  from here. */
  parked?: boolean;
  /** A form: the questions it asks on this one card, answered together. */
  questions?: FormQuestion[];
}

/** One question of a form the boss asks on one card, each answered by its
 *  key: its options, none for your own words, and `multi` where several of
 *  them may be picked; its answer once the form was answered. */
export interface FormQuestion {
  key: string;
  question: string;
  options?: string[];
  multi?: boolean;
  answer?: string | null;
}

/** Your answer to one question of a form, by its key: every option picked
 *  where it takes several. */
export interface FormGiven {
  key: string;
  answer: string | string[];
}

/** An answer to what the boss asks: its words, or (from a newer hub)
 *  its words and whether it is the one recommended. */
export type AnswerOption = string | { label: string; recommended?: boolean };

/** One of what a question is about: its words, or a lead and the rest. */
export type NeedItem = string | { text: string; detail?: string | null };

/** A PR, ticket, commit or deploy a session's work names. */
export interface WorkRef {
  kind: "pr" | "ticket" | "commit" | "deploy" | (string & {});
  id: string;
  url?: string | null;
}

/** A session as an update tells of it. */
export interface UpdateSession {
  sessionId: string;
  name: string;
  /** What it's for. */
  purpose?: string;
  text: string;
  refs?: WorkRef[];
}

/** What still waits on you, as an update lists it. */
export interface WaitingItem {
  itemId: string;
  text: string;
  /** How long it has waited, in words ("40 min"). */
  age?: string;
  holdingUp?: string | null;
  recommendation?: string | null;
  options?: AnswerOption[];
  question?: string | null;
  items?: NeedItem[];
  notBlocking?: string | null;
}

/** One session's part of a brief update, or of what isn't one session's
 *  ("Credentials"). */
export interface BriefGroup {
  sessionId: string | null;
  label: string;
  items: BriefItem[];
  /** How many times the boss left this session alone: a count only. */
  leftAlone?: number;
}

/** One line of a brief update: done by the boss, or for you. */
export interface BriefItem {
  /** A decision's id (done), or an open item's (for you). */
  id: string;
  kind: "done" | "forYou";
  /** One short line. */
  action: string;
  /** Why, in a clause. */
  why: string | null;
  /** The longer reason, or the message the boss sent: behind "more". */
  detail: string | null;
  /** The button that undoes a done one. */
  undo?: "undo" | "correct" | "stop" | "resume" | null;
  /** Settled since, in the session or by you: folded into one line. */
  settledBy?: "session" | "you" | null;
  at?: string | null;
  /** How many decisions a folded run's line stands for; absent on a line of its own. */
  folded?: number | null;
  /** It did something itself (merged, released, deleted, spent, overrode a
   *  session), never a message about it: always shown, however many lines
   *  its group keeps behind "N more" (a newer hub). */
  notable?: boolean;
}

/** What needs you, laid out by the hub: the same items as `waiting`. */
export interface NeedsYou {
  itemId: string;
  /** One line. */
  question: string;
  /** Its points; none when the boss gave none. */
  items: string[];
  /** The boss's "I'd say". */
  recommendation: string | null;
  /** The answers, at most one recommended. */
  options: { label: string; recommended: boolean }[];
  /** What carries on meanwhile. */
  notBlocking: string | null;
  age: string;
  /** The kind of case an answer would settle from then on: the chat
   *  offers "Always" with it. */
  generalizes?: string | null;
  /** Its session, when it is one session's (a newer hub). */
  sessionId?: string | null;
  /** The longer reason: behind "more". */
  detail?: string | null;
  /** Settled since, by you or in its session: folded. */
  settledBy?: "you" | "session" | null;
}

/** A boss's update: each session that moved, what it decided, what it
 *  kept for you, and what still waits. */
export interface MentionedUpdate {
  sessions?: UpdateSession[];
  decisions?: DecisionLine[];
  /** Your orders done and its promises kept, said as they were closed. */
  kept?: string[];
  waiting?: WaitingItem[];
  /** `waiting`, laid out (a newer hub): used in its place when there. */
  needsYou?: NeedsYou[];
  /** The update said briefly (a newer hub): one line an item, by session.
   *  When there, it is shown in place of the sessions and decisions,
   *  under what still waits on you. */
  brief?: BriefGroup[];
  /** A brief update's header line ("Cufflink Migration released tonight's
   *  work"). */
  headline?: string | null;
  /** Items past the few a brief update shows. */
  moreItems?: number;
  /** The day's cheap calls, near the ceiling. */
  footer?: string | null;
  /** The finished sessions it closed, would close, or left open for work
   *  still in them (a newer hub): one line each. */
  closed?: ClosedLine[];
  /** Each piece of work, said as a teammate says it (a newer hub): shown in
   *  place of the sessions and the brief. */
  said?: Said[];
  /** A roundup (a newer hub): what happened since the last, by section. */
  roundup?: Roundup | null;
}

/** Which of the six kinds of news an item is: where the cadence sends it. */
export type EventKind = "needs_you" | "problem" | "finished" | "progress" | "routine" | "stopped";

/** The session an item links to; a closed one opens read-only, with Resume. */
export interface SessionLink {
  sessionId: string;
  name: string;
  closed?: boolean;
}

/** One thing an update says: a headline sentence, one or two more, the ids
 *  in brackets after, what wasn't checked, its session, and what the boss
 *  did about it (folded). */
export interface Said {
  kind?: EventKind;
  headline: string;
  body?: string;
  ids?: string[];
  notChecked?: string | null;
  session?: SessionLink | null;
  did?: BriefItem[];
  at?: string | null;
  /** A line of "Decided without you" that stands for one session's
   *  decisions (a newer hub): how many, each of them in `did`. */
  decisions?: number | null;
}

export type RoundupSectionKey = "upToYou" | "decided" | "finished" | "worthKnowing" | "stillGoing";

export interface RoundupSection {
  key: RoundupSectionKey;
  title: string;
  lines: Said[];
}

/** What happened since the last roundup, by what it means to you; how many
 *  routine things it left out, and those as runs (a newer hub): one line a
 *  session and kind of decision, each of them in `did`. */
export interface Roundup {
  since: string;
  sections: RoundupSection[];
  routine?: number;
  runs?: Said[];
  /** When the next one comes, where the hub knows. */
  next?: string | null;
}

/** One line of an update about finished sessions: "Closed 3 finished
 *  sessions: web, api, docs." */
export interface ClosedLine {
  /** Closed (each with its Undo), suggested (its suggestions come with the
   *  update), or kept open (work not committed or pushed). */
  kind: "closed" | "suggested" | "keptOpen";
  text: string;
  sessions: ClosedSession[];
}

/** A session a closed line names. */
export interface ClosedSession {
  sessionId: string;
  name: string;
  /** Why, in a few words. */
  why?: string | null;
  /** The decision that closed it; its Undo reopens it. */
  decisionId?: string | null;
  undo?: DecisionLine["undo"] | null;
  suggestionId?: string | null;
}

/** Where a preference holds: everywhere the boss looks, one sidebar
 *  group, or one repository (`owner/name`). */
export type PreferenceScope = "all" | `group:${string}` | `repo:${string}`;

/** One of your rules for a boss: in this kind of case, do this. */
export interface Preference {
  id: string;
  /** "main", or the id of the sidebar group whose boss it is for. */
  bossScope: string;
  whenText: string;
  thenText: string;
  scope: PreferenceScope;
  /** From an "Always", said outright, or learned from an Undo. */
  source: "asked" | "said" | "undone";
  fromItem: string | null;
  createdAt: string;
  changedAt: string;
  appliedCount: number;
  lastAppliedAt: string | null;
  overruledCount: number;
  state: "active" | "paused" | "retired";
  /** The Act fully directive it answers ("own" for one in your words),
   *  when one: listed under Directives, not here. */
  directive?: string | null;
  directiveAnswer?: string | null;
}

export interface PreferencePatch {
  whenText?: string;
  thenText?: string;
  scope?: PreferenceScope;
}

/** A catch-up: the absence it covers and what it says beyond its update. */
export interface MentionedAway {
  since: string;
  until: string;
  headline?: string;
  /** The sessions that finished while you were away. Their lines come in
   *  the catch-up's `update.sessions`; this says which they are. */
  finished?: string[];
  /** "I handled 23 of 25 myself, 4 by your preferences." */
  handled?: string | null;
  /** What was set aside, listed by its words with Drop. */
  parked?: { itemId: string; text: string }[];
}

/** A session's question on its line, as the overseer's DM shows it. */
export interface MentionedQuestion {
  messageId: string;
  sessionId: string;
  session: string;
  ask: string;
  why: string;
  options?: string[];
  draft?: string | null;
}

// ── Desk's line: sessions, the overseer and you, to each other ──────────

export type LineKind = "ask" | "tell" | "answer";
export type LineDelivery =
  | "queued"
  | "handed"
  | "delivered"
  | "held"
  | "refused"
  /** Never delivered: its sender stopped running the session before it
   *  went in, and the person runs it now. */
  | "withdrawn"
  /** Shown in the thread only, never typed into the session. */
  | "noted"
  /** Never shown to have gone in: Desk tried twice and it never showed in
   *  the session, or it couldn't show it went in at all. Its sender is
   *  told; it isn't put in again. */
  | "unreceived";
/** "lapsed": its session stopped waiting and went ahead without an answer;
 *  "dismissed": you set it aside unanswered. */
export type LineAsked = "open" | "escalated" | "answered" | "withdrawn" | "lapsed" | "dismissed";
/** Why a queued message hasn't gone in yet. */
export type LineWait =
  | "stopped"
  | "working"
  /** You typed in its terminal within the last minute or two, since its
   *  last turn started: this goes in once you've stopped for that long. */
  | "typing"
  /** Your draft, put in its prompt by Desk, waits there unsent: this goes
   *  in once you send or clear it. */
  | "draft"
  | "paused"
  /** Its turn ended asking you something: until it's answered, only your
   *  messages go in, or its boss's answer, or the messages of the boss
   *  that runs it. */
  | "asking"
  /** A dialog in its terminal (a permission request, or its questions
   *  there) waits on an answer: this goes in after it is answered and its
   *  turn ends. */
  | "dialog"
  /** The person has the wheel of a session a boss runs: the boss's
   *  messages wait until it is handed back. */
  | "person_driving"
  /** It still runs in auto or bypass mode from a boss no longer unbound
   *  over it: Desk starts it again in its own mode first. */
  | "mode_ending"
  /** Its boss's charge changed what a Codex session may do: Desk starts it
   *  again in the new permissions, keeping its conversation, first. */
  | "restarting"
  /** Sent now into its running turn: it reads it with its next tool
   *  call's result (or at the turn's end, if no call comes first). */
  | "next_call"
  /** Its session's call waits on it, the answer to what it asked: that
   *  call takes it as its result. */
  | "awaited"
  /** One sent before it is on its way in and not yet said to be there:
   *  one goes at a time, in the order they were sent. */
  | "behind"
  /** Its login has run out for the model it uses, or may be using: this
   *  goes in when that ends, or once the person says yes to the charge. */
  | "held_model";
/** What you can do with a message waiting to go into a session, as the
 *  hub says per row (absent from older hubs): Send now into its running
 *  turn, Edit (your own words), Withdraw (yours, or a boss's). */
export type LineAction = "send_now" | "edit" | "withdraw";

/** One message on a session's line. */
/** An ask's headline, and its details when it has any. */
export interface LineQuestion {
  headline: string;
  details?: string | null;
}

export interface LineMessage {
  id: string;
  at: string;
  from: ActivityParty;
  to: ActivityParty;
  kind: LineKind;
  text: string;
  inReplyTo: string | null;
  hop: number;
  delivery: LineDelivery;
  asked: LineAsked | null;
  /** Why the overseer gave it to you, what it offered, and its draft. */
  escalation: { why: string; options: string[]; draft: string | null } | null;
  /** An ask's: what the session said it goes ahead with if no answer comes
   *  in time. Absent when it didn't say (and from older hubs). */
  chose?: string | null;
  /** An ask's short work-item label ("W7 · PR 2"), as its session said it. */
  about?: string | null;
  /** An ask's one line on why it asks. */
  why?: string | null;
  /** An ask's details, as its session wrote them (markdown). */
  details?: string | null;
  /** An ask as Desk shows it: its one-line headline, and the rest. A
   *  question asked in one block of text (before asks had parts) is split
   *  by the hub, so nothing of it is lost. Absent from older hubs. */
  question?: LineQuestion | null;
  deliveredAt: string | null;
  updatedAt: string;
  waiting?: LineWait;
  /** What you can do with it now, while it waits (a newer hub). */
  actions?: LineAction[];
}

// ── Charges: which boss runs which session, and who drives it ─────────

/** Who drives a session a boss runs: the boss; the person, until they go
 *  quiet for ten minutes with it idle; or the person until they hand it
 *  back. */
export type Wheel = "boss" | "person" | "person_pinned";

/** How the boss came to run it: it started it, the person handed it over,
 *  or it takes on every session. */
export type ChargeHow = "started" | "handed" | "taken";

/** One session a boss runs, as the hub shows it. */
export interface ChargeView {
  session: string;
  /** The boss's sidebar group; null is the main boss. */
  group: string | null;
  /** The boss's agent id. */
  boss: string;
  bossName: string;
  how: ChargeHow;
  wheel: Wheel;
  wheelSince: string | null;
  since: string;
  /** Set once it was let go: it no longer runs it. */
  releasedAt: string | null;
  /** Who let it go, once it was: the person took it back, its boss let it
   *  go (as done, or not), or its grant lapsed; none while it runs, and
   *  from an older hub. */
  releasedBy?: "person" | "boss" | "done" | "grant" | null;
  /** How long, in minutes, the person's last input keeps the wheel theirs
   *  (unpinned); an older hub doesn't say. */
  holdMinutes?: number;
}

// ── The floor: open needs, work, today's lanes, plan usage ───────────────

/** Where a turn, and anything it asks, can be found. */
export type Place =
  /** `thread` when it's in a thread there; absent from older hubs. */
  | { kind: "dm"; thread?: string | null }
  | { kind: "room"; room: string; thread: string | null }
  | { kind: "call" }
  | { kind: "session" }
  | { kind: "slack"; team: string | null; channel: string; thread: string | null }
  | { kind: "elsewhere" };

/** What a need's Allow answers, passed back to the hub as it gave it; for a
 *  session's request, a phone adds the `revision` of the one it showed. */
export type DecideRef =
  | { kind: "session"; sessionId: string; approvalId: string; revision?: string }
  | { kind: "prompt"; agentId: string; sessionId: string; requestId: string }
  /** A routed approval; `chat` is the agent whose conversation its card is
   *  in, when not the one that asked (an older hub never says); `from` is
   *  the unattended work that asked it, in words ("the scheduled job
   *  “Daily books”"). */
  | { kind: "routed"; requestId: string; chat?: string; from?: string }
  /** A batch of routed approvals, by the requests of it Needs you shows:
   *  the answer is given to each. `chat` and `from` are as a routed
   *  approval's. */
  | { kind: "batch"; batch: string; requestIds: string[]; chat?: string; from?: string }
  /** A Codex session's request, with the answers Codex offers for it. */
  | { kind: "codex"; sessionId: string; approvalId: string; choices: Choice[]; revision?: string }
  /** What Desk's breaker holds (`session:<id>`, `agent:<id>`, `pool:desk`,
   *  `pool:group:<id>`): allow is Continue, deny is Keep paused. */
  | { kind: "breaker"; subject: string }
  /** A boss's plan, or a change of scope to it, as of `revision`: allow is
   *  Approve and run; deny leaves it as it is. Only the person answers it. */
  | { kind: "plan"; plan: string; revision: number }
  /** An agent's settings file changed outside Desk, as it was when shown
   *  (`hash`): allow is Use it, deny is Keep saved. Every save for the agent
   *  waits on it. */
  | { kind: "config"; agentId: string; hash: string }
  /** Whether an agent elsewhere (`<hub>/<agent>`) may hand the person's
   *  boss requests, asked when it first did: allow lets it and passes on
   *  what it held, deny keeps it off. Only the person answers it. */
  | { kind: "hand"; agent: string }
  /** A need a newer hub answers in a way Desk doesn't know: shown, with
   *  nothing to answer it by here. */
  | { kind: "other" };

/** An answer to a need: Codex's requests take the last two as well. */
export type Choice = "allow" | "deny" | "allow_for_session" | "cancel";

/** How a need can be answered in place: allowed or denied, only in the
 *  session's terminal, or by replying where it was asked. */
export type Answer = { kind: "decide"; at: DecideRef } | { kind: "terminal" } | { kind: "reply" };

/** An agent (its id), a Desk session (its id) on a hub, or Desk itself
 *  (what its breaker holds new sessions for: `pool:…`). A boss, as a plan's
 *  need names it, is `manager`: Desk reads it as the agent it is. */
export interface Who {
  kind: "agent" | "session" | "desk" | "manager";
  id: string;
  name: string;
  engine: Engine | null;
}

export type NeedKind = "approval" | "question";

/** Everything a session gives the tool it asks to use, with its secrets
 *  hidden. */
export interface ShownRequest {
  tool: string;
  /** Where it runs, when the engine says. */
  cwd?: string;
  /** Each value, by its path in what the tool is given. */
  fields: { name: string; value: string }[];
  /** How many secrets were hidden in it. */
  hidden: number;
  /** Whether this is all of it, as it is. */
  whole: boolean;
  /** Moves when what is asked does. */
  revision: string;
}

/** Something still waiting on the person. */
export interface Need {
  id: string;
  kind: NeedKind;
  who: Who;
  ask: string;
  /** What the answers do, when the ask needs it said. */
  why?: string | null;
  options: string[] | null;
  /** A session's question: what it said it goes ahead with if no answer
   *  comes in time. */
  chose?: string | null;
  since: string;
  place: Place;
  answer: Answer;
  /** What a plan's need asks: to run it, to run it as changed, or to go on
   *  after its tickets kept failing. Absent otherwise, and from older hubs. */
  plan?: "new" | "change" | "paused";
  /** A phone's floor only: allowing it takes the person's Face ID. */
  needsFaceId?: boolean;
  /** A phone's floor only: what a session's need asks, in full; absent from
   *  older hubs. */
  request?: ShownRequest;
  /** The sidebar group it is in now, as this computer's hub stamps its own
   *  items for the person who holds its Desk; absent when ungrouped, and
   *  from other hubs and older ones. */
  group?: string | null;
  /** That group's own boss (its agent id): absent for what is ungrouped, in
   *  a group with no boss of its own (the main boss's), or sealed. */
  boss?: string | null;
}

export type Outcome = "finished" | "asked" | "failed" | "stopped" | "limit" | "interrupted";

/** A turn running now, or one that ended. */
export interface Work {
  who: Who;
  what: string;
  place: Place;
  since: string;
  heardAt: string;
  endedAt: string | null;
  outcome: Outcome | null;
  /** Its main turn ended but work it started still runs; absent from older hubs. */
  background?: Background | null;
  /** What its agent or session is for and doing, in plain words; absent from older hubs. */
  gist?: Gist | null;
  /** As on `Need`. */
  group?: string | null;
  boss?: string | null;
  /** The session's work was handed to it from another: where from, and
   *  when. The session it left is folded under this tile. Absent for work
   *  that wasn't handed on, and from older hubs. */
  continued?: Continued | null;
}

/** Where the work a session's tile shows came from. */
export interface Continued {
  /** The session it was handed from. */
  from: string;
  /** That session's engine, when the hub still has it. */
  engine: Engine | null;
  at: string;
}

/** What an agent or session is for (`purpose`) and what it is doing or did
 *  (`now`), for someone with no context; `at`, when either was last written. */
export interface Gist {
  purpose: string | null;
  now: string;
  at: string;
}

/** The floor in one paragraph, as the hub wrote it. */
export interface FloorSummary {
  text: string;
  at: string;
}

/** `background`: the main turn was idle while work it started ran. */
export type SpanKind = "working" | "waiting" | "background";

export interface Span {
  kind: SpanKind;
  from: string;
  /** Null: still going. */
  to: string | null;
}

/** One agent's or session's day. */
export interface Lane {
  who: Who;
  spans: Span[];
}

/** `GET /api/desk/floor`. */
export interface FloorView {
  asOf: string;
  /** Oldest first. */
  needs: Need[];
  working: Work[];
  /** The last 24 hours, latest first. */
  done: Work[];
  lanes: Lane[];
  counts: Counts;
  /** How many the hub left out of `done` and `lanes`. */
  more: { done: number; lanes: number };
  /** Absent from older hubs; null until one is written. */
  summary?: FloorSummary | null;
  /** Questions to you their sessions went ahead without, until answered or
   *  dismissed. Absent when none (and from older hubs). */
  wentAhead?: WentAhead[];
  /** The overseers, each with its scope: the main boss too. Only for the
   *  person who holds this hub's Desk; absent elsewhere. */
  bosses?: BossView[];
  /** Groups closed to everyone but the person: named for a boss that isn't
   *  overseeing them now. Their items carry their group and no boss. */
  sealed?: string[];
  /** The bosses' open plans, each in its own group. */
  plans?: PlanProgress[];
}

/** One overseer's part of Desk: everything in no bossed group (the main
 *  boss's), or one sidebar group. */
export type Scope = { kind: "ungrouped" } | { kind: "group"; group: string };

/** An overseer, as the floor reads it for its section. */
export interface BossView {
  scope: Scope;
  agent: string;
  name: string;
  /** `watch`, `suggest` or `act`. */
  level: string;
  state: "idle" | "working";
  /** What holds its turns, in plain words, while something does. */
  paused?: string | null;
  /** Its group's budget, the furthest along: none for the main boss, and
   *  for a group with no budget of its own. */
  spend?: Standing | null;
  /** True only while it is unbound in force: false once its budget is
   *  spent; absent from older hubs. */
  unbound?: boolean;
  /** Act fully's daily budget and the real money spent against it today,
   *  while it chose Act fully with a budget; absent otherwise and from
   *  older hubs. */
  actFully?: FullBudget | null;
}

/** Act fully's daily budget as the hub counts it: real money only (calls
 *  an API key, Bedrock or Vertex paid for), never your Claude or ChatGPT
 *  plans. */
export interface FullBudget {
  /** Real money spent today in its scope; null until the hub has read it. */
  spentUsd: number | null;
  budgetUsd: number;
  /** Spent: Act fully is held, and it acts as Act, until tomorrow, a
   *  higher budget, or you clear today's count. */
  spent: boolean;
  /** When you last cleared today's count: it counts from then. */
  clearedAt?: string | null;
}

export type PlanState = "proposed" | "running" | "paused" | "done" | "dropped";

/** Where a plan's tickets stand. */
export interface PlanTally {
  done: number;
  doing: number;
  review: number;
  /** In To do with every need done, and no one on it yet. */
  ready: number;
  /** Held back by a need that was dropped. */
  blocked: number;
  /** Waiting on needs not done yet, or not handed out yet. */
  waiting: number;
  /** Every ticket but the dropped. */
  total: number;
  /** The tickets that start next as slots free, by key, in order. */
  next: string[];
  /** The tickets of the sessions it holds, one each, by key: every session
   *  its tickets in Doing or Review are on until it is closed, and every
   *  start under way. Absent from an older hub. */
  holding?: string[];
}

/** A plan as the floor reads it for its group's section. */
export interface PlanProgress {
  id: string;
  goal: string;
  /** Its group, as it was made; null is ungrouped. */
  group: string | null;
  boss: string;
  bossName: string;
  state: PlanState;
  /** Why it starts nothing, while it is paused. */
  paused?: BossPlanPaused | (string & {}) | null;
  /** Why it is paused, in the person's words, while it is. */
  pausedWhy?: string | null;
  progress: PlanTally;
}

/** A question to you its session went ahead without. */
export interface WentAhead {
  /** `line:<message id>`. */
  id: string;
  who: Who;
  ask: string;
  chose?: string | null;
  askedAt: string;
  wentAheadAt: string;
}

export type PlanKind = "claude" | "chatgpt";

/** Whose sign-in a reading is from: this computer's CLI, or a login in the hub's vault. */
export type PlanWhere = "mac" | "hub";

export interface PlanWindow {
  usedPercent: number;
  resetsAt: string | null;
  /** Its length: 300 for the 5-hour window, 10 080 for the weekly one. */
  minutes: number;
}

export interface PlanReading {
  kind: PlanKind;
  where: PlanWhere;
  /** The same for every reading of one account, wherever it was made. */
  account: string | null;
  /** Which of the hub's logins made it (a key, never its credential):
   *  absent from hubs that don't say. */
  login?: string | null;
  plan: string | null;
  windows: PlanWindow[];
  observedAt: string;
}

/** `GET /api/desk/usage`. */
export interface UsageView {
  asOf: string;
  logins: { kind: PlanKind; where: PlanWhere; signedIn: boolean }[];
  readings: PlanReading[];
}

/** How a login stood when it was checked: it serves, it is at a limit, its
 *  provider turned it away, or it couldn't be read. */
export type UsageCheckState = "room" | "full" | "refused" | "unread";

export interface UsageCheck {
  kind: PlanKind;
  name: string;
  state: UsageCheckState;
  /** What the check found, in a sentence. */
  said: string;
  windows: PlanWindow[];
  /** When a full or refused login is next expected to serve. */
  until: string | null;
  /** A full login, not read as that may be charged: the person can have it
   *  read all the same. `account`: its id, or null for the CLI's own
   *  sign-in. Absent unless it is full, and from older hubs. */
  askAnyway?: { account: string | null };
}

/** `POST /api/desk/usage/check`: every login read now. */
export interface UsageChecks {
  checks: UsageCheck[];
}

/** One plan window's share of background work, in percentage points (0-100). */
export interface WorkShare {
  plan: PlanKind;
  windowMinutes: number;
  share: number;
}

export interface WorkSpan {
  turns: number;
  tokens: number;
  /** Empty for work that ran on an API key, or before any reading. */
  shares: WorkShare[];
}

export type WorkUsageKind = "job" | "monitor" | "boss" | "heartbeat" | "other";

export interface WorkUsage {
  /** Stable key: `job:<id>`, `monitor:<id>`, `boss:<agent>`, `heartbeat:<agent>`. */
  work: string;
  label: string;
  agentId: string;
  kind: WorkUsageKind;
  day: WorkSpan;
  week: WorkSpan;
}

/** `GET /api/desk/usage/work`, sorted by week share, highest first. */
export interface WorkUsageView {
  asOf: string;
  works: WorkUsage[];
}

// ── The board: the person's tickets, worked on by sessions and agents ────

export type TicketState = "backlog" | "todo" | "doing" | "review" | "done" | "dropped";

/** A board of tickets; `prefix` starts its keys (`ACM` for `ACM-12`). */
export interface Board {
  id: string;
  name: string;
  /** Its sidebar group; null is ungrouped. */
  group: string | null;
  /** Null exactly when it is synced: its tickets take their issues' keys. */
  prefix: string | null;
  /** Its link to a Jira project or a Linear team; absent from an older hub. */
  sync?: BoardSync | null;
  createdAt: string;
  updatedAt: string;
}

// ── Sync with Linear or Jira (the hub's `board::Sync`) ──────────────────

export type SyncSystem = "jira" | "linear" | "github";

/** How a board reaches its Jira or Linear: through a linked hub (its id in
 *  the local hub's sync hubs), or with this computer's own keys. */
export type SyncVia = { kind: "hub"; hub: string } | { kind: "thisHub" };

/** Which of the target's issues a board imports and keeps in sync. `all`:
 *  every open issue in the project or team, whoever has it (and what was
 *  done in the last two weeks, with `includeDone`). */
export type SyncFilter =
  | { kind: "all"; value: { includeDone: boolean } }
  | { kind: "assignedToMe" }
  | { kind: "currentCycle" }
  | { kind: "label"; value: string }
  /** GitHub only: the issues in one milestone, by its title. */
  | { kind: "milestone"; value: string }
  | { kind: "query"; value: string };

/** Who has an issue on Jira or Linear: their id there and their name. */
export interface SyncAssignee {
  id: string;
  name: string;
}

/** A member on a board's service the person may choose to be: never an
 *  email. */
export interface SyncMember {
  id: string;
  name: string;
  avatar?: string | null;
}

/** Why a synced board isn't syncing; local edits wait. */
export type SyncPaused =
  | { kind: "byYou" }
  | { kind: "hubOffline"; since: string }
  | { kind: "hubUnpaired" }
  | { kind: "noToken" }
  | { kind: "missing"; tools: string[] }
  | { kind: "refused"; reason: string }
  | { kind: "leftGroup" }
  /** The hub has no Jira site or Linear workspace of the person's by the
   *  name the link keeps (`asked`), or the link keeps none and they have
   *  several there (`names`): it is linked again, picking one. */
  | { kind: "workspace"; what: string; asked?: string; names: string[] };

/** A board's link: one Jira project or one Linear team, through one hub. */
export interface BoardSync {
  link: string;
  system: SyncSystem;
  /** The Jira project's key, or the Linear team's; GitHub's `owner/projects/7`
   *  (a project) or `owner/repo` (a repository's issues). */
  target: string;
  targetId?: string;
  via: SyncVia;
  /** The agent on the hub whose tools it syncs through; absent: the hub's
   *  default agent (or an older hub). */
  agent?: string;
  /** The Jira site or Linear workspace it syncs, by name, where the person
   *  has several there; absent: one made before, or an older hub. */
  workspace?: string;
  /** GitHub project boards: the `owner/repo` tickets made in Desk become
   *  issues in; absent: they stay on Desk. */
  repo?: string;
  person: string;
  filter: SyncFilter;
  /** Who the person is there (a Linear user id, a Jira accountId), as the
   *  hub said or they typed; absent from an older hub. */
  me?: string;
  meName?: string;
  /** Where `me` came from: the hub vouched for it with the person's own
   *  key; on a shared key, by the email their sign-in or Slack verified, or
   *  as they chose there; or they typed it. Take it needs a vouched one. */
  meSource?: "vouched" | "vouchedByEmail" | "vouchedBySlack" | "chosen" | "typed";
  /** Why the hub can't vouch for who the person is. */
  meNote?: string;
  /** The remote state each column moves an issue to. */
  states: Partial<Record<TicketState, string>>;
  group?: string | null;
  cursor?: string | null;
  paused?: SyncPaused | null;
  pulledAt?: string | null;
  backoffUntil?: string | null;
  failures?: number;
  /** What it last couldn't do, in the hub's words. */
  problem?: string | null;
  /** The last drag within a column that couldn't move its issue there (no
   *  right to rank, a hub without the call): the card stays where it was
   *  dropped until the next sync puts it back. Gone once a later drag goes
   *  out. */
  orderProblem?: string | null;
  /** How the board there orders its issues, once read: what "As on Jira"
   *  or "As on Linear" sorts by. Absent from an older hub, or before it is
   *  read: by Rank or Linear's manual order. */
  ordering?: SourceOrder | null;
  /** The Jira site's own fields, once read: its priorities, highest first,
   *  are what a board ordered by priority there sorts by. */
  fields?: { priorities?: string[] } | null;
}

/** What a board there sorts its issues by. */
export type SourceOrderField = "manual" | "rank" | "priority" | "prioritySort" | "created" | "updated" | "due";

/** One key a board there sorts by. `desc`: highest first (the most urgent
 *  priority, the latest date). `emptyFirst`: issues without it first (Jira
 *  going down), else last. */
export interface SourceOrderKey {
  field: SourceOrderField;
  desc?: boolean;
  emptyFirst?: boolean;
}

/** How a board there orders its issues. `by` empty: by Rank or the manual
 *  order, as before; `note` says why when it couldn't follow the board's
 *  own. */
export interface SourceOrder {
  by?: SourceOrderKey[];
  /** Where it was read, in plain words ("your own view settings"). */
  from?: string | null;
  note?: string | null;
  readAt: string;
}

/** A ticket's Jira or Linear issue. `synced`: false once it left the
 *  import filter, or the board was unlinked. */
export interface TicketExternal {
  system: SyncSystem;
  key: string;
  id?: string;
  url: string;
  remoteUpdatedAt: string;
  synced: boolean;
  link: string;
  madeHere?: boolean;
  kept?: boolean;
  /** Its text read as instructions to a model when it was pulled. */
  flagged?: boolean;
  /** Who has the issue there; null when no one does, absent from an older
   *  hub. */
  assignee?: SyncAssignee | null;
  /** What the issue says of itself besides its words: shown, never pushed. */
  details?: TicketDetails;
  /** Its pull requests, branches, commits and other links there, read
   *  when it opens; absent from an older hub, or where the tool is
   *  missing. */
  dev?: TicketDev;
}

/** A synced ticket's issue's priority, labels, project and due date there,
 *  and when it was last read whole. */
export interface TicketDetails {
  priority?: string;
  labels?: string[];
  project?: string;
  /** `2026-11-14`. */
  due?: string;
  readAt?: string;
  commentsAt?: string;
  /** Its priority as bars: 1 the most urgent, 4 the least. */
  priorityRank?: number;
  /** Its type there (Story, Bug, Epic …) and the type's level: 1 an epic,
   *  0 a standard issue, -1 a sub-task. Jira only. */
  kind?: string;
  kindLevel?: number;
  /** Its state's name there, and on Linear the state's type (`started`). */
  remoteState?: string;
  stateKind?: string;
  /** Its parent there, and (Jira) the epic it belongs to. */
  parent?: IssueRef;
  epic?: IssueRef;
  /** Story points or estimate. */
  points?: number;
  /** The sprint (Jira) or cycle (Linear) it is in. */
  sprint?: SprintRef;
  /** How many of its sub-tasks or sub-issues are done. */
  subItems?: Progress;
  links?: IssueLink[];
  components?: string[];
  fixVersions?: string[];
  reporter?: string;
  created?: string;
  /** `2026-11-14`. */
  start?: string;
  /** How many comments it has there, when the listing says. */
  comments?: number;
  /** Linear's place for it among its priority's issues, lower first: a
   *  view ordered by priority's tie-break. */
  prioritySort?: number;
  prs?: PrSummary;
  /** Its children there: a Jira story's sub-tasks, a Jira epic's issues,
   *  or a Linear issue's sub-issues. */
  children?: TicketChild[];
  /** An epic's children's points: those done, of all of them. */
  childPoints?: Progress;
  /** How many of an epic's children are blocked there. */
  childBlocked?: number;
  /** As on the issue itself, when the hub keeps it with the details. */
  dev?: TicketDev;
}

/** How many of some things are done, and (`started`) under way and not
 *  done. */
export interface Progress {
  done: number;
  total: number;
  started?: number;
}

/** One of an issue's children, kept small: never its words. */
export interface TicketChild {
  key: string;
  title: string;
  /** Its type there (Jira), and the type's level (-1 a sub-task). */
  kind?: string;
  kindLevel?: number;
  /** Its state's name there, and the state's kind: Linear's state type
   *  (`started`), or Jira's status category (`new`, `indeterminate`,
   *  `done`). */
  state?: string;
  stateKind?: string;
  done: boolean;
  started: boolean;
  /** Who has it there, by name. */
  assignee?: string;
  priorityRank?: number;
  points?: number;
  prs?: PrSummary;
}

/** An issue's development there: Jira's GitHub app (dev-status) or
 *  Linear's GitHub and GitLab attachments, and its other links. */
export interface TicketDev {
  prs: DevPr[];
  branches: DevBranch[];
  commits?: { count: number; latest?: string };
  links: RemoteLink[];
  readAt: string;
}

export interface DevPr {
  number?: number;
  /** `https` only. */
  url: string;
  title: string;
  state: "open" | "review" | "changes" | "merged" | "declined" | "draft";
  checks?: { passed: number; total: number; state: "pass" | "run" | "fail" };
  author?: string;
  repo?: string;
  updated?: string;
}

export interface DevBranch {
  name: string;
  url?: string;
  repo?: string;
}

/** A link from an issue to a page elsewhere: Confluence, Figma, a host. */
export interface RemoteLink {
  title: string;
  /** `https` only. */
  url: string;
  /** "Confluence", "Figma", the host. */
  app?: string;
  /** The relation, as the remote says it: "page", "mentioned in". */
  words?: string;
}

/** Something that happened to an issue there, read from Jira's changelog
 *  or Linear's history: by someone there, by GitHub, or by Desk for the
 *  person. A GitHub event about a PR or a branch names it in `field`
 *  (`#5850`, or the branch) and what became of it in `to`. */
export interface HistoryEvent {
  at: string;
  actor?: string;
  by: "remote" | "github" | "desk";
  kind: "created" | "state" | "assignee" | "priority" | "sprint" | "points" | "parent" | "link" | "field";
  field?: string;
  from?: string;
  to?: string;
}

/** Another issue a ticket's issue points at. */
export interface IssueRef {
  key: string;
  title: string;
  kind?: string;
  state?: string;
  done?: boolean;
}

/** How a linked issue stands to a ticket's: it blocks it, is blocked by it,
 *  or is linked some other way (`words`: "relates to", "duplicates"). */
export interface IssueLink {
  rel: "blockedBy" | "blocks" | "other";
  words?: string;
  issue: IssueRef;
}

/** A sprint (Jira) or cycle (Linear, which may have only a number). */
export interface SprintRef {
  name?: string;
  number?: number;
  /** `2026-11-14`. */
  starts?: string;
  ends?: string;
}

/** An issue's pull requests: how many, their overall state there, and the
 *  one PR's number and address when known. */
export interface PrSummary {
  count: number;
  state: "open" | "review" | "changes" | "merged" | "declined" | "draft";
  number?: number;
  url?: string;
}

/** Where a ticket's file comes from: dropped on a ticket of your own, a
 *  Jira attachment, a file uploaded to Linear, or a Linear link. */
export type TicketFileSource = "upload" | "jira" | "linear_upload" | "linear_link";

/** A ticket's file. Its bytes are at `GET /api/desk/tickets/{ticket}/files/{id}`
 *  (`?thumb=1` for Jira's small picture, when `thumb`); a link has none. */
export interface TicketFile {
  id: string;
  source: TicketFileSource;
  name: string;
  mediaType: string;
  size: number | null;
  /** A link's address, or a Linear upload's, which its description shows. */
  url: string | null;
  thumb: boolean;
  addedBy: ActivityParty;
  addedAt: string;
}

/** Who wrote a comment: a person, an agent or app, or Desk's own note. */
export interface CommentAuthor {
  kind: "person" | "agent" | "desk";
  name: string;
  /** Where: "Linear", "Jira" or "Desk". */
  on: string;
}

export interface TicketComment {
  id: string;
  author: CommentAuthor;
  /** Who in Desk posted it, when Desk did. */
  postedBy?: ActivityParty;
  /** Markdown, or Jira's words. */
  body: string;
  /** The hub warned its words read as instructions to an AI. */
  flagged: boolean;
  at: string;
  editedAt?: string;
  /** On a synced ticket, it stays in Desk: a session's or an agent's note. */
  onlyHere: boolean;
  /** The comment it answers, on Linear: replies nest one level. */
  parent?: string;
}

/** A hub the local hub may sync boards through (`GET /api/desk/sync-hubs`). */
export interface SyncHub {
  id: string;
  name: string;
  url: string;
  /** Whether the person's token for it is kept; never the token. */
  hasToken: boolean;
}

/** Which systems a hub offers its tools for, as it said when its token was
 *  tried; null when no new token was given. */
export type SyncOffers = { jira: boolean; linear: boolean; github?: boolean } | null;

/** What `POST /api/desk/boards/link/check` found. */
export interface LinkCheck {
  offered: boolean;
  /** The agent there that offers the tools; null: the hub's default, or
   *  this computer. Absent from an older hub. */
  agent?: { id: string; name: string } | null;
  /** The person's Jira sites or Linear workspaces there, by name, when they
   *  have several: one is picked before teams or projects are listed. */
  workspaces?: string[];
  /** The one picked, or the one a call naming none goes to; null: none. */
  workspace?: string | null;
  /** Why one must be picked (none given and no default, or the one given
   *  isn't theirs there), in plain words: no teams or projects come with it. */
  workspaceWhy?: string;
  /** Linear: the hub's teams. */
  teams?: { id: string; key: string; name: string }[];
  /** Jira: the projects the person can reach, when the hub lists them
   *  (absent from an older hub: the key is then typed). GitHub: the owner's
   *  Projects, by `owner/projects/7`, with the project's node id. */
  projects?: { key: string; name: string; id?: string }[];
  /** GitHub: the account whose projects and repos are listed. */
  owner?: string;
  /** GitHub: why projects can't be listed (a key without the scope, or a
   *  fine-grained token on a user-owned project); repos are still offered. */
  projectsWhy?: string;
  /** GitHub: the owner's repositories, `owner/repo`. */
  repos?: { key: string; name: string }[];
  /** GitHub, for a typed project target sent without its id: the id the hub
   *  resolved, to send with the link. */
  targetId?: string;
  /** GitHub, for a repository target: its milestones' titles. */
  milestones?: string[];
  /** The states an issue in the target can be in. */
  states?: string[];
  /** The state map the dialog starts from. */
  prefill?: Partial<Record<TicketState, string>>;
  /** How many issues the filter matched, counted up to `ceiling`;
   *  `matchesAtLeast` past it (an older hub counts one page). */
  matches?: number;
  matchesAtLeast?: boolean;
  ceiling?: number;
  /** Who the person is there, as the hub said; null when it can't say
   *  (then Linear's "assigned to me" needs their member id). Absent from an
   *  older hub. */
  me?: SyncAssignee | null;
  /** Why the filter can't be counted yet, in the hub's words. */
  filterError?: string;
  /** Why the hub can't say who the person is (a shared key, an older
   *  hub), when it can't. */
  meWhy?: string;
  /** How the hub knows who the person is, when not by their own key: the
   *  one user there with the email their sign-in (or Slack) verified, or
   *  the one they chose. */
  meBy?: "email" | "slack" | "chosen";
}

/** A link the person asks for (`PUT /api/desk/boards/{id}/link`). */
export interface LinkBoard {
  system: SyncSystem;
  target: string;
  targetId?: string;
  via: SyncVia;
  /** The Jira site or Linear workspace picked, where the person has several. */
  workspace?: string;
  /** GitHub project boards: where tickets made in Desk become issues. */
  repo?: string;
  filter: SyncFilter;
  me?: string;
  /** The person said the hub's answer of who they are isn't them. */
  notMe?: boolean;
  /** A board with tickets of its own: they stay on Desk only, beside the
   *  issues that come in. */
  keepTickets?: boolean;
  states: Partial<Record<TicketState, string>>;
}

/** What a ticket points at. */
export type TicketLink =
  | { kind: "session"; session: string }
  | { kind: "room"; room: string; thread?: string }
  | { kind: "message"; message: string }
  | { kind: "pr"; number: number; url: string };

/** A ticket as the hub shows it, with what the board computes of it. */
export interface Ticket {
  id: string;
  board: string;
  number: number;
  title: string;
  body: string;
  state: TicketState;
  rank: number;
  /** Who works on it: a session, an agent, or you. */
  assignee: ActivityParty | null;
  /** The tickets it needs done first. */
  needs: string[];
  links: TicketLink[];
  createdBy: ActivityParty;
  pinned: boolean;
  /** Hidden from the board until then, unless it changes. */
  snoozedUntil: string | null;
  /** When it came into its state. */
  stateAt: string;
  createdAt: string;
  updatedAt: string;
  /** `ACM-12`; null while a synced ticket waits for its remote key. */
  key: string | null;
  /** To do with every need done: it may be handed out. */
  ready: boolean;
  /** Its needs not yet done. */
  blockers: string[];
  /** Done for 3 days, or Dropped: on the settled shelf. */
  settled: boolean;
  snoozed: boolean;
  /** Its Jira or Linear issue, on a synced board. */
  external?: TicketExternal | null;
  /** Its issue left the board's import filter: on the Left-the-filter
   *  shelf, for the person to keep or drop. */
  leftFilter?: boolean;
  /** What stops its change going out to its issue, in plain words. */
  pushProblem?: string | null;
  /** Its files: its issue's, or what you dropped on it; absent from an
   *  older hub. */
  files?: TicketFile[];
  /** Its issue's place on its Jira or Linear board, for As on Jira: Jira's
   *  rank (text, compared byte by byte) or Linear's sort order (a number).
   *  Absent from an older hub and on a Desk-only board. */
  upstreamRank?: string | number | null;
}

export interface NewTicket {
  board: string;
  title: string;
  body?: string;
  state?: TicketState;
  needs?: string[];
}

export interface TicketPatch {
  title?: string;
  body?: string;
  pinned?: boolean;
  /** null wakes it. */
  snoozedUntil?: string | null;
}

/** A drop in a column: `before` is the card above where it lands, `after`
 *  the one below; neither puts it at the end. */
export interface TicketMove {
  state: TicketState;
  before?: string;
  after?: string;
}

/** A ticket given to a session started for it on this computer. */
export type ToNewSession = { newSession: { path: string; engine: Engine; model?: string } };

/** Whom a ticket goes to; null takes it off whoever has it. */
export type AssignTo =
  | { session: string }
  | { agent: string }
  | ToNewSession
  /** A session Desk started on one of the person's machines for the ticket. */
  | { machineSession: { machine: string; id: string; name: string } }
  | null;

/** What a session started for a ticket on a machine is named and told. */
export interface TicketStartText {
  name: string;
  goal: string;
  prompt: string;
}

// ── A boss's plans: a goal broken into tickets, approved before it runs ──

/** The floor's names for the same: a plan's state and its tickets' tally. */
export type BossPlanState = PlanState;

/** Why a plan that would run starts nothing. */
export type BossPlanPaused = "person" | "budget" | "boss_held" | "restoring" | "no_boss" | "start_failing" | "plan_limit";

export type BossPlanProgress = PlanTally;

/** A plan, with where its tickets stand. */
export interface BossPlan {
  id: string;
  board: string;
  /** The group its work belongs to, where its sessions start; null is
   *  Ungrouped. */
  group: string | null;
  /** What the person calls its group; absent in Ungrouped and from an older
   *  hub. */
  groupName?: string | null;
  /** The boss's agent id. */
  boss: string;
  bossName: string;
  goal: string;
  state: BossPlanState;
  /** Why it starts nothing; a newer hub may name reasons Desk doesn't know
   *  yet, said in `pausedWhy`. */
  paused: BossPlanPaused | (string & {}) | null;
  /** Why it is paused, in the hub's own words, when it says. */
  pausedWhy?: string | null;
  /** Its own limit of sessions at once, when lower than its boss's. */
  parallel: number | null;
  /** Its newest revision. */
  revision: number;
  /** The revision its runner follows; null before the person approves. */
  approvedRevision: number | null;
  createdAt: string;
  updatedAt: string;
  progress: BossPlanProgress;
  /** What it may spend: as approved, or as proposed before it is; none is
   *  no budget of its own. Absent from hubs before plan budgets. */
  budget?: PlanBudget | null;
  /** What holds its new starts while Desk's breaker does, until the person
   *  says Continue on the Unread page. */
  held?: string | null;
  /** How many sessions it runs at once: its own limit within its boss's,
   *  as the hub's runner counts them; null while no boss of it oversees,
   *  absent from an older hub. */
  limit?: number | null;
  /** What its pause asks you while your plan limit holds its boss: Raise or
   *  Keep, answered as the chat answers it. */
  ask?: MentionedItem | null;
}

/** What a plan may spend. */
export interface PlanBudget {
  amount: number;
  unit: BudgetUnit;
  period: BudgetPeriod;
  /** The share it warns at, between 0 and 1. */
  warnAt: number;
  onExceed: OnExceed;
}

/** A plan's ticket as its card shows it: the board's ticket, and what its
 *  session starts in. */
export interface BossPlanTicket extends Ticket {
  engine: Engine | null;
  /** On a machine, that machine's absolute path. */
  folder: string | null;
  view: View | null;
  /** The machine it runs on, as the sidebar names it; null (or absent,
   *  from an older hub) is this computer. */
  machine?: string | null;
  /** Its engine's model; null (or absent) is the engine's default. */
  model?: string | null;
  /** Its session is being started. */
  starting: boolean;
  /** What holds its session while Desk's breaker does: it is blocked on
   *  the person, and nothing starts in its place. */
  held?: string | null;
  /** Why it waits in To do for someone to start it, its plan not starting
   *  it by itself (its session ended as it started); absent from an older
   *  hub. */
  heldBack?: string | null;
  /** The plan took it on from a board as it was, rather than making it;
   *  absent from an older hub. */
  adopted?: boolean;
  /** The session it is assigned to was closed or removed, so it holds no
   *  slot of its plan; absent when it wasn't, or from an older hub. */
  sessionClosed?: boolean;
}

/** One ticket of a revision, as the plan has it. */
export interface PlannedTicket {
  id: string;
  title: string;
  body: string;
  engine: Engine;
  folder: string;
  view: View | null;
  /** The machine it runs on, as the sidebar names it; null (or absent,
   *  from an older hub) is this computer. */
  machine?: string | null;
  /** Its engine's model; null (or absent) is the engine's default. */
  model?: string | null;
  /** The plan's tickets it needs done first. */
  needs: string[];
}

/** One revision of a plan, as kept. */
export interface BossPlanRevision {
  plan: string;
  revision: number;
  at: string;
  by: ActivityParty;
  /** A change within what was approved, or of its scope. */
  change: "minor" | "scope";
  summary: string;
  /** `parallel`: its own limit of sessions at once; none is its boss's. */
  snapshot: { goal: string; tickets: PlannedTicket[]; parallel?: number; budget?: PlanBudget | null };
}

/** A plan in full: its tickets in its order, its waves and revisions. */
export interface BossPlanDetail extends BossPlan {
  tickets: BossPlanTicket[];
  waves: string[][];
  revisions: BossPlanRevision[];
  /** Where its budget stands now, when it has one and it can be counted. */
  spend?: Standing | null;
}

/** A plan moved to another group; why its running sessions stayed where
 *  they were, when they did. */
export interface RegroupedPlan extends BossPlanDetail {
  unmoved?: string;
}

/** A ticket as the person's edit writes it: by its id when the plan has
 *  it, what it needs by its place in the list (from 0). */
export interface DraftTicket {
  id?: string;
  title: string;
  body?: string;
  /** None: the plan's first ticket's engine. */
  engine?: Engine;
  folder: string;
  view?: View | null;
  /** The machine it runs on, as the sidebar names it; null (or absent,
   *  from an older hub) is this computer. */
  machine?: string | null;
  /** Its engine's model; null (or absent) is the engine's default. */
  model?: string | null;
  needs: number[];
}

/** The person's edit, made from `revision`. */
export interface BossPlanEdit {
  revision: number;
  goal?: string;
  /** null takes the boss's limit again. */
  parallel?: number | null;
  /** Every ticket it is to have, in order. */
  tickets?: DraftTicket[];
  /** What it may spend; null takes its budget off. */
  budget?: PlanBudget | null;
}

/** What an edit came to. */
export interface BossPlanChanged {
  plan: BossPlanDetail;
  change: "minor" | "scope" | null;
  applied: boolean;
  summary: string;
}

/** What dropping a plan does with the sessions working on it. */
export type OnPlanDrop = "stop" | "leave";

/** A decision, fact or to-do Desk noted from a session, or the person wrote. */
export interface MemoryNote {
  id: string;
  kind: "decision" | "fact" | "todo";
  text: string;
  /** A to-do's `open`, `done` or `dropped`; anything else `held`. */
  state: "open" | "done" | "dropped" | "held";
  /** Since when it is so. */
  at: string;
  /** Desk's model wrote it, and it may be wrong. */
  notedByDesk: boolean;
  /** The person confirmed or wrote it. */
  confirmed: boolean;
  /** None of the exchanges it came from is kept any more. */
  sourceGone: boolean;
}

/** A note another replaced: what it said, and when. */
export interface ReplacedNote {
  id: string;
  kind: MemoryNote["kind"];
  text: string;
  replacedAt: string;
}

/** Why Desk isn't noting decisions from a session, for the panel to act on. */
export type NotingReason = "desk_off" | "no_model" | "paused" | "session_off" | "group_off" | "day_cap" | "failing";

export interface MemoryNotes {
  decisions: MemoryNote[];
  facts: MemoryNote[];
  todos: MemoryNote[];
  counts: {
    decisions: number;
    facts: number;
    todos: number;
    openTodos: number;
    /** Every note kept, replaced and dropped ones too: what forgetting deletes. */
    kept?: number;
  };
  /** `paused`: the day's calls are spent, until tomorrow. */
  noting: "on" | "paused" | "off";
  /** Why it isn't, or what else to know, in plain words. */
  why: string | null;
  /** Absent from hubs before the memory switches' routes. */
  reason?: NotingReason | null;
  /** Exchanges not yet read for notes. */
  unread: number;
  /** Whose model writes the notes (`anthropic`, `codex`, …). */
  provider: string | null;
  /** The hub may write them on another provider when that one can't. */
  fallbackProviders: boolean;
  /** Notes replaced lately, latest first; absent from older hubs. */
  replaced?: ReplacedNote[];
}

/** One prompt and what the session did for it, as Desk keeps it. */
export interface KeptExchange {
  seq: number;
  at: string;
  ended: string | null;
  asker: string;
  ask: string;
  answer: string;
  files: string[];
  commands: string[];
  errors: string[];
  compaction: boolean;
  /** Secrets hidden in it. */
  redacted: number;
}

/** What Desk remembers of one session. */
export interface SessionMemory {
  exchanges: KeptExchange[];
  counts: { exchanges: number; open: number; compactions: number; secretsHidden: number; pastCap: number };
  /** What it says now is being remembered. */
  remembering: boolean;
  /** Why not, in plain words. */
  why: string | null;
  notice: string | null;
  notes: MemoryNotes;
  /** Its own Remember switch; absent from older hubs. */
  memoryOn?: boolean;
  /** Its engine keeps no record Desk can read. */
  noRecord?: boolean;
  /** When Desk last kept something it said. */
  lastRead?: string | null;
  /** Desk no longer has the session: there is no switch to turn. */
  cleared?: boolean;
  /** The pause and its group's switches, as its hub has them. */
  switches?: { paused: boolean; group: (GroupMemory & { id: string; name: string }) | null };
}

/** What the person does to a note. */
export type NoteChange = { action: "confirm" } | { action: "correct"; text: string } | { action: "drop" };

/** How Desk Memory's search index stands. */
export interface MemoryIndexStatus {
  /** This computer has a search index at all. */
  installed: boolean;
  /** Exchanges not yet in it. */
  backlog: number;
  purges: number;
  /** Why it isn't answering, while it isn't. */
  failing: string | null;
  caughtUp: string | null;
  reconciled: string | null;
  /** Exchanges it kept refusing, found by keyword. */
  setAside: number;
  /** Forgotten conversations it kept refusing to delete, until a rebuild. */
  purgesSetAside: number;
  diskMb: number | null;
  maxDiskMb: number;
}

/** A group's memory switches. */
export interface GroupMemory {
  harvest: boolean;
  derive: boolean;
  handoffAsk: boolean;
  /** The person answered whether Desk's model may read its sessions. */
  deriveDecided: boolean;
}

/** What session memory holds of one group's sessions (`group` null: ungrouped). */
export interface MemoryTotals {
  group: string | null;
  sessions: number;
  exchanges: number;
  secretsHidden: number;
  notes: number;
}

/** The person's memory settings, the install's limits, and what is kept. */
/** What the person changes in Settings → Memory; each one left out stays. */
export interface MemoryChoice {
  enabled?: boolean;
  derive?: boolean;
  retainDays?: number;
  maxDiskMb?: number;
}

export interface MemorySettings {
  paused: boolean;
  groups: (GroupMemory & { id: string; name: string })[];
  limits: {
    enabled: boolean;
    derive: boolean;
    backfillDays: number;
    retainDays: number;
    maxDiskMb: number;
    indexPerMinute: number;
    deriveCallsPerDay: number;
    deriveCallsToday: number;
    /** Whose model writes the notes (`anthropic`, …); none without one. */
    provider?: string | null;
    /** The hub may write them on another provider when that one can't. */
    fallbackProviders?: boolean;
  };
  totals: MemoryTotals[];
  /** What the person should know of the change just made. */
  notice?: string;
}

/** An exchange or a note a search of Desk's memory found. */
export interface MemoryHit {
  session: string;
  group: string | null;
  project: string;
  at: string;
  asker: string;
  ask: string;
  answer: string;
  compaction: boolean;
  kind: "exchange" | "compaction" | "decision" | "fact" | "todo";
  notedByDesk: boolean;
  confirmed: boolean;
  superseded: boolean;
  name: string | null;
  engine: Engine | null;
  groupName: string | null;
}

export interface MemorySearch {
  hits: MemoryHit[];
  /** Only keywords were matched: the search index isn't ready. */
  keywordOnly: boolean;
  notice: string | null;
}

// ── Continue in another engine (handoff) ─────────────────────────────────

/** Where the session that continues the work runs. */
export type HandoffPlace = "same_folder" | "new_worktree";

/** What becomes of the session the work leaves: stopped now, stopped once
 *  its turn ends, or left running. */
export type HandoffSource = "stop" | "after_turn" | "keep";

/** What a handoff is asked as: the body of `POST …/handoff`, whose keys the
 *  hub takes exactly (any other is refused). `account` absent is the
 *  engine's default; null, the CLI's own sign-in. */
export interface HandoffAsk {
  engine?: Engine;
  account?: string | null;
  place?: HandoffPlace;
  source?: HandoffSource;
  back?: boolean;
  goalOnly?: boolean;
  egressConfirmed?: boolean;
  /** The person's yes to what it may be charged. An older hub refuses the
   *  whole handoff over this key: sent only after a hub's own warning. */
  mayCost?: true;
  /** The machine it continues on (DW-857), and its folder there; or, for a
   *  machine's session continuing here, the folder here and its goal. */
  machine?: string;
  folder?: string;
  goal?: string;
}

/** What Desk starts on a machine for a handoff to it: New session's own
 *  request, as the session whose brief this computer's hub kept. */
export interface MachineStart {
  id: string;
  engine: Engine;
  name: string;
  cwd: string;
  goal: string;
  prompt: string;
  model: string | null;
  group: string | null;
}

/** A handoff to a machine, its brief kept: what Desk starts there. */
export interface MachineHandoff {
  machine: string;
  start: MachineStart;
  included: Included;
  said: string;
  egress: string;
}

/** What a brief holds, and of how many. */
export interface Included {
  goal: boolean;
  decisions: number;
  ofDecisions: number;
  todos: number;
  ofTodos: number;
  facts: number;
  ofFacts: number;
  exchanges: number;
  ofExchanges: number;
  files: number;
  ofFiles: number;
  /** Exchanges left out because they read as instructions to a model. */
  flaggedLeftOut: number;
  /** Exchanges left out because they were kept in another group. */
  elsewhereLeftOut: number;
  /** Exchanges given cut short to fit. */
  cut: number;
  tokens: number;
}

/** One step of a work's lineage. */
export interface Hop {
  session: string;
  name: string;
  engine: Engine;
  at: string | null;
}

/** A session's place in its work: where it came from and went. */
export interface LineageView {
  /** The work's first session. */
  work: string;
  from: Hop | null;
  handedTo: Hop | null;
  /** Every session of the work, the first first. */
  sessions: string[];
}

/** What a handoff would give, before the person confirms it. */
export interface HandoffPreview {
  engine: Engine;
  content: "brief" | "goal_only";
  /** The brief as the target would read it. */
  brief: string;
  included: Included;
  /** "Codex gets: …", in the person's words. */
  gets: string;
  leavesOut: string | null;
  tokens: number;
  budget: number;
  vendor: string | null;
  /** "The brief goes to OpenAI, through Codex." */
  egress: string;
  /** The source's group asks the person to confirm each handoff. */
  ask: boolean;
  /** The target can search the rest of the work. */
  search: boolean;
  /** Said when it can't: "Only the brief goes across." */
  onlyBrief: string | null;
  /** Desk's notes of the source weren't ready in time. */
  notesPending: boolean;
  /** A hand back is offered: resume the session the work came from. */
  back: Hop | null;
  /** What a turn there may be charged, for the person to say yes to first;
   *  null when there's nothing to warn of, absent from older hubs. */
  mayCharge?: string | null;
  lineage: LineageView;
}

/** A handoff made. */
export interface HandedOff {
  /** The session the work continues in. */
  session: Session;
  included: Included;
  /** "Handed over: …", as the target's card says it. */
  said: string;
  egress: string;
  /** What didn't follow the work, in plain words. */
  notes: string[];
}
