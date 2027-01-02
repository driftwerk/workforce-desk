import { useChat } from "../chat/store";
import { agentKey } from "../chat/types";
import { useDesk } from "../hub/store";
import { openUrl } from "../platform";
import { openTarget } from "./navigate";
import { openInMain } from "../grids/elsewhere";
import { heldKey } from "../hub/machines";
import { revealSetup } from "../chat/SetupCard";
import { openLibraryItem } from "../library/store";
import { parseAgentLink, parseSessionLink, UUID } from "./hubLinks";

// Links to a room message, within Desk: `desk://room/<room>/msg/<message>`.
// Copy link writes one; a click on one, in your messages or an agent's,
// takes you there. Nothing registers the scheme with the system.

const DESK_LINK = new RegExp(`^desk://room/(${UUID})/msg/(${UUID})$`, "i");
const TICKET_LINK = new RegExp(`^desk://ticket/(${UUID})$`, "i");
const SETUP_LINK = /^desk:\/\/setup\/([0-9a-f]{32})$/i;
const LIBRARY_LINK = new RegExp(`^desk://library/(${UUID})$`, "i");

/** The Library item a `desk:` link names (`desk://library/<item>`, as an
 *  agent outside Desk points to one); null for anything else. */
export const parseLibraryLink = (url: string): string | null => LIBRARY_LINK.exec(url.trim())?.[1]?.toLowerCase() ?? null;

/** The connection setup a `desk:` link names (the card an agent says it
 *  put up: `desk://setup/<id>`); null for anything else. */
export const parseSetupLink = (url: string): string | null => SETUP_LINK.exec(url.trim())?.[1]?.toLowerCase() ?? null;

/** A link to a board's ticket, within Desk: `desk://ticket/<ticket>`. */
export const ticketLink = (id: string): string => `desk://ticket/${id}`;

/** The ticket a `desk:` link names; null for anything else. */
export const parseTicketLink = (url: string): string | null => TICKET_LINK.exec(url.trim())?.[1]?.toLowerCase() ?? null;

export const deskLink = (at: { room: string; message: string }): string => `desk://room/${at.room}/msg/${at.message}`;

/** The room message a `desk:` link names; null for anything else. */
export const parseDeskLink = (url: string): { room: string; message: string } | null => {
  const m = DESK_LINK.exec(url.trim());
  return m ? { room: m[1]!.toLowerCase(), message: m[2]!.toLowerCase() } : null;
};

/** Opens a link: a `desk:` one in Desk, anything else as the system does. */
export const openLink = (url: string): void => {
  if (!/^desk:/i.test(url)) return openUrl(url);
  const ticket = parseTicketLink(url);
  if (ticket) return openInMain({ kind: "ticket", id: ticket });
  const item = parseLibraryLink(url);
  if (item) return void openLibraryItem(item);
  const session = parseSessionLink(url);
  if (session) {
    const key = heldKey(useDesk.getState().sessions, session);
    if (!key) return useDesk.getState().fail("That session isn’t on this computer or a machine Desk is connected to.");
    return openInMain({ kind: "session", key });
  }
  const agent = parseAgentLink(url);
  if (agent) {
    const { hubs, roster } = useChat.getState();
    const key = `${agent.hub ?? hubs.find((h) => h.local)?.id}/${agent.agent}`;
    if (!roster.some((a) => agentKey(a) === key)) return useDesk.getState().fail("That agent isn’t on any hub Desk is linked to.");
    return openTarget({ kind: "agent", key });
  }
  const setup = parseSetupLink(url);
  if (setup) {
    // Its card is in the chat that asked for it, else at the top of the
    // stage: brought into view either way.
    if (!revealSetup(setup)) useDesk.getState().fail("That setup’s card isn’t open any more. Ask the agent to show it again.");
    return;
  }
  const at = parseDeskLink(url);
  if (!at || !useDesk.getState().rooms[at.room]) {
    useDesk.getState().fail("That message isn’t in any of your rooms.");
    return;
  }
  openTarget({ kind: "room", roomId: at.room, threadId: null, messageId: at.message });
};

export type LinkPart = { kind: "text"; text: string } | { kind: "link"; text: string; url: string };

const LINK = /\b(?:https?:\/\/|desk:\/\/)[^\s<>"']+/gi;
/** Punctuation that ends a sentence rather than the link it follows. */
const TRAILING = /[.,;:!?)\]]+$/;

/** Plain text in parts: text, and the http(s) and `desk:` links in it. */
export const linkParts = (text: string): LinkPart[] => {
  const parts: LinkPart[] = [];
  let at = 0;
  for (const m of text.matchAll(LINK)) {
    const url = m[0].replace(TRAILING, "");
    const start = m.index!;
    if (start > at) parts.push({ kind: "text", text: text.slice(at, start) });
    parts.push({ kind: "link", text: url, url });
    at = start + url.length;
  }
  if (at < text.length) parts.push({ kind: "text", text: text.slice(at) });
  return parts;
};
