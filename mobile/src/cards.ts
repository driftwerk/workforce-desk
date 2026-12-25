import { leavesCards } from "../../src/chat/cards";
import type { ChatMessage } from "../../src/chat/types";

/** What stands under a message that asks something of the person: the `item`
 *  of their list it asks, or where else its buttons are. */
export type CardOf = { item: string } | "needs" | "computer";

/** How long the computer goes on listing what was settled. */
const LISTED_MS = 24 * 60 * 60_000;

const itemOf = ({ desk, pointer }: ChatMessage): string | undefined => (desk?.item && desk.item.kind !== "move" ? desk.item.itemId : pointer?.itemId);

const elsewhere = (m: ChatMessage): "needs" | "computer" | null => {
  const { desk } = m;
  if (
    leavesCards(m) ||
    m.talk ||
    m.slackDraft ||
    desk?.item ||
    desk?.plan ||
    desk?.directives ||
    desk?.away?.parked?.length ||
    desk?.suggestions?.some((s) => s.state === "open") ||
    desk?.decisions?.some((d) => d.undo && !d.undone)
  )
    return "computer";
  const waits = [desk?.approvals, desk?.questions, desk?.needsList, desk?.update?.needsYou, desk?.update?.waiting];
  return m.requestId || m.batch || waits.some((w) => w?.length) ? "needs" : null;
};

/** What stands under each of `messages`, by id: an item under the last that
 *  asks it, and where else to go only at the end, not under all that was
 *  ever asked. */
export const cardsIn = (messages: readonly ChatMessage[]): ReadonlyMap<string, CardOf> => {
  const theirs = messages.filter((m) => m.role !== "user");
  const items = new Map(theirs.flatMap((m) => (itemOf(m) ? [[itemOf(m)!, m.id] as const] : [])));
  const cards = new Map<string, CardOf>([...items].map(([item, id]) => [id, { item }]));
  const last = theirs.at(-1);
  const where = last && !cards.has(last.id) ? elsewhere(last) : null;
  return where ? cards.set(last!.id, where) : cards;
};

/** Whether the computer would still list what a message of `at` asks, had it
 *  ever been in the person's list. */
export const wouldBeListed = (at: string, now = Date.now()): boolean => now - Date.parse(at) < LISTED_MS;
