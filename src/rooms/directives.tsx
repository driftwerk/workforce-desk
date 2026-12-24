import type { Directive } from "@workforce/rich";
import type { ReactNode } from "react";
import { CALENDAR_DIRECTIVES, calendarDirective } from "../calendars/FreeCard";
import { LIBRARY_DIRECTIVES, libraryDirective } from "../library/Inline";
import { SLACK_DIRECTIVES, slackDirective } from "./SlackQuote";

/** The directives an agent's reply draws live: a Library item or a Slack
 *  message it quotes, from the hub its conversation is on; free time it
 *  shows, from your calendars on Desk's own hub. */
export const CONVERSATION_DIRECTIVES = [...LIBRARY_DIRECTIVES, ...SLACK_DIRECTIVES, ...CALENDAR_DIRECTIVES] as const;

const among =
  (names: readonly string[]) =>
  (name: string): boolean =>
    names.includes(name);
const isSlack = among(SLACK_DIRECTIVES);
const isCalendar = among(CALENDAR_DIRECTIVES);

/** How a conversation on hub `hubId` draws each of them. */
export const conversationDirective = (hubId: string): ((d: Directive) => ReactNode) => {
  const library = libraryDirective(hubId);
  const slack = slackDirective(hubId);
  return (d) => (isCalendar(d.name) ? calendarDirective(d) : isSlack(d.name) ? slack(d) : library(d));
};
