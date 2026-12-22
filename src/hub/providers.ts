/** What an agent on this computer can think with, as the hub's
 *  `GET /api/desk/providers` lists it. */

export type ProviderGroup = "plan" | "key" | "local";

export interface ProviderField {
  name: string;
  label: string;
  secret: boolean;
  placeholder?: string;
  required?: boolean;
  /** A whole file's worth, like a service-account key. */
  multiline?: boolean;
  /** What the field starts with (the `default` AWS profile). */
  initial?: string;
}

/** One of the ways a provider connects, when it has more than one (keys,
 *  or an AWS profile): only the chosen way's fields are sent. */
export interface ProviderWay {
  id: string;
  label: string;
  fields: ProviderField[];
  hint?: string;
}

export interface ProviderConnect {
  /** `login`: the plan's own one-click sign-in; `fields`: keys or an
   *  address; `probe`: Desk looks for it (an address can be given). */
  kind: "login" | "fields" | "probe";
  fields: ProviderField[];
  hint?: string;
  /** The ways to choose between; absent with one. */
  ways?: ProviderWay[];
}

export interface ProviderModel {
  id: string;
  name: string;
  description: string;
  default: boolean;
  /** What the agent's config names as its provider to run this model
   *  (`bedrock:anthropic`); the entry's id when absent. */
  provider?: string;
  /** This model's own efforts, over the provider's; empty: it has none. */
  efforts?: string[];
  /** This model's own default effort, over the provider's. */
  defaultEffort?: string | null;
  /** How the plan words this model's faster tier ("2x speed, increased
   *  usage"), when it has one an agent can ask for; absent when it hasn't,
   *  or the hub couldn't ask the plan. */
  fast?: string;
}

export interface Provider {
  id: string;
  name: string;
  group: ProviderGroup;
  description: string;
  connected: boolean;
  connect: ProviderConnect;
  models: ProviderModel[];
  /** Empty: the provider has no effort setting. */
  efforts: string[];
  defaultEffort?: string | null;
  /** For a plan: which login the agents' calls on it run on now. */
  serving?: ProviderServing;
}

/** Which login a plan's calls for the agents run on now: its own sign-in,
 *  else the next of the person's accounts in Engines with room. */
export interface ProviderServing {
  /** The person's account serving now, when it isn't the plan's own sign-in. */
  on?: string | null;
  /** The plan's own sign-in is at its limit until then. */
  ownFullUntil?: string | null;
  /** No login of the plan can serve until then: each is at its limit, or
   *  one with room couldn't be read just now. */
  noneUntil?: string | null;
}

/** What the plan's row says of `serving`, in the person's words; null when
 *  its own sign-in serves as usual. */
export const servingWords = (serving: ProviderServing | undefined, when: (iso: string) => string): string | null => {
  if (!serving) return null;
  if (serving.noneUntil) return `no login of it can take calls until ${when(serving.noneUntil)}`;
  const full = serving.ownFullUntil ? `its sign-in is at its limit until ${when(serving.ownFullUntil)}` : null;
  const on = serving.on ? `running on ${serving.on}` : null;
  return [full, on].filter(Boolean).join(", so ") || null;
};

export const GROUPS: { id: ProviderGroup; label: string }[] = [
  { id: "plan", label: "Your plans" },
  { id: "key", label: "API keys" },
  { id: "local", label: "On this computer" },
];

export const EFFORTS: Record<string, { name: string; short: string; long: string }> = {
  low: { name: "Low", short: "quickest, least thinking", long: "Answers quickly with the least thinking." },
  medium: { name: "Medium", short: "balanced speed and depth", long: "Balanced speed and depth." },
  high: { name: "High", short: "thinks longer on hard problems", long: "Thinks longer before answering hard problems." },
  xhigh: { name: "X-High", short: "extended reasoning", long: "Extended reasoning for the hardest problems." },
  max: {
    name: "Max",
    short: "thinks as long as it needs",
    long: "Thinks as long as it needs. Slowest, and uses your plan fastest.",
  },
};

export const effortName = (e: string): string => EFFORTS[e]?.name ?? e;

/** How `model`'s faster tier is worded, when it has one. */
export const fastOf = (p: Provider | undefined, model: string | undefined): string | undefined =>
  model === undefined ? undefined : p?.models.find((m) => m.id === model)?.fast;

/** The line under an agent's Fast mode switch: the plan's own words for
 *  its faster tier, that the plan may not give it to an agent (its calls
 *  aren't Codex's), and, where the words say so, that it uses the plan's
 *  limits sooner. */
export const fastLine = (fast: string): string => {
  const said = fast.replace(/\.$/, "");
  return /usage|limit|credit/i.test(fast)
    ? `Asks for Fast (${said}); the plan may not give it, and where it does, it uses up your plan’s limits sooner.`
    : `Asks for Fast (${said}); the plan may not give it.`;
};

/** The one-liner under the effort control, saying so when it's the
 *  default for that model. */
export const effortLine = (p: Provider, e: string, model?: string): string =>
  `${EFFORTS[e]?.long ?? ""}${e === defaultEffort(p, model) ? " The default." : ""}`.trim();

/** The plan sign-in each plan provider uses (`src-tauri/src/logins`). */
export const PLAN_OF: Record<string, "claude" | "chatgpt"> = { "claude-code": "claude", chatgpt: "chatgpt" };

export const defaultModel = (p: Provider): ProviderModel | undefined => p.models.find((m) => m.default) ?? p.models[0];

const modelEntry = (p: Provider, model: string | undefined): ProviderModel | undefined =>
  model === undefined ? undefined : p.models.find((m) => m.id === model);

/** The efforts `model` offers: its own where it says, else the provider's.
 *  Empty: no effort setting. */
export const effortsFor = (p: Provider, model?: string): string[] => modelEntry(p, model)?.efforts ?? p.efforts;

/** The effort `model` runs at when none is chosen: its own default, else
 *  the provider's, else its first; none where it has no efforts. */
export const defaultEffort = (p: Provider, model?: string): string | undefined => {
  const efforts = effortsFor(p, model);
  const own = modelEntry(p, model)?.defaultEffort;
  return [own, p.defaultEffort].find((e): e is string => !!e && efforts.includes(e)) ?? efforts[0];
};
