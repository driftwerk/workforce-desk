import { memo } from "react";
import type { WorkChannel } from "../chat/channels";
import { useChat } from "../chat/store";
import type { ChatMessage } from "../chat/types";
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

/** Main's line pointing to what a channel said or asks. */
export const PointerRow = memo(function PointerRow({ message }: { message: ChatMessage }) {
  const found = useChannelOf(message.pointer!.conversation);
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
