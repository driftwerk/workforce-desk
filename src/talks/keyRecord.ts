import { useChat } from "../chat/store";
import { HubError, hubCall } from "../hub/client";
import { deskState } from "../restore/boot";

// What Desk remembers of the key this computer's hub keeps for each
// workspace: who made it, as only a key Desk made is Desk's to replace
// without asking (`./keys.ts`), and whether it may now. Written wherever a
// key is kept. The hub says neither, so what isn't written here isn't known,
// and never guessed. No key, nor any part of one, is ever here.

export interface KeyRecord {
  /** Who made the kept key: Desk, or the person, who pasted it. Null: not
   *  known, which counts as not Desk's. */
  by: "desk" | "person" | null;
  /** Whose account there a key Desk made is for. */
  person: string | null;
  /** This sign-in is owed no key: Desk has asked for one by itself since, or
   *  has seen the kept one work. */
  spent: boolean;
  /** The person has been told that the kept one is refused. */
  told: boolean;
}

export const recordKey = (hubId: string): string => `hub.key.${hubId}`;

export const recordOf = (hubId: string): KeyRecord | null => {
  const r = deskState.get(recordKey(hubId)) as Partial<KeyRecord> | null | undefined;
  if (!r || typeof r !== "object") return null;
  const person = typeof r.person === "string" && r.person ? r.person : null;
  const by = r.by === "person" || (r.by === "desk" && person) ? r.by : null;
  return { by, person: by === "desk" ? person : null, spent: r.spent === true, told: r.told === true };
};

export const keepRecord = (hubId: string, r: KeyRecord): void => deskState.set(recordKey(hubId), r);

/** How often, in this run, the person signed in to each workspace or its
 *  key was changed: what was read before one says nothing of the key after. */
const turns = new Map<string, number>();
export const turnOf = (hubId: string): number => turns.get(hubId) ?? 0;
const nextTurn = (hubId: string): number => {
  turns.set(hubId, turnOf(hubId) + 1);
  return turnOf(hubId);
};

/** The workspaces the person's own key is being handed over for: which key
 *  is kept isn't known until the hub answers. */
const handing = new Set<string>();

/** The person signed in to workspace `hubId` again: a key it refuses may be
 *  replaced once more, if Desk made it. */
export const signedInAgain = (hubId: string): void => {
  nextTurn(hubId);
  const reopen = () => {
    const was = recordOf(hubId);
    if (was) keepRecord(hubId, { ...was, spent: false, told: false });
  };
  if (deskState.fileRead) reopen();
  else void deskState.loaded.then(reopen);
};

/** A key Desk made on workspace `hubId`, because the person asked for one,
 *  is kept. `asked`: `turnOf` it when Desk asked. Desk's to replace later
 *  only once it is known whose account it is for; one kept as the person
 *  signed in anew, or as a key of theirs is handed over, stays as it was
 *  known. */
export async function deskKeyKept(hubId: string, asked: number): Promise<void> {
  if (turnOf(hubId) !== asked || handing.has(hubId)) return;
  const turn = nextTurn(hubId);
  keepRecord(hubId, { by: null, person: null, spent: true, told: false });
  const there = useChat.getState().hubs.find((h) => h.id === hubId);
  if (!there) return;
  try {
    const { id } = await hubCall<{ id?: unknown }>(there, "GET", "/api/me");
    if (typeof id === "string" && id && turnOf(hubId) === turn) keepRecord(hubId, { by: "desk", person: id, spent: true, told: false });
  } catch {
    // Not known whose it is: the person is asked before it is replaced.
  }
}

/** Desk couldn't note on this computer that a key is no longer its own. */
export class NotNoted extends Error {}

/** Has the person's own key for workspace `hubId` kept, by `give`. Before it
 *  goes anywhere the kept one is no longer known to be Desk's, on disk too:
 *  nothing that stops Desk midway leaves theirs to be replaced as if it were.
 *  Where that can't be written it isn't handed over, and throws `NotNoted`;
 *  else it throws what `give` does. */
export async function handKeyOver(hubId: string, give: () => Promise<unknown>): Promise<void> {
  handing.add(hubId);
  try {
    if (!deskState.fileRead) await deskState.loaded;
    const turn = nextTurn(hubId);
    const was = recordOf(hubId);
    // The hub still has the key it had.
    const asItWas = () => {
      if (was && turnOf(hubId) === turn) keepRecord(hubId, was);
    };
    if (was?.by === "desk")
      await deskState.setWritten(recordKey(hubId), { ...was, by: null, person: null } satisfies KeyRecord).catch(() => {
        asItWas();
        throw new NotNoted();
      });
    try {
      await give();
    } catch (e) {
      // Tried and turned down, or not tried. Anything else may have kept it.
      if (e instanceof HubError && (e.status === 422 || e.status === 502)) asItWas();
      throw e;
    }
    nextTurn(hubId);
    keepRecord(hubId, { by: "person", person: null, spent: true, told: false });
  } finally {
    handing.delete(hubId);
  }
}

/** For a test: as a new run of Desk begins. */
export const resetTurns = (): void => {
  turns.clear();
  handing.clear();
};
