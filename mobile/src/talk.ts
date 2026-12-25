import { create } from "zustand";
import { ENGINE_SHORT } from "../../src/engines/engines";
import { HubError, hubCall } from "../../src/hub/client";
import type { Engine } from "../../src/hub/types";
import { computerOf, hubOf, isOnline } from "./computers";
import { said } from "./errors";
import { endOf, refreshed, withEarlier, type Read } from "./pages";
import { takingTurns } from "./turns";

/** One message of a session's conversation, as the hub reads it back. */
export interface Said {
  /** The same however often it's read, and where the page before it is
   *  asked for from. */
  id: string;
  /** "person", "desk", "session", "agent" or "engine"; a newer hub may have
   *  others. */
  role: string;
  /** Empty when the engine went to work without a word. */
  text: string;
  /** None when its engine keeps no time with it. */
  at: string | null;
  /** The tools it used after it. The newest message's may still grow. */
  tools: string[];
  /** How many secrets were hidden in it. */
  hidden: number;
}

/** What was read of a session's conversation, only while the app runs. */
export interface Talk {
  /** None until it was first read. */
  read: Read<Said> | null;
  /** Why it wasn't read when last asked for. */
  failure: unknown;
}

export const NO_TALK: Talk = { read: null, failure: null };

export const useTalks = create<{ talks: Record<string, Talk> }>(() => ({ talks: {} }));

const PAGE = 50;
/** How many conversations are held for when the person comes back to one. */
const TALKS_HELD = 8;
/** How many pages without a message are passed over for one tap. */
const EMPTY_PAGES = 4;

export const talkKey = (computer: string, session: string): string => `${computer}/${session}`;
const talkOf = (key: string): Talk => useTalks.getState().talks[key] ?? NO_TALK;

const parts = (key: string): { computer: string; session: string } => {
  const at = key.indexOf("/");
  return { computer: key.slice(0, at), session: key.slice(at + 1) };
};

const patch = (key: string, change: Partial<Talk>): void => {
  const computer = computerOf(parts(key).computer);
  if (!computer || computer.link === "removed") return;
  useTalks.setState(({ talks }) => ({ talks: { ...talks, [key]: { ...(talks[key] ?? NO_TALK), ...change } } }));
};

const readPage = async (key: string, before: string | null, passing = EMPTY_PAGES): Promise<Read<Said>> => {
  const { computer, session } = parts(key);
  const from = computerOf(computer);
  if (!from) throw new Error("the computer is gone");
  const query = new URLSearchParams({ limit: String(PAGE), ...(before ? { before } : {}) });
  const page = await hubCall<Read<Said>>(hubOf(from), "GET", `/api/desk/sessions/${encodeURIComponent(session)}/conversation?${query}`);
  return page.messages.length === 0 && page.before && passing > 0 ? readPage(key, page.before, passing - 1) : page;
};

/** The feature of a hub that has a session's conversation to read. */
export const HAS_CONVERSATIONS = "desk.conversation";

const LASTING = ["phone_not_allowed", "no_session", "agents_turn", "secrets_not_hidden"];

/** Why a conversation of `engine` on `computer` wasn't read, and whether
 *  asking again may help. A hub refuses a phone what it doesn't have as it
 *  does what no phone may read: `has` tells the two apart. */
export const whyUnread = (e: unknown, engine: Engine, computer: string, has: boolean | null): { why: string; retry: boolean } => {
  const code = e instanceof HubError ? e.code : undefined;
  if (code === "engine_not_readable") return { why: `${ENGINE_SHORT[engine]}’s conversations can’t be read on the phone yet.`, retry: false };
  if (code === "phone_not_allowed" && has === false) return { why: `Update Desk on ${computer} to read the whole conversation here.`, retry: false };
  if (code === "transcript_gone") return { why: `This conversation is no longer on ${computer}.`, retry: false };
  return { why: said(e), retry: !code || !LASTING.includes(code) };
};

/** Reads the end of a session's conversation again. */
export const readTalk = takingTurns(async (key) => {
  if (!isOnline(parts(key).computer)) return;
  try {
    const page = await readPage(key, null);
    const was = talkOf(key).read;
    patch(key, { read: was ? refreshed(was, page) : page, failure: null });
  } catch (e) {
    patch(key, { failure: e });
  }
});

/** Reads the page before what is shown. One whose record was replaced is
 *  read again from its end. */
export const readTalkBefore = async (key: string): Promise<void> => {
  const before = talkOf(key).read?.before;
  if (!before || !isOnline(parts(key).computer)) return;
  try {
    const page = await readPage(key, before);
    const was = talkOf(key).read;
    if (was?.before === before) patch(key, { read: withEarlier(was, page), failure: null });
  } catch (e) {
    if (e instanceof HubError && e.code === "transcript_replaced") {
      patch(key, { read: null });
      return readTalk(key);
    }
    patch(key, { failure: e });
  }
};

/** Lets go of all but the end of a conversation the person has left, and of
 *  those they left longest ago. */
export const leaveTalk = (key: string): void =>
  useTalks.setState(({ talks: { [key]: left, ...rest } }) => {
    if (!left) return {};
    const others = Object.entries(rest).slice(1 - TALKS_HELD);
    return { talks: { ...Object.fromEntries(others), [key]: { ...left, read: left.read && endOf(left.read, PAGE) } } };
  });

export const forgetTalks = (computer: string): void =>
  useTalks.setState(({ talks }) => ({ talks: Object.fromEntries(Object.entries(talks).filter(([key]) => parts(key).computer !== computer)) }));
