import type { ComponentType } from "react";
import { create } from "zustand";
import { useSyncHubs, type SyncChoice } from "../board/syncStore";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import type { Minted } from "../hub/boardSync";
import { HubError } from "../hub/client";
import { useUi } from "../shell/ui";
import { deskKeyKept, turnOf } from "./keyRecord";
import { TALKS_FEATURE, talksOf, type Choice, type Talk, type TalkMessage, type TalkSettings, type TalkView } from "./api";
import { KEY_BY_HAND, KEY_ELSEWHERE, KEY_NOT_ALLOWED, KEY_NOT_MADE, KEY_OTHER_ADDRESS, KEY_REFUSED_AGAIN, NOT_LINKED_THERE, makesNoKey, namesOf, pairedFor, passes, settled, type NotTaken } from "./words";

// Your talks between agents, as this computer follows them: each hub's
// list, read again whenever its link says your talks changed (and when it
// opens), and the whole of each talk on screen, read with it. Nothing is
// kept here but what the hubs said: every answer is theirs.

/** A talk, by its hub. */
export interface TalkRef {
  hubId: string;
  id: string;
}

/** A talk on screen: as its hub read it, with every message. */
export interface Thread {
  talk: Talk;
  messages: TalkMessage[];
}

interface TalksState {
  /** Each hub's talks, newest first. */
  lists: Record<string, TalkView[]>;
  /** The talks on screen, by `talkKey`. */
  threads: Record<string, Thread>;
  /** Each hub's talk settings, once read. */
  settings: Record<string, TalkSettings>;
  /** Why the latest answer allowing a request wasn't taken, by `talkKey`. */
  notTaken: Record<string, NotTaken>;
  /** The talk open in full beside the chat. */
  open: TalkRef | null;
}

export const useTalks = create<TalksState>(() => ({ lists: {}, threads: {}, settings: {}, notTaken: {}, open: null }));

export const talkKey = (r: TalkRef): string => `${r.hubId}/${r.id}`;

const hubOf = (hubId: string): HubAccount | undefined => useChat.getState().hubs.find((h) => h.id === hubId);

/** Whether `hubId` keeps talks. */
export const keepsTalks = (hubFeatures: Record<string, ReadonlySet<string>>, hubId: string): boolean => !!hubFeatures[hubId]?.has(TALKS_FEATURE);

/** How many cards and views show each talk: read with its hub's list while
 *  any does. */
const watched = new Map<string, number>();
/** The latest read of each talk, so an older answer never replaces it. */
const latest = new Map<string, number>();

async function readThread(ref: TalkRef): Promise<void> {
  const hub = hubOf(ref.hubId);
  if (!hub) return;
  const key = talkKey(ref);
  const nth = (latest.get(key) ?? 0) + 1;
  latest.set(key, nth);
  try {
    const thread = await talksOf(hub).read(ref.id);
    if (latest.get(key) === nth) useTalks.setState((s) => ({ threads: { ...s.threads, [key]: thread } }));
  } catch (e) {
    console.warn(`couldn’t read a talk between agents on ${hub.label}:`, e);
  }
}

/** Follows talk `ref` while it is on screen: read now, and with its hub's
 *  list until it can't change. The returned function lets it go. */
export function watchTalk(ref: TalkRef): () => void {
  const key = talkKey(ref);
  watched.set(key, (watched.get(key) ?? 0) + 1);
  if (watched.get(key) === 1 && !useTalks.getState().threads[key]) void readThread(ref);
  return () => {
    const n = (watched.get(key) ?? 1) - 1;
    if (n > 0) watched.set(key, n);
    else watched.delete(key);
  };
}

/** `hub` says your talks changed: its list, its settings and the talks on
 *  screen that can still change are read again. */
export async function talksMoved(hub: HubAccount): Promise<void> {
  if (!keepsTalks(useChat.getState().hubFeatures, hub.id)) return;
  if (hub.local && useSyncHubs.getState().hubs === null) void useSyncHubs.getState().load();
  const api = talksOf(hub);
  const { threads } = useTalks.getState();
  const again = [...watched.keys()]
    .filter((key) => key.startsWith(`${hub.id}/`) && !(threads[key] && settled(threads[key].talk.state)))
    .map((key) => readThread({ hubId: hub.id, id: key.slice(hub.id.length + 1) }));
  const [lists, settings] = await Promise.allSettled([api.list(), api.settings()]);
  if (lists.status === "fulfilled") useTalks.setState((s) => ({ lists: { ...s.lists, [hub.id]: lists.value } }));
  else console.warn(`couldn’t read your talks between agents on ${hub.label}:`, lists.reason);
  if (settings.status === "fulfilled") useTalks.setState((s) => ({ settings: { ...s.settings, [hub.id]: settings.value } }));
  await Promise.all(again);
}

/** `talk`, as its hub answered a change of it, put in place at once. */
function kept(hubId: string, talk: Talk): void {
  const key = talkKey({ hubId, id: talk.id });
  useTalks.setState((s) => ({
    lists: { ...s.lists, [hubId]: (s.lists[hubId] ?? []).map((t) => (t.id === talk.id ? { ...t, ...talk } : t)) },
    threads: s.threads[key] ? { ...s.threads, [key]: { ...s.threads[key], talk } } : s.threads,
  }));
}

const needHub = (hubId: string): HubAccount => {
  const hub = hubOf(hubId);
  if (!hub) throw new Error("That workspace isn’t paired any more.");
  return hub;
};

/** The talk `ref` as Desk last read it. */
const known = (ref: TalkRef): Talk | undefined => useTalks.getState().threads[talkKey(ref)]?.talk ?? useTalks.getState().lists[ref.hubId]?.find((t) => t.id === ref.id);

const NOT_LINKED = "hub_not_linked";

/** Why a link couldn't be made, as the card says it. */
class NoKey extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

/** Why the talk can't be, when `e` says so: the hub's one refusal of an
 *  answer that comes with a reason, or a key Desk couldn't make. */
const notTakenOf = (e: unknown): NotTaken | null =>
  e instanceof NoKey ? { reason: e.reason, said: "" } : e instanceof HubError && e.status === 409 && e.reason ? { reason: e.reason, said: e.message } : null;

const notLinked = (e: unknown): boolean => e instanceof HubError && e.status === 409 && e.message === NOT_LINKED;

const keyRefused = (e: unknown): boolean => notTakenOf(e)?.reason === "key_refused";

/** The hub's codes for a talk or grant, in words. */
const REFUSED: Record<string, string> = {
  [NOT_LINKED]: "Desk couldn’t link that workspace just now. Try again.",
  unknown: "That isn’t there any more.",
  no_talks: "This workspace’s hub doesn’t keep talks between agents.",
};

/** `e` as you read it: a hub's code in words, anything else as it is. */
export const inWords = (e: unknown): unknown => (e instanceof HubError && REFUSED[e.message] ? new Error(REFUSED[e.message]) : e);

/** Whether `e` says the talk had already moved on (stopped, ended or
 *  answered elsewhere): it is read again, not refused. */
const movedOn = (e: unknown): boolean => e instanceof HubError && e.status === 409 && e.message === "settled";

/** Runs `change` on `hub`'s talks: one that had moved on reads them again
 *  instead, and a refusal is thrown in words. */
async function changing(hub: HubAccount, change: () => Promise<void>): Promise<void> {
  try {
    await change();
  } catch (e) {
    if (movedOn(e)) return void (await talksMoved(hub));
    throw inWords(e);
  }
}

/** How this window makes a token on a paired hub for this computer's hub:
 *  the main window's alone, so a grid's window never mints. */
export type Mint = (remote: string, local: string, id: string, name: string) => Promise<Minted>;
let mint: Mint | null = null;

/** Where the person gives a hub a key: the main window's alone too, as its
 *  dialog may mint one. `pasted`: Desk's own was refused, so none is made. */
export type KeyDialog = ComponentType<{ choice: SyncChoice; why: string; word: "key"; again: boolean; pasted: boolean; onKept: () => void; onClose: () => void }>;
let keyDialog: KeyDialog | null = null;
export const keyDialogHere = (): KeyDialog | null => keyDialog;

/** The main window says how it mints and asks for a key, as it opens. */
export const linkWith = (m: Mint, dialog: KeyDialog): void => {
  mint = m;
  keyDialog = dialog;
};

const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/** The links being made, by the linked hub's id: two answers at once wait
 *  on one key, as making another revokes it. */
const linking = new Map<string, Promise<void>>();
/** How many links were made to each: an answer refused with an older key
 *  than the one there now is given again with that one. */
const linkedTimes = new Map<string, number>();
const timesLinked = (id: string): number => linkedTimes.get(id) ?? 0;

/** Keys being replaced after a sign-in (`./keys.ts`), or pasted, by the
 *  linked hub's id: an answer of yours waits for it, then uses that key. */
const mending = new Map<string, Promise<void>>();

/** Runs `change` of the key kept for the link to hub `id`, alone: after any
 *  other under way and any link being made to it, and before any made later.
 *  True from it: there is another key now. */
export function changeKey(id: string, change: () => Promise<boolean>): Promise<void> {
  const before = mending.get(id);
  const run: Promise<void> = (async () => {
    await before?.catch(() => undefined);
    await linking.get(id)?.catch(() => undefined);
    if (await change()) linkedTimes.set(id, timesLinked(id) + 1);
  })().finally(() => {
    if (mending.get(id) === run) mending.delete(id);
  });
  mending.set(id, run);
  return run;
}

/** `changeKey` with what makes keys: nothing in a window that makes none. */
export function mendAlone(id: string, mend: (mint: Mint) => Promise<boolean>): Promise<void> {
  if (!mint) return Promise.resolve();
  const make = mint;
  return changeKey(id, () => mend(make));
}

/** What the native side says when it can't reach a workspace, before
 *  anything else (`Failure::Unreachable` in src-tauri/src/paired.rs). */
const NOT_REACHED = /^Couldn['’]t reach the workspace\b/;

/** Links the hub `talk`'s other agent is on to this computer's hub `local`,
 *  through the hub Desk is paired to there, as board sync links one. A link
 *  already kept is never pointed at another address: a paired hub's id is
 *  cut to name it, so two may share one. */
async function linkFor(local: HubAccount, talk: Talk): Promise<void> {
  const { hubs, roster } = useChat.getState();
  const there = pairedFor(talk.hub, hubs);
  const n = namesOf(talk, local.id, roster, hubs, useSyncHubs.getState().hubs);
  if (!there) throw new Error(`Desk isn’t paired with ${n.hub}, so ${n.agent} can’t reach ${n.peer} there.`);
  if (!mint) throw new Error(`Allow this from Desk’s main window: ${n.hub} is linked from there.`);
  const under = linking.get(talk.hub);
  if (under) return under;
  const making = linkThrough(mint, local, there, talk.hub).finally(() => linking.delete(talk.hub));
  linking.set(talk.hub, making);
  return making;
}

async function linkThrough(mint: Mint, local: HubAccount, there: HubAccount, id: string): Promise<void> {
  await useSyncHubs.getState().load();
  const links = useSyncHubs.getState().hubs;
  if (!links) throw new Error("Desk couldn’t read this computer’s links just now. Try again.");
  const link = links.find((h) => h.id === id);
  if (link && originOf(link.url) !== originOf(there.url)) throw new NoKey(KEY_OTHER_ADDRESS);
  const asked = turnOf(there.id);
  const minted = await mint(there.id, local.id, id, there.label).catch((e: unknown) => {
    console.warn(`couldn’t make a key on ${there.label}:`, e);
    throw new NoKey(e instanceof Error && NOT_REACHED.test(e.message) ? "unreachable" : KEY_NOT_MADE);
  });
  if (minted.kind === "notAllowed") throw new NoKey(minted.status === 403 ? KEY_NOT_ALLOWED : makesNoKey(minted.status) ? KEY_BY_HAND : KEY_NOT_MADE);
  if (minted.kind === "unavailable") throw new Error("Linking a workspace needs the Desk app.");
  void deskKeyKept(there.id, asked);
  linkedTimes.set(id, timesLinked(id) + 1);
  await useSyncHubs.getState().load();
}

/** Your answer to request `ref`: allowing links its hub first where it
 *  isn't yet, or its key no longer works. One answered elsewhere already is
 *  read again, not refused. False when the other hub takes no such talk: the
 *  request still asks, and why is kept with it. */
export async function decideTalk(ref: TalkRef, choice: Choice, until?: string): Promise<boolean> {
  const hub = needHub(ref.hubId);
  const key = talkKey(ref);
  const decide = async () => kept(hub.id, await talksOf(hub).decide(ref.id, choice, until));
  const linkedTo = known(ref)?.hub;
  const before = linkedTo ? timesLinked(linkedTo) : 0;
  forgetWhy(ref);
  try {
    await changing(hub, async () => {
      try {
        await decide();
      } catch (e) {
        const talk = known(ref);
        if (!talk || !(notLinked(e) || keyRefused(e))) throw e;
        if (!hub.local) throw new NoKey(keyRefused(e) ? KEY_ELSEWHERE : NOT_LINKED_THERE);
        await mending.get(talk.hub)?.catch(() => undefined);
        if (timesLinked(talk.hub) === before) await linkFor(hub, talk);
        await decide().catch((again: unknown) => {
          throw keyRefused(again) ? new NoKey(KEY_REFUSED_AGAIN) : again;
        });
      }
    });
  } catch (e) {
    const why = notTakenOf(e);
    if (!why) throw e;
    useTalks.setState((s) => ({ notTaken: { ...s.notTaken, [key]: why } }));
    return false;
  }
  return true;
}

/** Lets go of why request `ref` wasn't taken; `onlyPassing`: when it is
 *  something that has likely passed. */
export const forgetWhy = (ref: TalkRef, onlyPassing = false): void =>
  useTalks.setState((s) => {
    const { [talkKey(ref)]: why, ...rest } = s.notTaken;
    return !why || (onlyPassing && !passes(why)) ? s : { notTaken: rest };
  });

/** `act` on talk `ref`, its answer put in place. */
const acting = (ref: TalkRef, act: (api: ReturnType<typeof talksOf>) => Promise<Talk>): Promise<void> => {
  const hub = needHub(ref.hubId);
  return changing(hub, async () => kept(hub.id, await act(talksOf(hub))));
};

export const stopTalk = (ref: TalkRef): Promise<void> => acting(ref, (api) => api.stop(ref.id));

export const resumeTalk = (ref: TalkRef): Promise<void> => acting(ref, (api) => api.resume(ref.id));

/** You step into talk `ref` with `text`: kept as yours, then read again. */
export async function stepIn(ref: TalkRef, text: string): Promise<void> {
  const hub = needHub(ref.hubId);
  try {
    await talksOf(hub).say(ref.id, text);
  } catch (e) {
    if (!movedOn(e)) throw inWords(e);
    await talksMoved(hub);
    throw new Error("They had stopped talking, so that wasn’t sent.");
  }
  await readThread(ref);
}

/** Opens talk `ref` in full beside the chat. */
export const openTalk = (ref: TalkRef): void => {
  useUi.getState().closeSettings();
  useTalks.setState({ open: ref });
};

export const closeTalk = (): void => useTalks.setState({ open: null });

/** For a test: forget what was read and followed. */
export const resetTalks = (): void => {
  watched.clear();
  linking.clear();
  linkedTimes.clear();
  mending.clear();
  latest.clear();
  useTalks.setState({ lists: {}, threads: {}, settings: {}, notTaken: {}, open: null });
};
