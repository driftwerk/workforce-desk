import { create } from "zustand";
import { useSyncHubs, type SyncChoice } from "../board/syncStore";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { boardSyncOf, syncHubId, type BoardSyncApi, type Checked } from "../hub/boardSync";
import { hubCall } from "../hub/client";
import { useDesk } from "../hub/store";
import type { SyncHub } from "../hub/types";
import { normaliseHubUrl } from "../hubs/address";
import { deskState } from "../restore/boot";
import { keepRecord, recordKey, recordOf, resetTurns, turnOf, type KeyRecord } from "./keyRecord";
import { mendAlone, type Mint } from "./store";
import { KEY_BY_HAND, KEY_NOT_ALLOWED, KEY_NOT_MADE, KEY_REFUSED_AGAIN, makesNoKey } from "./words";

// The key this computer's hub keeps for each workspace it is linked to, for
// boards and for agents talking to agents there. It ends with the sign-in it
// was made under: signing in again is a new pairing, and the workspace takes
// no key made before it. So once Desk is signed in there, a kept key the
// workspace refuses is looked at, for the link it is for and no other. It is
// replaced without asking when Desk's own record (`./keyRecord.ts`) says Desk
// made it, for the account signed in there now. Any other is the person's to
// replace: they are told once, with a button that has a new one made.
//
// Desk makes at most one by itself for each time the person signs in, and
// none for a sign-in whose key was seen to work: one refused after that was
// ended there on purpose. That is on disk before a key is made and stays so
// whatever comes of it, so neither a restart nor a link that comes and goes
// makes another.

// Why Desk didn't try, each its own words: it never says it failed at what it
// left alone.
/** Desk has no record of who made the key. */
export const KEY_NOT_KNOWN = "key_not_known";
/** The person made the key and added it. */
export const KEY_YOURS = "key_yours";
/** The account there isn't the one the key was for. */
export const KEY_OTHER_ACCOUNT = "key_other_account";
/** This sign-in's one replacement isn't there to use. */
export const KEY_ENDED = "key_ended";
/** Desk couldn't write down that it was about to make one. */
export const KEY_NO_RECORD = "key_no_record";
/** Desk tried, and no agent there lets the person in: another fails too
 *  until one does. */
export const KEY_NO_AGENT = "key_no_agent";

/** The reasons a key Desk makes when asked likely mends. */
const MADE_ON_ASKING: ReadonlySet<string> = new Set([KEY_NOT_KNOWN, KEY_YOURS, KEY_OTHER_ACCOUNT, KEY_ENDED, KEY_NO_RECORD, KEY_NO_AGENT, KEY_NOT_MADE]);

/** That workspace `name` takes the key no longer, why Desk didn't replace
 *  it, and what the person can do. */
export const keyWords = (why: string, name: string): string => {
  const ended = `${name} no longer takes the key Desk uses for boards and agents there`;
  switch (why) {
    case KEY_NOT_KNOWN:
      return `${ended}. Desk doesn’t know who made that key, so it hasn’t replaced it. Make a new key to carry on.`;
    case KEY_YOURS:
      return `${ended}. You added that key yourself, so Desk hasn’t replaced it. Make a new key to carry on.`;
    case KEY_OTHER_ACCOUNT:
      return `${ended}. It was made for another account than the one you’re signed in with there now, so Desk hasn’t replaced it. Make a new key to use this account.`;
    case KEY_ENDED:
      return `${ended}. Desk replaces it by itself only after you sign in there again. Make a new key to carry on.`;
    case KEY_NO_RECORD:
      return `${ended}. Desk couldn’t save a note of replacing it on this computer, so it hasn’t made a new one. Make a new key to carry on.`;
    case KEY_NO_AGENT:
      return `${ended}, and has no agent that lets you in, so a new key can’t work yet. Ask whoever runs it to let you use one, then make a new key.`;
    case KEY_NOT_ALLOWED:
      return `${ended}, and doesn’t let Desk make a new one. Ask an administrator there to allow it, or make a key there and add it here.`;
    case KEY_BY_HAND:
      return `${ended}, and has no way for Desk to make a new one. Make a key there and add it here.`;
    case KEY_REFUSED_AGAIN:
      return `${name} refused the new key Desk made for boards and agents there too. Whoever runs it can say why, or you can make a key there and add it here.`;
    default:
      return `${ended}, and Desk couldn’t replace it. Make a new key to try again.`;
  }
};

/** The key the person is adding, from what they were told. */
export interface KeyAsk {
  choice: SyncChoice;
  why: string;
  /** The one Desk made was refused, so it makes no other. */
  pasted: boolean;
}
export const useKeyAsk = create<{ ask: KeyAsk | null }>(() => ({ ask: null }));

/** Whether `there` is still a workspace Desk is signed in to as it was. */
const stillThere = (there: HubAccount): boolean => useChat.getState().hubs.some((h) => h.id === there.id && h.revision === there.revision);

/** Tells the person once, when nothing else is being said, unless they
 *  signed in again or the key was changed since `turn`. */
function tell(there: HubAccount, link: SyncHub, why: string, turn: number): void {
  const say = () => {
    const was = recordOf(there.id);
    if (!stillThere(there) || turnOf(there.id) !== turn || was?.told) return;
    keepRecord(there.id, { ...(was ?? { by: null, person: null, spent: false }), told: true });
    const ask: KeyAsk = {
      choice: { paired: there.id, id: link.id, name: link.name, url: there.url, kept: link },
      why: keyWords(why, link.name),
      pasted: why === KEY_REFUSED_AGAIN,
    };
    useDesk.setState({ error: { plain: ask.why, fix: { label: MADE_ON_ASKING.has(why) ? "Make a new key" : "Add a key", run: () => useKeyAsk.setState({ ask }) }, what: `the key for ${link.name}` } });
  };
  if (!useDesk.getState().error) return say();
  const stop = useDesk.subscribe((s) => {
    if (s.error) return;
    stop();
    say();
  });
}

const sameAddress = (a: string, b: string): boolean => {
  try {
    return normaliseHubUrl(a) === normaliseHubUrl(b);
  } catch {
    return false;
  }
};

/** The link this computer's hub keeps, with a key, to `there` at its very
 *  address: ids are cut to name links, so two workspaces may share one. */
const linkTo = async (sync: BoardSyncApi, there: HubAccount): Promise<SyncHub | null> => {
  const id = syncHubId(there.id);
  return (await sync.hubs()).find((h) => h.id === id && h.hasToken && sameAddress(h.url, there.url)) ?? null;
};

/** What a check through the link says of its key. `unsure`: the workspace
 *  wasn't reached, or this computer's hub couldn't say. */
const verdict = (r: Checked): "works" | "refused" | "unsure" => {
  if (r.ok) return "works";
  switch (r.paused?.kind) {
    case "noToken":
      return "refused";
    // It took the key, and offers no such tools there.
    case "missing":
    case "workspace":
      return "works";
    // "refused" too: it is also what a limit reached or an answer this
    // computer's hub can't use is called, which say nothing of the key.
    default:
      return "unsure";
  }
};

/** The workspace, or this computer's hub trying it there, turned the new key
 *  away (`turned_away` in the hub's desk_board_sync.rs). */
const NEW_KEY_REFUSED = /refused that token|turned that token away/;
/** It took the new key, but lets the person use no agent there, so none is
 *  kept (`no_agent_words` there). */
const NO_AGENT = /no agent that lets you in/;

/** Has a key made for `link`; why not, when there is none. What either hub
 *  said of it goes no further than this: it is never shown or logged. */
async function replace(mint: Mint, local: HubAccount, there: HubAccount, link: SyncHub): Promise<string | null> {
  try {
    const made = await mint(there.id, local.id, link.id, link.name);
    if (made.kind === "kept") return null;
    if (made.kind === "unavailable") return KEY_NOT_MADE;
    return made.status === 403 ? KEY_NOT_ALLOWED : makesNoKey(made.status) ? KEY_BY_HAND : KEY_NOT_MADE;
  } catch (e) {
    const said = e instanceof Error ? e.message : "";
    return NO_AGENT.test(said) ? KEY_NO_AGENT : NEW_KEY_REFUSED.test(said) ? KEY_REFUSED_AGAIN : KEY_NOT_MADE;
  }
}

/** The sign-ins whose key has been looked at in this run of Desk. */
const looked = new Set<string>();

/** Looks at the key for `there`, and replaces one it refuses. True: it did. */
async function mend(mint: Mint, local: HubAccount, there: HubAccount): Promise<boolean> {
  const signIn = `${there.id} ${there.revision}`;
  const turn = turnOf(there.id);
  // What was read before another sign-in, or another key, says nothing now.
  const same = () => stillThere(there) && turnOf(there.id) === turn;
  if (looked.has(signIn) || !same()) return false;
  const sync = boardSyncOf(local);
  if (!(await linkTo(sync, there))) return false;
  // Who Desk is there: no answer, and the sign-in itself doesn't work.
  const person = (await hubCall<{ id?: unknown }>(there, "GET", "/api/me")).id;
  if (typeof person !== "string" || !person) return false;
  const key = verdict(await sync.check({ system: "jira", via: { kind: "hub", hub: syncHubId(there.id) } }));
  if (key === "unsure") return false;
  if (!deskState.fileRead) await deskState.loaded;
  if (!same()) return false;
  const was = recordOf(there.id);
  if (key === "works") {
    looked.add(signIn);
    keepRecord(there.id, { ...(was ?? { by: null, person: null }), spent: true, told: false });
    return false;
  }
  // Read again: one let go of meanwhile isn't made anew.
  const link = await linkTo(sync, there);
  if (!link || !same()) return false;
  looked.add(signIn);
  const notOurs = was?.by === "person" ? KEY_YOURS : was?.by !== "desk" ? KEY_NOT_KNOWN : was.person !== person ? KEY_OTHER_ACCOUNT : was.spent ? KEY_ENDED : null;
  if (notOurs) {
    tell(there, link, notOurs, turn);
    return false;
  }
  // On disk first, so that nothing after this makes a second: no key where
  // Desk couldn't tell later that it had made one.
  const written = await deskState.setWritten(recordKey(there.id), { by: "desk", person, spent: true, told: false } satisfies KeyRecord).then(
    () => true,
    () => false,
  );
  if (!same()) return false;
  const why = written ? await replace(mint, local, there, link) : KEY_NO_RECORD;
  if (why) {
    console.warn(`couldn’t replace the key for ${link.name}: ${why}`);
    tell(there, link, why, turn);
    return false;
  }
  await useSyncHubs.getState().load();
  return true;
}

/** `hub` answers: the key kept for it is looked at, or, when it is this
 *  computer's hub, which keeps them, the key for each workspace. */
export async function keysMoved(hub: HubAccount): Promise<void> {
  const { hubs } = useChat.getState();
  const local = hubs.find((h) => h.local);
  if (!local) return;
  const theirs = (hub.local ? hubs : [hub]).filter((h) => !h.local && !h.machine);
  await Promise.all(
    theirs.map((there) =>
      // Either hub away, or older: looked at when it next answers.
      mendAlone(syncHubId(there.id), (mint) => mend(mint, local, there)).catch(() => undefined),
    ),
  );
}

/** For a test: as a new run of Desk begins. */
export const resetKeys = (): void => {
  looked.clear();
  resetTurns();
  useKeyAsk.setState({ ask: null });
};
