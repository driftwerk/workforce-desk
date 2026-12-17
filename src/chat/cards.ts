import { toolNameOf } from "./toolLine";
import type { ChatMessage } from "./types";

type Called = { name?: string; tool?: string };

const calledName = (t: Called): string => toolNameOf(t.name ?? t.tool ?? "");

/** The tool that sets a connection up. */
const SETUP_TOOL = "connections.setup";

/** The tools that make a theme proposal. */
const PROPOSES: ReadonlySet<string> = new Set(["theme.propose", "theme.revise"]);

export const isSetupCall = (t: Called): boolean => calledName(t) === SETUP_TOOL;

/** How many setups a turn's tools started. */
export const setupsStarted = (tools: readonly Called[] | undefined): number => (tools ?? []).filter(isSetupCall).length;

/** How many proposals a turn's tools made. */
export const proposalsMade = (tools: readonly Called[] | undefined): number => (tools ?? []).filter((t) => PROPOSES.has(calledName(t))).length;

/** Whether `m` started setups or made theme proposals, live or as kept:
 *  the cards a turn's tools leave, shown on the message that made them. */
export const leavesCards = (m: ChatMessage): boolean =>
  m.role === "assistant" && [m.steps, m.tools].some((ran) => setupsStarted(ran) + proposalsMade(ran) > 0);

/** A form or exercise in what an answer says. */
const ASKS = /```wf-(form|learn)\b/;

/** Whether `m` carries a card for you to act on: one its turn's tools
 *  left, one it mentions (a plan, an approval, a suggestion, a question),
 *  an approval it routes, or a form or exercise it sets. */
export const carriesCard = (m: ChatMessage): boolean =>
  leavesCards(m) ||
  (m.role === "assistant" &&
    (!!m.requestId ||
      !!m.desk?.plan ||
      [m.desk?.approvals, m.desk?.suggestions, m.desk?.questions].some((cards) => !!cards?.length) ||
      ASKS.test(m.content)));

/** The tools `m` ran, by name: live, or as kept steps. */
export const ranBy = (m: ChatMessage): string[] => [...(m.steps ?? []), ...m.tools].map(calledName);
