import { memo, useEffect, useState } from "react";
import type { WorkChannel } from "../chat/channels";
import { readConversation } from "../chat/history";
import { useChat } from "../chat/store";
import { threadChannel, threadKey } from "../chat/thread";
import { agentKey, type ChatMessage, type HubAccount } from "../chat/types";
import { clock } from "../floor/time";
import type { MentionedItem } from "../hub/types";
import { Answers } from "./Answers";
import { CardsOn } from "./cards";
import { usePicked } from "./picked";
import { pointerOf, titleOf } from "./workList";

// What a boss's main DM shows of its work channels (DW-927 §6, §9.4): a
// line pointing to what one said or asks, your words moved to one, and the
// card offering to move them there.

/** The work channel of `conversation` and the DM it is of, where a Work
 *  list has it. */
const useChannelOf = (conversation: string): { base: string; c: WorkChannel } | undefined => {
  const base = useChat((s) => Object.keys(s.channels).find((b) => s.channels[b]!.some((x) => x.conversation === conversation)));
  const c = useChat((s) => (base ? s.channels[base]?.find((x) => x.conversation === conversation) : undefined));
  return base && c ? { base, c } : undefined;
};

/** Open: boss `base`'s channel on `anchor`, where this is drawn. */
function OpenOf({ base, anchor, label }: { base: string; anchor: string; label: string }) {
  const [, open] = usePicked(base);
  return (
    <button type="button" className="link small ptr-open" onClick={() => open(anchor)}>
      {label}
    </button>
  );
}

/** Open, where the channel is listed. */
function OpenIt({ found, label = "Open" }: { found: { base: string; c: WorkChannel } | undefined; label?: string }) {
  return found ? <OpenOf base={found.base} anchor={found.c.anchor} label={label} /> : null;
}

/** The card `itemId` among `messages`, where one carries it. */
const cardAmong = (messages: readonly { desk?: { item?: MentionedItem } }[] | undefined, itemId: string): MentionedItem | null =>
  messages?.map((m) => m.desk?.item).find((i): i is MentionedItem => i?.itemId === itemId) ?? null;

/** The cards channels asked on, by item id, as read from their threads:
 *  one not there stays not there, its pointer written after it. */
const asked = new Map<string, Promise<MentionedItem | null>>();

/** The card `itemId` that boss `agentId` on `hub` asked on in the thread
 *  on `anchor`, among its newest messages; null where it isn't there. */
export const cardIn = (hub: HubAccount, agentId: string, anchor: string, itemId: string): Promise<MentionedItem | null> => {
  const known = asked.get(itemId);
  if (known) return known;
  const reading = readConversation(hub, agentId, { channel: threadChannel(anchor) }).then((page) => cardAmong(page?.messages, itemId));
  asked.set(itemId, reading);
  reading.catch(() => asked.delete(itemId));
  return reading;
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

/** Main's line pointing to what a channel said or asks: one that asks on
 *  a card carries its buttons, answered on the boss's hub. */
export const PointerRow = memo(function PointerRow({ message }: { message: ChatMessage }) {
  const found = useChannelOf(message.pointer!.conversation);
  const card = useCardOf(found, message.pointer!.itemId);
  const { name, what, needs } = pointerOf(message.content, found?.c.title);
  return (
    <div className={`ptr${needs ? " ptr-needs" : ""}`} data-message-id={message.id}>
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
      <OpenIt found={found} label={needs ? "Open channel" : "Open"} />
      {card && (
        <div className="ptr-answers">
          <CardsOn.Provider value={card.hubId}>
            <Answers
              id={card.item.itemId}
              label={card.item.question?.trim() || what}
              options={card.item.options ?? []}
              recommendation={card.item.recommendation}
              parked={card.item.parked}
            />
          </CardsOn.Provider>
        </div>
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
