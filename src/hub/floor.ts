import { deskCall } from "./client";
import type { HubRef } from "./net";
import type { AsideOutcome, AsideWhy, BossPlanDetail, PlanBudget, Choice, DecideRef, FloorView, PlanKind, UsageChecks, UsageView, WorkUsageView } from "./types";

export type { Choice } from "./types";

/** A hub's floor: what's waiting on the person, what's running, today's
 *  lanes, and the plans' usage, all as the person; and answering a need. */
export const floorOf = (hub: HubRef) => ({
  /** `day`: the start of the person's day, in their own time. */
  floor: (day: Date): Promise<FloorView> => deskCall(hub, "GET", `/api/desk/floor?${new URLSearchParams({ day: localIso(day) })}`),
  usage: (): Promise<UsageView> => deskCall(hub, "GET", "/api/desk/usage"),
  /** Every plan login read now (of `kind` alone when given), rather than when it is next due. */
  checkUsage: (kind?: PlanKind): Promise<UsageChecks> =>
    deskCall(hub, "POST", kind ? `/api/desk/usage/check?${new URLSearchParams({ kind })}` : "/api/desk/usage/check"),
  /** What each job, monitor and boss used of the plans, today and this week. */
  workUsage: (): Promise<WorkUsageView> => deskCall(hub, "GET", "/api/desk/usage/work"),
  decide: (at: DecideRef, choice: Choice): Promise<void> => deskCall(hub, "POST", "/api/desk/needs/decide", { at, choice }),
  /** Sets needs aside for the person, each as it was read: how each went. */
  setAside: async (needs: readonly { id: string; revision: string }[], why: AsideWhy): Promise<{ id: string; outcome: AsideOutcome }[]> =>
    (await deskCall<{ needs: { id: string; outcome: AsideOutcome }[] }>(hub, "POST", "/api/desk/needs/aside", { needs, why })).needs,
  /** Lists again needs the person set aside, by id. */
  putBack: (needs: readonly string[]): Promise<void> => deskCall(hub, "POST", "/api/desk/needs/aside/undo", { needs }),
  /** The person's answer to a boss's plan (the decide above, for a plan):
   *  the plan as it now is. */
  decidePlan: (at: Extract<DecideRef, { kind: "plan" }>, choice: "allow" | "deny", budget?: PlanBudget | null): Promise<BossPlanDetail> =>
    deskCall(hub, "POST", "/api/desk/needs/decide", { at, choice, ...(budget !== undefined ? { budget } : {}) }),
});

const pad = (n: number, width = 2): string => String(Math.abs(n)).padStart(width, "0");

/** `d` as RFC 3339 in this computer's time, with its offset: `2026-10-29T00:00:00+01:00`. */
export const localIso = (d: Date): string => {
  const offset = -d.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
  );
};
