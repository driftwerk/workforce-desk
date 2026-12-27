import type { DialogQuestion, Need, Session } from "../../src/hub/types";
import { need, says, session, tells } from "./data";
import type { Person } from "./hub";

const ID = "search-speed";

const now = (over: Partial<Session>): Partial<Session> => ({ engine: "codex", goal: "Make search feel instant", branch: ID, cliSessionId: "c", ...over });

const asks = (id: string, over: Partial<Need> = {}): Need =>
  need(id, { kind: "question", who: { kind: "session", id: ID, name: ID, engine: "codex" }, ask: "Which shops should search cover first?", answer: { kind: "reply" }, ...over });

const SHOPS = ["The UK shop", "Every shop", "Only the shops that asked for it"];
const PENDING = { id: "q1", tool: "Question", detail: "Which shops should search cover first?", since: new Date().toISOString(), options: SHOPS };

/** What a session stands at, by name, with what is written to it and what it
 *  asks. */
export const SESSIONS: Record<string, { is: Partial<Session>; person?: Partial<Person>; mayRun?: false }> = {
  idle: { is: now({}) },
  working: { is: now({ state: "working", currentTool: "Running the tests" }), person: { lines: { [ID]: [tells("a", ID, "Try it on the smallest shop first.", { waiting: "working", actions: ["send_now"] })] } } },
  stopped: { is: now({ state: "stopped", live: false }), person: { lines: { [ID]: [tells("a", ID, "Carry on from the tests.", { delivery: "held" })] } } },
  ended: { is: now({ state: "closed", live: false }) },
  mayNot: { is: now({}), mayRun: false },
  asked: { is: now({ state: "asking" }), person: { needs: [asks("question:t", { options: SHOPS })] } },
  line: { is: now({ state: "working" }), person: { needs: [asks("line:q", { options: SHOPS, chose: "The UK shop, if nobody answers" })], lines: { [ID]: [tells("q", ID, "", { from: { kind: "session", id: ID, name: ID }, to: { kind: "you", id: "you", name: "You" }, kind: "ask", details: "More" })] } } },
  terminal: {
    is: now({ state: "blocked", pending: { ...PENDING, answerable: false } }),
    person: { needs: [asks("wait:t:q1", { options: SHOPS, answer: { kind: "terminal" } })] },
  },
  held: {
    is: now({ state: "blocked", pending: { ...PENDING, answerable: true } }),
    person: { needs: [asks("wait:t:q1", { options: SHOPS, answer: { kind: "decide", at: { kind: "session", sessionId: ID, approvalId: PENDING.id } } })] },
  },
};

/** What the terminal of the session that asks there shows, whole. */
export const DIALOG: Record<string, readonly DialogQuestion[]> = {
  one: [
    {
      question: "Which shops should search cover first?",
      options: [
        { label: SHOPS[0]!, description: "The smallest, so it’s quick to look at." },
        { label: SHOPS[1]!, description: "All of them, in about a day." },
        { label: SHOPS[2]! },
      ],
      many: false,
      other: true,
    },
  ],
  several: [
    { question: "Which shops should search cover first?", options: SHOPS.slice(0, 2).map((label) => ({ label })), many: false, other: true },
    { question: "What should it find?", options: [{ label: "Products" }, { label: "Orders", description: "For the people who work there." }], many: true, other: false },
  ],
};

/** Has `person`'s session stand as `state` says. */
export const standsAt = (person: Person, state: keyof typeof SESSIONS): Person => {
  const { is, person: over } = SESSIONS[state]!;
  return {
    ...person,
    needs: [],
    talks: { ...person.talks, [ID]: [...(person.talks[ID] ?? []), says("s7", "engine", "Search answers at once now, for one shop. The others work the same way.")] },
    ...over,
    sessions: [session(ID, is), ...person.sessions.filter((s) => s.id !== ID)],
  };
};

export const SESSION = ID;
