import { leavesCards } from "../../src/chat/cards";
import type { ChatMessage } from "../../src/chat/types";

/** What stands under a message that asks something of the person: the `item`
 *  of their list it asks, or where else its buttons are. */
export type CardOf = { item: string } | "needs" | "computer";

/** How long the computer goes on listing what was settled. */
const LISTED_MS = 24 * 60 * 60_000;

const itemOf = ({ desk, pointer }: ChatMessage): string | undefined => (desk?.item && desk.item.kind !== "move" ? desk.item.itemId : pointer?.itemId);

/** Whether `m` carries a card of its own to be settled at the computer. */
const isDecided = (m: ChatMessage): boolean => {
  const { desk } = m;
  return !!(leavesCards(m) || m.talk || m.slackDraft || desk?.item || desk?.plan || desk?.directives || desk?.suggestions?.some((s) => s.state === "open"));
};

const elsewhere = (m: ChatMessage): "needs" | "computer" | null => {
  const { desk } = m;
  if (isDecided(m) || desk?.away?.parked?.length || desk?.decisions?.some((d) => d.undo && !d.undone)) return "computer";
  const waits = [desk?.approvals, desk?.questions, desk?.needsList, desk?.update?.needsYou, desk?.update?.waiting];
  return m.requestId || m.batch || waits.some((w) => w?.length) ? "needs" : null;
};

/** What stands under each of `messages`, by id: an item under the last that
 *  asks it. Where else to go stands under what has no words, each card since
 *  the person's last words, and else only the last that says so, while it's
 *  recent. */
export const cardsIn = (messages: readonly ChatMessage[], now = Date.now()): ReadonlyMap<string, CardOf> => {
  const theirs = messages.filter((m) => m.role !== "user");
  const items = new Map(theirs.flatMap((m) => (itemOf(m) ? [[itemOf(m)!, m.id] as const] : [])));
  const answered = new Set(messages.slice(0, messages.findLastIndex((m) => m.role === "user") + 1));
  const others = theirs.flatMap((m) => {
    const where = itemOf(m) ? null : elsewhere(m);
    return where ? [{ m, where }] : [];
  });
  const lasts = (["needs", "computer"] as const).map((where) => others.findLast((o) => o.where === where)?.m);
  const shown = others.filter(({ m }) => !m.content.trim() || (isDecided(m) && !answered.has(m)) || (lasts.includes(m) && wouldBeListed(m.at, now)));
  return new Map<string, CardOf>([...shown.map(({ m, where }) => [m.id, where] as const), ...[...items].map(([item, id]) => [id, { item }] as const)]);
};

/** `cards` of a workspace: none can be answered from this phone. */
export const answeredElsewhere = (cards: ReadonlyMap<string, CardOf>): ReadonlyMap<string, CardOf> => new Map([...cards.keys()].map((id) => [id, "computer"]));

/** Whether the computer would still list what a message of `at` asks, had it
 *  ever been in the person's list. */
export const wouldBeListed = (at: string, now = Date.now()): boolean => now - Date.parse(at) < LISTED_MS;
