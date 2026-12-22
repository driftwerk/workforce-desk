import { useEffect, useState } from "react";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { floorOf } from "../hub/floor";
import type { PlanKind, UsageCheck, UsageCheckState } from "../hub/types";
import { missing } from "../overview/store";
import { plainError } from "../ui/plainError";
import { ask } from "./store";

/** How long what a check found stays shown. */
export const SHOWN_MS = 60_000;

const TONE: Record<UsageCheckState, string> = { room: "state-done", full: "state-blocked", refused: "state-blocked", unread: "muted" };

interface Line {
  key: string;
  text: string;
  tone: string;
}

/** What one hub's check came to; `moved`: it was paired again meanwhile. */
type Found = { kind: "checked"; checks: UsageCheck[] } | { kind: "older" } | { kind: "failed"; why: string } | { kind: "moved" };

const checkOn = async (hub: HubAccount): Promise<Found> => {
  const found: Found = await floorOf(hub)
    .checkUsage()
    .then(({ checks }): Found => ({ kind: "checked", checks }))
    .catch((e: unknown): Found => (missing(e) ? { kind: "older" } : { kind: "failed", why: plainError(e) }));
  const now = useChat.getState().hubs.find((h) => h.id === hub.id);
  return now?.url === hub.url && now.revision === hub.revision ? found : { kind: "moved" };
};

/** Each hub's checks as lines, of `kind` alone when given. A hub too old to
 *  check is said only when it is the one checked. */
const linesOf = (results: readonly { hub: HubAccount; found: Found }[], kind: PlanKind | undefined): Line[] => {
  const one = results.length === 1;
  const lines = results.flatMap(({ hub, found }): Line[] => {
    switch (found.kind) {
      case "checked":
        return found.checks
          .filter((c) => !kind || c.kind === kind)
          .map((c, j) => ({ key: `${hub.id}/${j}`, text: c.said, tone: TONE[c.state] }));
      case "older":
        return one ? [{ key: `${hub.id}/older`, text: "This hub can’t check its plans yet: it needs an update.", tone: "muted" }] : [];
      case "failed":
        return [{ key: `${hub.id}/failed`, text: `Desk couldn’t check the plans${one ? "" : ` on ${hub.label}`} just now: ${found.why}`, tone: "state-blocked" }];
      case "moved":
        return [];
    }
  });
  const quiet = results.every(({ found }) => found.kind === "checked");
  return lines.length === 0 && quiet ? [{ key: "none", text: "There are no plans to check.", tone: "muted" }] : lines;
};

/** "Check now": every plan login on these hubs read at once, and what each
 *  came to said for a minute; the usage shown is read again after. */
export function CheckNow({ hubIds, kind }: { hubIds: readonly string[]; kind?: PlanKind }) {
  const [run, setRun] = useState<"idle" | "checking" | readonly Line[]>("idle");
  useEffect(() => {
    if (typeof run === "string") return;
    const t = setTimeout(() => setRun("idle"), SHOWN_MS);
    return () => clearTimeout(t);
  }, [run]);
  if (hubIds.length === 0) return null;
  const check = async () => {
    setRun("checking");
    const hubs = useChat.getState().hubs.filter((h) => hubIds.includes(h.id));
    const results = await Promise.all(hubs.map(async (hub) => ({ hub, found: await checkOn(hub) })));
    ask(results.filter(({ found }) => found.kind === "checked").map(({ hub }) => hub.id));
    setRun(linesOf(results, kind));
  };
  return (
    <div className="usage-check">
      <button type="button" className="btn btn-sm btn-ghost" disabled={run === "checking"} onClick={() => void check()}>
        {run === "checking" ? "Checking…" : "Check now"}
      </button>
      <ul className="usage-check-lines" role="status" aria-label="What the check found">
        {typeof run !== "string" &&
          run.map((l) => (
            <li key={l.key} className={`small ${l.tone}`}>
              {l.text}
            </li>
          ))}
      </ul>
    </div>
  );
}
