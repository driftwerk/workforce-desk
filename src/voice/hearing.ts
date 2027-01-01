// What each agent is heard in, shared for paired phones to follow: one key
// for each agent in Desk's state, beside how it sounds. The settings stay
// what this computer goes by, and the hub's copy follows them.

import { useChat } from "../chat/store";
import { agentKey } from "../chat/types";
import { deskState } from "../restore/boot";
import type { DeskStateStore } from "../restore/store";
import { useSettings } from "../settings/store";
import type { LearnLanguage } from "./api";
import { agentEntry, LOCAL, placeOfHub } from "./choices";

const HEARING = "voice.hearing.";

interface Shared {
  more: boolean;
  learning: LearnLanguage | null;
}

const OFF: Shared = { more: false, learning: null };

/** What each entry should say: the agents heard in more than English, and off
 *  for any other that has an entry. A workspace that isn't connected is left
 *  as it is, its place not being known. */
const wanted = (store: DeskStateStore): Map<string, Shared> => {
  const { hubs } = useChat.getState();
  const { multilingual, learning } = useSettings.getState();
  const places = [LOCAL, ...hubs.map((h) => h.id)].flatMap((id) => {
    const place = placeOfHub(id, hubs);
    return place ? [`${HEARING}${place}/`] : [];
  });
  const entries = new Map<string, Shared>(
    store
      .list(HEARING)
      .filter(({ key }) => places.some((p) => key.startsWith(p)))
      .map(({ key }) => [key, OFF]),
  );
  for (const agent of multilingual) {
    const key = agentEntry(agent, hubs, HEARING);
    if (key) entries.set(key, { more: true, learning: learning[agent] ?? null });
  }
  return entries;
};

/** Keeps the hub's copy what the settings hold, once both have been read. One
 *  window does this: the main one, where these are chosen. */
export const shareHearing = (store: DeskStateStore = deskState): (() => void) => {
  let live = true;
  const share = (onlyOff = false) => {
    if (!live || !useSettings.getState().loaded || !store.fileRead || store.hubHas !== "yes") return;
    for (const [key, value] of wanted(store)) if (!onlyOff || !value.more) store.set(key, value);
  };
  void store.loaded.then(() => share());
  const stops = [
    store.onRead(() => share()),
    // Off is never left on; answering the rest could go back and forth with
    // another writer for ever.
    store.subscribe(HEARING, (_key, _value, origin) => origin === "hub" && share(true)),
    useChat.subscribe((s, before) => s.hubs !== before.hubs && share()),
    useSettings.subscribe(
      (s, before) => (s.loaded !== before.loaded || s.multilingual !== before.multilingual || s.learning !== before.learning) && share(),
    ),
  ];
  return () => {
    live = false;
    stops.forEach((stop) => stop());
  };
};

/** Forgets what this computer's agent `id`, now removed, was heard in. Out of
 *  the settings first, which would share it again. */
export const forgetHearingOf = (id: string, store: DeskStateStore = deskState): void => {
  const agent = agentKey({ hubId: LOCAL, id });
  const { multilingual, learning, set } = useSettings.getState();
  const { [agent]: _was, ...others } = learning;
  if (multilingual.includes(agent) || agent in learning) set({ multilingual: multilingual.filter((a) => a !== agent), learning: others });
  store.remove(`${HEARING}computer/${id}`);
};
