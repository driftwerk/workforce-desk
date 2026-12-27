// What a boss's main DM still shows of its old work channels: main's line
// pointing to one, and the card that offered to move your words to one.

/** What a channel asks you, as main's line says it: first, or after the
 *  updates folded before it. */
const NEEDS = /^(\d+ updates · last: )?needs you: /;

/** Main's line pointing to a channel, as the hub writes it ("#Title ·
 *  what it said", "#Title · needs you: …"): the channel's name, and what it
 *  says of it, `title` its name where Desk has it. */
export const pointerOf = (text: string, title: string | undefined): { name: string; what: string; needs: boolean } => {
  const said = text.trim();
  const named = title !== undefined && said.startsWith(`#${title} · `) ? `#${title}`.length : said.startsWith("#") ? said.indexOf(" · ") : -1;
  const name = named > 0 ? said.slice(1, named) : (title ?? "");
  const rest = named > 0 ? said.slice(named + 3) : said;
  return { name, what: rest.replace(NEEDS, "$1"), needs: NEEDS.test(rest) };
};

/** The hub's two answers on its card offering to move your words to a
 *  channel. */
export const MOVE = "Move it there";
export const KEEP = "Keep here";

/** Whether `item` offers to move your words to a work channel: as the hub
 *  says, else, from a hub that doesn't, by its two answers. */
export const offersMove = (item: { kind?: string; options?: readonly (string | { label: string })[] }): boolean =>
  item.kind !== undefined
    ? item.kind === "move"
    : item.options?.length === 2 && item.options.map((o) => (typeof o === "string" ? o : o.label)).join("\n") === `${MOVE}\n${KEEP}`;
