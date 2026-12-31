import { useEffect, useState } from "react";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { askCost } from "../cost/ask";
import { floorOf } from "../hub/floor";
import type { PlanKind, UsageCheck, UsageCheckState } from "../hub/types";
import { missing } from "../overview/store";
import { failSaid } from "../ui/hubSaid";
import { plainError } from "../ui/plainError";
import { ask } from "./store";

/** How long what a check found stays shown. */
export const SHOWN_MS = 60_000;

const TONE: Record<UsageCheckState, string> = { room: "state-done", full: "state-blocked", refused: "state-blocked", unread: "muted" };

interface Line {
  key: string;
  text: string;
  tone: string;
  /** A full login that can be read all the same, on the person's yes. */
  anyway?: { hub: HubAccount; account: string | null };
}

const lineOf = (hub: HubAccount, key: string, c: UsageCheck): Line => ({
  key,
  text: c.said,
  tone: TONE[c.state],
  ...(c.askAnyway ? { anyway: { hub, account: c.askAnyway.account } } : {}),
});

/** Whether `hub` is still paired as it was. */
const same = (hub: HubAccount): boolean => {
  const now = useChat.getState().hubs.find((h) => h.id === hub.id);
  return now?.url === hub.url && now.revision === hub.revision;
};

/** Why a yes wasn't sent: it was for the login as that hub was then. */
const PAIRED_AGAIN = "The connection was set up again since that check. Nothing was sent. Press Check now first.";

/** What one hub's check came to; `moved`: it was paired again meanwhile. */
type Found = { kind: "checked"; checks: UsageCheck[] } | { kind: "older" } | { kind: "failed"; why: string } | { kind: "moved" };

const checkOn = async (hub: HubAccount, kind: PlanKind | undefined): Promise<Found> => {
  const found: Found = await floorOf(hub)
    .checkUsage(kind)
    .then(({ checks }): Found => ({ kind: "checked", checks }))
    .catch((e: unknown): Found => (missing(e) ? { kind: "older" } : { kind: "failed", why: plainError(e) }));
  return same(hub) ? found : { kind: "moved" };
};

/** Each hub's checks as lines. Hubs too old to check are said only when no
 *  hub could. */
const linesOf = (results: readonly { hub: HubAccount; found: Found }[]): Line[] => {
  const one = results.length === 1;
  const lines = results.flatMap(({ hub, found }): Line[] =>
    found.kind === "checked"
      ? found.checks.map((c, j) => lineOf(hub, `${hub.id}/${j}`, c))
      : found.kind === "failed"
        ? [{ key: `${hub.id}/failed`, text: `Desk couldn’t check the plans${one ? "" : ` on ${hub.label}`} just now: ${found.why}`, tone: "state-blocked" }]
        : [],
  );
  const any = (k: Found["kind"]) => results.some(({ found }) => found.kind === k);
  if (lines.length > 0) return lines;
  if (any("checked")) return [{ key: "none", text: "There are no plans to check.", tone: "muted" }];
  if (any("older")) return [{ key: "older", text: one ? "This hub can’t check its plans yet: it needs an update." : "These hubs can’t check their plans yet: they need an update.", tone: "muted" }];
  return [];
};

/** "Check now": every plan login on these hubs (of `kind` alone when given)
 *  read at once, and what each came to said for a minute; the usage shown is
 *  read again after. */
export function CheckNow({ hubIds, kind }: { hubIds: readonly string[]; kind?: PlanKind }) {
  const [run, setRun] = useState<"idle" | "checking" | readonly Line[]>("idle");
  /** The line whose login the person is asked about, or is being read. */
  const [asking, setAsking] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  useEffect(() => {
    // What was found stays while one of it is asked about.
    if (typeof run === "string" || asking) return;
    const t = setTimeout(() => setRun("idle"), SHOWN_MS);
    return () => clearTimeout(t);
  }, [run, asking]);
  if (hubIds.length === 0) return null;
  const check = async () => {
    setRun("checking");
    const hubs = useChat.getState().hubs.filter((h) => hubIds.includes(h.id));
    const results = await Promise.all(hubs.map(async (hub) => ({ hub, found: await checkOn(hub, kind) })));
    ask(results.filter(({ found }) => found.kind === "checked").map(({ hub }) => hub.id));
    setRun(linesOf(results));
  };
  const anyway = async ({ key, text }: Line, { hub, account }: NonNullable<Line["anyway"]>) => {
    setAsking(key);
    try {
      const went = await askCost([text, "Checking it now may be charged as extra usage."], () => {
        if (!same(hub)) return Promise.reject(new Error(PAIRED_AGAIN));
        setReading(true);
        return floorOf(hub)
          .checkAnyway(account)
          .finally(() => setReading(false));
      });
      if (!went || !same(hub)) return;
      ask([hub.id]);
      setRun((r) => (typeof r === "string" ? r : r.map((l) => (l.key === key ? lineOf(hub, key, went.done) : l))));
    } catch (e) {
      failSaid(e);
    } finally {
      setAsking(null);
    }
  };
  return (
    <div className="usage-check">
      <button type="button" className="btn btn-sm btn-ghost" disabled={run === "checking" || !!asking} onClick={() => void check()}>
        {run === "checking" ? "Checking…" : "Check now"}
      </button>
      <ul className="usage-check-lines" role="status" aria-label="What the check found">
        {typeof run !== "string" &&
          run.map((l) => (
            <li key={l.key} className={`small ${l.tone}`}>
              {l.text}
              {l.anyway && (
                <button type="button" className="btn btn-sm usage-check-anyway" disabled={!!asking} onClick={() => void anyway(l, l.anyway!)}>
                  {asking === l.key && reading ? "Checking…" : "Check anyway…"}
                </button>
              )}
            </li>
          ))}
      </ul>
    </div>
  );
}
