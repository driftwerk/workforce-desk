import { keyOf, LOCAL, splitKey } from "../hub/machines";

export const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const SESSION_LINK = new RegExp(`^desk://session/(?:([^/\\s]+)/)?(${UUID})$`, "i");
const AGENT_LINK = /^desk:\/\/agent\/(?:([a-z0-9][a-z0-9-]{0,39})\/)?([^/\s]+)$/i;

/** A link to the session Desk has by `key`: `desk://session/<id>`, or
 *  `desk://session/<machine>/<id>` for another machine's. */
export const sessionLink = (key: string): string => {
  const { machine, id } = splitKey(key);
  return `desk://session/${machine === LOCAL ? "" : `${encodeURIComponent(machine)}/`}${id}`;
};

/** The key of the session a `desk:` link names (see {@link sessionLink});
 *  null for anything else. */
export const parseSessionLink = (url: string): string | null => {
  const m = SESSION_LINK.exec(url.trim());
  if (!m) return null;
  try {
    return keyOf(m[1] && decodeURIComponent(m[1]), m[2]!.toLowerCase());
  } catch {
    return null;
  }
};

/** The agent a `desk:` link names: `desk://agent/<hub>/<agent>`, or
 *  `desk://agent/<agent>` for one on this computer's hub; null for
 *  anything else. */
export const parseAgentLink = (url: string): { hub: string | null; agent: string } | null => {
  const m = AGENT_LINK.exec(url.trim());
  return m ? { hub: m[1]?.toLowerCase() ?? null, agent: m[2]! } : null;
};

/** A link hub `hubId`'s data gives, as this computer opens it: a web link
 *  as it is, an agent of that hub's named with it, and none for what only
 *  that hub's own Desk has. */
export const linkFrom = (hubId: string, url: string): string | null => {
  if (/^https?:/i.test(url.trim())) return url;
  const agent = parseAgentLink(url);
  return agent ? `desk://agent/${agent.hub ?? hubId}/${agent.agent}` : null;
};
