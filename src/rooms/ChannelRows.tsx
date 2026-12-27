import { memo, useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { WorkChannel } from "../chat/channels";
import { readConversation, type HubMessage } from "../chat/history";
import { useChat } from "../chat/store";
import { threadKey } from "../chat/thread";
import { agentKey, threadChannel, type ChatMessage, type HubAccount } from "../chat/types";
import { clock } from "../floor/time";
import type { MentionedItem } from "../hub/types";
import { Answers } from "./Answers";
import { CardsOn } from "./cards";
import { useSettled } from "./settled";
import { holdsAnything, isWorkChannel, titleOf } from "../threads/channels";
import { useArchivedChannels } from "../threads/oldChannels";
import { parentOpenIn, useThreads } from "../threads/store";
import { openDmThread } from "./openThread";
import { pointerOf } from "./oldRows";

// What a boss's main DM shows of its old work channels (DW-927 §6, §9.4):
// a line pointing to what one said or asks, your words moved to one, and
// the card offering to move them there; Open shows its thread in Threads.

/** The work channel of `conversation` among each boss's `children`, and
 *  the DM it is of. */
const channelIn = (children: Readonly<Record<string, readonly WorkChannel[]>>, conversation: string): { base: string; c: WorkChannel } | undefined =>
  Object.entries(children).flatMap(([base, all]) => all.filter((c) => c.conversation === conversation).map((c) => ({ base, c })))[0];

/** The work channel of `conversation` and the DM it is of, where Desk has
 *  read it: with its boss's children, or archived. */
const useChannelOf = (conversation: string): { base: string; c: WorkChannel } | undefined => {
  const listed = useChat(useShallow((s) => channelIn(s.channels, conversation)));
  const archived = useArchivedChannels(useShallow((s) => channelIn(s, conversation)));
  return listed ?? archived;
};

/** Open: boss `base`'s old channel on `anchor`, its thread in Threads. */
function OpenOf({ base, anchor, label }: { base: string; anchor: string; label: string }) {
  return (
    <button type="button" className="link small ptr-open" onClick={() => openDmThread(base, anchor)}>
      {label}
    </button>
  );
}

/** Open, where the channel is listed, holds anything to show and isn't
 *  the thread open already. */
function OpenIt({ found, label = "Open" }: { found: { base: string; c: WorkChannel } | undefined; label?: string }) {
  const shown = useThreads((s) => !!found && parentOpenIn(found.base)(s) === found.c.anchor);
  return found && !shown && holdsAnything(found.c) ? <OpenOf base={found.base} anchor={found.c.anchor} label={label} /> : null;
}

/** The card `itemId` among `messages`, where one carries it. */
const cardAmong = (messages: readonly { desk?: { item?: MentionedItem } }[] | undefined, itemId: string): MentionedItem | null =>
  messages?.map((m) => m.desk?.item).find((i): i is MentionedItem => i?.itemId === itemId) ?? null;

/** The most cards kept: the oldest go first, long since off the screen. */
const KEPT = 500;

/** The cards channels asked on, by item id, as read from their threads:
 *  one not there stays not there, its pointer written after it. */
const asked = new Map<string, Promise<MentionedItem | null>>();
/** Each thread's read under way, by its key: one read for every card
 *  asked of it meanwhile. */
const reading = new Map<string, Promise<readonly HubMessage[]>>();

const keep = (itemId: string, card: Promise<MentionedItem | null>) => {
  asked.set(itemId, card);
  for (const old of asked.keys()) {
    if (asked.size <= KEPT) break;
    asked.delete(old);
  }
};

/** The card `itemId` that boss `agentId` on `hub` asked on in the thread
 *  on `anchor`, among its newest messages; null where it isn't there. The
 *  thread's other cards are kept as it is read. */
const cardIn = (hub: HubAccount, agentId: string, anchor: string, itemId: string): Promise<MentionedItem | null> => {
  const known = asked.get(itemId);
  if (known) return known;
  const thread = threadKey(agentKey({ hubId: hub.id, id: agentId }), anchor);
  let page = reading.get(thread);
  if (!page) {
    page = readConversation(hub, agentId, { channel: threadChannel(anchor) })
      .then((read) => read?.messages ?? [])
      .finally(() => reading.delete(thread));
    reading.set(thread, page);
    page.then(
      (messages) => {
        for (const m of messages) if (m.desk?.item?.itemId && !asked.has(m.desk.item.itemId)) keep(m.desk.item.itemId, Promise.resolve(m.desk.item));
      },
      () => undefined,
    );
  }
  const card = page.then((messages) => cardAmong(messages, itemId));
  keep(itemId, card);
  card.catch(() => asked.delete(itemId));
  return card;
};

/** The card a needs-you pointer to `found`'s channel carries, `itemId`:
 *  from the channel's thread as Desk has it, else as its boss's hub does. */
function useCardOf(found: { base: string; c: WorkChannel } | undefined, itemId: string | undefined): { item: MentionedItem; hubId: string } | null {
  const agent = useChat((s) => (found ? s.roster.find((a) => agentKey(a) === found.base) : undefined));
  const hub = useChat((s) => (agent ? s.hubs.find((h) => h.id === agent.hubId) : undefined));
  const anchor = found?.c.anchor;
  const held = useChat((s) => (found && anchor && itemId ? cardAmong(s.histories[threadKey(found.base, anchor)]?.messages, itemId) : null));
  const [read, setRead] = useState<MentionedItem | null>(null);
  useEffect(() => {
    if (held || !hub || !agent || !anchor || !itemId) return;
    let current = true;
    cardIn(hub, agent.id, anchor, itemId).then(
      (card) => current && setRead(card),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [held, hub, agent, anchor, itemId]);
  const item = held ?? (read?.itemId === itemId ? read : null);
  return item && hub ? { item, hubId: hub.id } : null;
}

/** Whether `item` has buttons for main's line: answers, or a Drop. */
const answerable = (item: MentionedItem): boolean => !!item.options?.length || !!item.parked;

/** Main's line pointing to what a channel said or asks: one that asks on
 *  a card carries its buttons, answered on the boss's hub, until Desk
 *  hears it settled (the hub marks no card settled); one Desk knows
 *  nothing of asks nothing it can answer. */
export const PointerRow = memo(function PointerRow({ message }: { message: ChatMessage }) {
  const found = useChannelOf(message.pointer!.conversation);
  const itemId = message.pointer!.itemId;
  const settled = useSettled((s) => !!itemId && !!s.by[itemId]);
  const card = useCardOf(found, settled ? undefined : itemId);
  const asks = card && answerable(card.item) ? card : null;
  const { name, what, needs: asked } = pointerOf(message.content, found?.c.title);
  const needs = asked && found !== undefined;
  const open = <OpenIt found={found} label={needs && isWorkChannel(found.c) ? "Open channel" : "Open"} />;
  return (
    <div className={`ptr${needs ? " ptr-needs" : ""}${asks ? " ptr-asks" : ""}`} data-message-id={message.id}>
      <span className="ptr-hash" aria-hidden="true">
        #
      </span>
      <span className="ptr-name">{name}</span>
      <span className="ptr-what">
        {needs && <span className="ptr-label">Needs you</span>}
        {what}
      </span>
      <time className="ptr-time" dateTime={message.at}>
        {clock(message.at)}
      </time>
      {asks ? (
        <div className="ptr-acts">
          <CardsOn.Provider value={asks.hubId}>
            <Answers
              id={asks.item.itemId}
              label={asks.item.question?.trim() || what}
              options={asks.item.options ?? []}
              recommendation={asks.item.recommendation}
              parked={asks.item.parked}
            />
          </CardsOn.Provider>
          {open}
        </div>
      ) : (
        open
      )}
    </div>
  );
});

/** Your words in main, moved to a channel: a line pointing there. */
export const MovedRow = memo(function MovedRow({ message }: { message: ChatMessage }) {
  const found = useChannelOf(message.moved!);
  return (
    <div className="ptr-moved small" data-message-id={message.id}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5 12h12M13 6l6 6-6 6" />
      </svg>
      <span>{found ? `Moved to #${titleOf(found.c)}.` : message.content}</span>
      <OpenIt found={found} />
    </div>
  );
});

/** Boss `boss`'s offer to move your words to a channel: one line, its two
 *  answers, settled on `hubId`, the boss's hub, which keeps it; nothing
 *  waiting on it. */
export const MoveOffer = memo(function MoveOffer({ message, item, boss, hubId }: { message: ChatMessage; item: MentionedItem; boss: string; hubId: string | null }) {
  return (
    <div className="move-offer" data-message-id={message.id}>
      <span className="move-kicker">{boss} asks</span>
      <span className="move-q">{item.question?.trim() || message.content.trim()}</span>
      <CardsOn.Provider value={hubId}>
        <Answers id={item.itemId} label={message.content.trim()} options={item.options ?? []} offered />
      </CardsOn.Provider>
    </div>
  );
});
