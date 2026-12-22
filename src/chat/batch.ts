import { clock } from "../floor/time";

/** How a value is shown: `full` is never cut (a command, whole). */
export type FieldKind = "text" | "mono" | "amount" | "date" | "tag" | "full" | "ref";

/** One labelled value of a call, as its card shows it. */
export interface ViewField {
  label: string;
  value: string;
  kind: FieldKind;
}

/** An action in words: `one` for a single call, `many` with `{n}` for how
 *  many, and the service it happens in. */
export interface ActionWords {
  one: string;
  many: string;
  service: string;
}

/** Whether what a call does can be taken back. */
export type Undo = "undoable" | "irreversible" | "payment" | "delete";

export type RequestStatus = "pending" | "approved" | "denied" | "expired";

/** One request on a card, pending or resolved. */
export interface BatchRequest {
  request_id: string;
  status: RequestStatus;
  fields: ViewField[];
  reason: string;
  created_at: string;
  resolved_by: string | null;
  resolved_at: string | null;
}

/** A batch's card as its hub reads it for you. */
export interface BatchView {
  agent: { id: string; name: string };
  action: ActionWords;
  connection: string | null;
  undo: Undo;
  /** Where its requests came from, in words ("the scheduled job “Daily books”"). */
  from: string | null;
  columns: string[];
  requests: BatchRequest[];
  /** Whether you may trust the agent with this action on this connection
   *  for the rest of your day. */
  trustable: boolean;
  /** Until when you trust it, if you do. */
  trusted_until: string | null;
}

/** "Don't ask again today": the batch whose agent, action and connection
 *  you trust, and the time zone your day ends in. */
export interface TrustToday {
  batch: string;
  time_zone: string;
}

/** How one decision of several came out. */
export type DecisionStatus = "approved" | "denied" | "already_resolved" | "not_found" | "not_an_approver" | "not_offered" | "failed";

export interface DecisionResult {
  request_id: string;
  status: DecisionStatus;
  error?: string;
}

/** Where one routed request stands. */
export interface RequestState {
  request_id: string;
  status: RequestStatus;
  resolved_by: string | null;
  resolved_at: string | null;
}

/** The action for `n` calls in its service: "explain 12 bank transactions in FreeAgent". */
export const sentence = (action: ActionWords, n: number): string => {
  const counted = n === 1 ? action.one : action.many.replace(/\{n\}/g, String(n));
  return action.service ? `${counted} in ${action.service}` : counted;
};

/** `verb` as the agent does it: "explain" is "explains", "copy" is
 *  "copies", "fetch" is "fetches". */
const thirdPerson = (verb: string): string => {
  if (/(s|sh|ch|x|z|o)$/.test(verb)) return `${verb}es`;
  if (/[^aeiou]y$/.test(verb)) return `${verb.slice(0, -1)}ies`;
  return `${verb}s`;
};

/** The action as the agent does it, uncounted, in its service: "explains
 *  bank transactions in FreeAgent". */
export const done = (action: ActionWords): string => {
  const [verb = "", ...rest] = action.many.replace(/\{n\}\s*/g, "").trim().split(/\s+/);
  const said = [thirdPerson(verb), ...rest].join(" ");
  return action.service ? `${said} in ${action.service}` : said;
};

/** The tick box that trusts the batch's agent for the day, in words. */
export const trustWords = (view: Pick<BatchView, "agent" | "action">): string => `Don’t ask again today when ${view.agent.name} ${done(view.action)}`;

/** Whether you trust the batch's agent with it at `now`. */
export const trusted = (view: Pick<BatchView, "trusted_until">, now: number = Date.now()): boolean =>
  !!view.trusted_until && Date.parse(view.trusted_until) > now;

/** What the card changes, and where, in words. */
export const changes = (view: Pick<BatchView, "action" | "connection">): string | null => {
  const { connection } = view;
  const service = view.action.service;
  if (connection && service) return `Changes ${connection} in ${service}`;
  if (connection) return `Changes ${connection}`;
  return service ? `Changes things in ${service}` : null;
};

/** Why the card asks more carefully: what can't be taken back. */
export const UNDO: Record<Undo, string | null> = {
  undoable: null,
  irreversible: "Can’t be undone",
  payment: "Moves money: can’t be undone",
  delete: "Deletes: can’t be undone",
};

export const pending = (view: BatchView): BatchRequest[] => view.requests.filter((r) => r.status === "pending");

/** A request's value under `column`; null where it has none. */
export const cell = (request: BatchRequest, column: string): ViewField | null => request.fields.find((f) => f.label === column) ?? null;

/** A request's fields on one line. */
export const summary = (fields: readonly ViewField[]): string => fields.map((f) => `${f.label}: ${f.value}`).join(" · ");

const listed = (parts: readonly string[]): string =>
  parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;

/** What became of a card none of whose requests is pending any more, as
 *  its folded line says it: "You approved 10 and denied 2 at 06:29." Said
 *  as yours only when you answered every one that was answered. */
export const folded = (view: BatchView, me: string): string => {
  const answered = view.requests.filter((r) => r.status === "approved" || r.status === "denied");
  const counts = (["approved", "denied"] as const).map((word) => [word, answered.filter((r) => r.status === word).length] as const).filter(([, n]) => n > 0);
  const lapsed = view.requests.filter((r) => r.status === "expired").length;
  const last = view.requests
    .map((r) => r.resolved_at)
    .filter((at): at is string => !!at)
    .sort()
    .pop();
  const when = last ? ` at ${clock(last)}` : "";
  const lapsedSaid = lapsed ? `${lapsed} lapsed unanswered.` : "";
  if (!answered.length) return lapsedSaid || "Nothing waits here any more.";
  const decided = answered.every((r) => r.resolved_by === me)
    ? `You ${listed(counts.map(([word, n]) => `${word} ${n}`))}${when}.`
    : `${listed(counts.map(([word, n]) => `${n} ${word}`))}${when}.`;
  return lapsedSaid ? `${decided} ${lapsedSaid}` : decided;
};

const UNANSWERED: Record<Exclude<DecisionStatus, "approved" | "denied" | "already_resolved">, string> = {
  not_found: "it’s no longer there",
  not_an_approver: "it isn’t yours to answer",
  not_offered: "this hub doesn’t offer that answer",
  failed: "the hub couldn’t record it, so try again",
};

/** What deciding several requests did, as the card tells you, and what
 *  didn't go through. */
export const outcome = (results: readonly DecisionResult[], approve: boolean): { said: string; problem: string | null } => {
  const done = results.filter((r) => r.status === "approved" || r.status === "denied").length;
  const already = results.filter((r) => r.status === "already_resolved").length;
  const failed = results.flatMap((r) => (r.status === "approved" || r.status === "denied" || r.status === "already_resolved" ? [] : [r.status === "not_offered" && r.error ? r.error : UNANSWERED[r.status]]));
  const said = [done ? `You ${approve ? "approved" : "denied"} ${done}.` : "", already ? `${already} ${already === 1 ? "was" : "were"} answered already.` : ""]
    .filter(Boolean)
    .join(" ");
  return { said, problem: failed.length ? `${failed.length} couldn’t be answered: ${[...new Set(failed)].join("; ")}.` : null };
};
