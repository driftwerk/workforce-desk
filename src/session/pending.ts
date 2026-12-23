import type { PendingApproval } from "../hub/types";

/** The tool a request names while its CLI's own dialog before it starts
 *  holds it: one asking to trust its folder (its detail the folder), or
 *  another (its detail the question). */
export const TRUST_TOOL = "Trust";
export const DIALOG_TOOL = "Dialog";

/** Whether it is its CLI's own dialog before it starts, which only the
 *  person answers, in its terminal. */
export const isCliDialog = (p: Pick<PendingApproval, "tool" | "answerable">): boolean =>
  !p.answerable && (p.tool === TRUST_TOOL || p.tool === DIALOG_TOOL);

/** What a session waiting on its CLI's own dialog says it waits on:
 *  "Waiting for you to trust this folder". */
export const dialogStatus = (p: Pick<PendingApproval, "tool" | "why">): string =>
  p.why ?? (p.tool === TRUST_TOOL ? "Waiting for you to trust this folder" : "Waiting for you to answer in its terminal");

/** What a request only its terminal answers asks: a question in its own
 *  words, a plan to approve, its folder to trust, else the tool and what it
 *  would act on. */
export const terminalAsk = (p: Pick<PendingApproval, "tool" | "detail" | "why">): string => {
  if (p.tool === "Question") return p.why ? `${p.detail} ${p.why}` : p.detail;
  if (p.tool === "Plan") return p.detail ? `Approve the plan · ${p.detail}` : "Approve the plan";
  if (p.tool === TRUST_TOOL) return `Trust ${p.detail}`;
  if (p.tool === DIALOG_TOOL) return p.detail;
  return p.detail ? `${p.tool} · ${p.detail}` : p.tool;
};

/** Whether it is something the engine asks the person, not a tool to allow. */
export const isQuestion = (p: Pick<PendingApproval, "tool">): boolean => p.tool === "Question" || p.tool === "Plan";
