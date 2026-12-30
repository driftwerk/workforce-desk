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
import { mendAlone, type Mint } from "./store";
import { KEY_BY_HAND, KEY_NOT_ALLOWED, KEY_NOT_MADE, KEY_REFUSED_AGAIN, makesNoKey } from "./words";

// The key this computer's hub keeps for each workspace it is linked to, for
// boards and for agents talking to agents there. It ends with the sign-in it
// was made under: signing in again is a new pairing, and the workspace takes
// no key made before it. So once Desk is signed in there, a kept key the
// workspace refuses is replaced, for the link it is for and no other.
//
// At most one key is made by itself for each time the person signs in, and
// none for a sign-in whose key was seen to work: one refused after that was
// ended there on purpose. That is on disk before a key is made and stays so
// whatever comes of it, so neither a restart nor a link that comes and goes
// makes another. After it, only the person has one made, from what they are
// told.

/** What Desk remembers of its key for a workspace. */
interface KeyRecord {
  /** This sign-in is owed no key: Desk has asked for one by itself since, or
   *  has seen the kept one work. */
  spent: boolean;
  /** The person has been told that it can't mend this one. */
  told: boolean;
  /** Whose account there the key is for. */
  person: string;
}

const recordKey = (hubId: string): string => `hub.key.${hubId}`;

const recordOf = (hubId: string): KeyRecord | null => {
  const r = deskState.get(recordKey(hubId)) as Partial<KeyRecord> | null | undefined;
  return r && typeof r.person === "string" ? { spent: r.spent === true, told: r.told === true, person: r.person } : null;
};

const keep = (hubId: string, r: KeyRecord): void => deskState.set(recordKey(hubId), r);

/** How often the person has signed in to each workspace in this run. */
const signIns = new Map<string, number>();

/** The person signed in to workspace `hubId` again: a key it refuses may be
 *  replaced once more. */
export const signedInAgain = (hubId: string): void => {
  signIns.set(hubId, (signIns.get(hubId) ?? 0) + 1);
  const reopen = () => {
    const was = recordOf(hubId);
    if (was) keep(hubId, { ...was, spent: false, told: false });
  };
  if (deskState.fileRead) reopen();
  else void deskState.loaded.then(reopen);
};

/** The account there isn't the one the key was for. */
export const KEY_OTHER_ACCOUNT = "key_other_account";

/** That workspace `name` takes the key no longer, why Desk didn't replace
 *  it, and what the person can do. */
export const keyWords = (why: string, name: string): string => {
  switch (why) {
    case KEY_NOT_ALLOWED:
      return `${name} no longer takes the key Desk uses for boards and agents there, and doesn’t let Desk make a new one. Ask an administrator there to allow it, or make a key there and add it here.`;
    case KEY_BY_HAND:
      return `${name} no longer takes the key Desk uses for boards and agents there, and has no way for Desk to make a new one. Make a key there and add it here.`;
    case KEY_REFUSED_AGAIN:
      return `${name} refused the new key Desk made for boards and agents there too. Whoever runs it can say why, or you can make a key there and add it here.`;
    case KEY_OTHER_ACCOUNT:
      return `${name} no longer takes the key Desk uses for boards and agents there. You’re signed in there with another account now, so Desk didn’t make a new one. Add a key to use this account.`;
    default:
      return `${name} no longer takes the key Desk uses for boards and agents there, and Desk couldn’t replace it. Add a key to try again.`;
  }
};

/** The key the person is adding, from what they were told. */
export interface KeyAsk {
  choice: SyncChoice;
  why: string;
  /** The one Desk made was refused, so it makes no other. */
  pasted: boolean;
  person: string;
}
export const useKeyAsk = create<{ ask: KeyAsk | null }>(() => ({ ask: null }));

/** The person's new key is kept: what was said of the old one is over. */
export const keyAdded = (ask: KeyAsk): void => keep(ask.choice.paired, { spent: true, told: false, person: ask.person });

/** Whether `there` is still a workspace Desk is signed in to as it was. */
const stillThere = (there: HubAccount): boolean => useChat.getState().hubs.some((h) => h.id === there.id && h.revision === there.revision);

/** Tells the person once, when nothing else is being said. */
function tell(there: HubAccount, link: SyncHub, why: string, person: string): void {
  const say = () => {
    const was = recordOf(there.id);
    if (!stillThere(there) || was?.told) return;
    keep(there.id, { spent: was?.spent ?? false, person: was?.person ?? person, told: true });
    const ask: KeyAsk = {
      choice: { paired: there.id, id: link.id, name: link.name, url: there.url, kept: link },
      why: keyWords(why, link.name),
      pasted: why === KEY_REFUSED_AGAIN,
      person,
    };
    useDesk.setState({ error: { plain: ask.why, fix: { label: "Add a key", run: () => useKeyAsk.setState({ ask }) }, what: `replacing the key for ${link.name}` } });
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
    // It took the key, and offers no such tools, or says what else is wrong.
    case "missing":
    case "refused":
    case "workspace":
      return "works";
    default:
      return "unsure";
  }
};

/** The workspace, or this computer's hub trying it there, turned the new key
 *  away (`turned_away` in the hub's desk_board_sync.rs). */
const NEW_KEY_REFUSED = /refused that token|turned that token away/;

/** Has a key made for `link`; why not, when there is none. What either hub
 *  said of it goes no further than this: it is never shown or logged. */
async function replace(mint: Mint, local: HubAccount, there: HubAccount, link: SyncHub): Promise<string | null> {
  try {
    const made = await mint(there.id, local.id, link.id, link.name);
    if (made.kind === "kept") return null;
    if (made.kind === "unavailable") return KEY_NOT_MADE;
    return made.status === 403 ? KEY_NOT_ALLOWED : makesNoKey(made.status) ? KEY_BY_HAND : KEY_NOT_MADE;
  } catch (e) {
    return e instanceof Error && NEW_KEY_REFUSED.test(e.message) ? KEY_REFUSED_AGAIN : KEY_NOT_MADE;
  }
}

/** The sign-ins whose key has been looked at in this run of Desk. */
const looked = new Set<string>();

/** Looks at the key for `there`, and replaces one it refuses. True: it did. */
async function mend(mint: Mint, local: HubAccount, there: HubAccount): Promise<boolean> {
  const signIn = `${there.id} ${there.revision}`;
  const turn = signIns.get(there.id);
  // What was read before another sign-in says nothing of the key since.
  const same = () => stillThere(there) && signIns.get(there.id) === turn;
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
    keep(there.id, { spent: true, told: false, person: was?.person ?? person });
    return false;
  }
  // Read again: one let go of meanwhile isn't made anew.
  const link = await linkTo(sync, there);
  if (!link || !same()) return false;
  looked.add(signIn);
  if (was && was.person !== person) {
    tell(there, link, KEY_OTHER_ACCOUNT, person);
    return false;
  }
  if (was?.spent) {
    tell(there, link, KEY_NOT_MADE, person);
    return false;
  }
  // On disk first, so that nothing after this makes a second: no key where
  // Desk can't tell whether it made one before, or couldn't tell later.
  const written =
    deskState.fileHeld &&
    (await deskState.setWritten(recordKey(there.id), { spent: true, told: false, person } satisfies KeyRecord).then(
      () => true,
      () => false,
    ));
  const why = written ? await replace(mint, local, there, link) : KEY_NOT_MADE;
  if (why) {
    console.warn(`couldn’t replace the key for ${link.name}: ${why}`);
    tell(there, link, why, person);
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
  signIns.clear();
  useKeyAsk.setState({ ask: null });
};
