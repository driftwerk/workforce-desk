/** What a typed address that isn't one says. */
export const NOT_AN_ADDRESS = "That isn’t a workspace address. Type one like workforce.example.com.";

/** A typed workspace address as Desk keeps it: a bare host (`acme.io`), a
 *  full address or a link pasted from the workspace (its path dropped) all
 *  become `https://host[:port]`; `http` only as typed. Anything else is
 *  refused in plain words, never the browser's own ("Invalid URL"). */
export const normaliseHubUrl = (raw: string): string => {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed || /\s/.test(trimmed)) throw new Error(NOT_AN_ADDRESS);
  const withScheme = /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    throw new Error(NOT_AN_ADDRESS);
  }
  // A host with a dot (or localhost, or an address): `acme` alone is a typo.
  const host = u.hostname;
  const named = host === "localhost" || host.includes(".") || host.startsWith("[");
  if ((u.protocol !== "https:" && u.protocol !== "http:") || !named) throw new Error(NOT_AN_ADDRESS);
  return `${u.protocol}//${u.host}`;
};

/** Whether two addresses are the same workspace's. */
export const samePlace = (a: string, b: string): boolean => {
  try {
    return normaliseHubUrl(a) === normaliseHubUrl(b);
  } catch {
    return a === b;
  }
};

/** The words a hub's address often starts with, which say nothing of whose
 *  it is. */
const GENERIC = new Set(["www", "workforce", "hub", "app", "desk", "api", "gateway", "agents", "ai"]);

/** Second-level labels that, under a two-letter country code, are part of
 *  the public suffix (`acme.co.uk`): never a name. As the hub's. */
const SECOND_LEVEL = new Set(["co", "com", "net", "org", "gov", "ac", "edu", "ltd", "plc", "ne", "or", "gen"]);

/** The longest name a workspace is shown or kept by; longer is cut. */
export const NAME_MAX = 60;

/** `v` as a workspace's name: trimmed, cut to `NAME_MAX`; null when empty
 *  or not text. Whatever a hub says of itself goes through this. */
export const capName = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const t = [...v.trim()].slice(0, NAME_MAX).join("").trim();
  return t || null;
};

/** What a workspace at `url` is called when it doesn't say (an older hub):
 *  the first part of its address that says whose it is —
 *  `workforce.example.com` → "Example". As the hub names itself
 *  (`name_of_host` in its gateway): the two give the same name. */
export const nameOfHost = (url: string): string => {
  let host: string;
  try {
    host = new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`).hostname;
  } catch {
    return url;
  }
  const labels = host.split(".").filter(Boolean);
  if (labels.length < 2 || labels.every((l) => /^\d+$/.test(l)) || host.startsWith("[")) return capName(host) ?? host;
  const n = labels.length;
  const suffix = n >= 3 && labels[n - 1]!.length === 2 && SECOND_LEVEL.has(labels[n - 2]!.toLowerCase()) ? 2 : 1;
  const named = labels.slice(0, n - suffix).find((l) => !GENERIC.has(l.toLowerCase()));
  return capName(named ? named[0]!.toUpperCase() + named.slice(1) : host) ?? host;
};
