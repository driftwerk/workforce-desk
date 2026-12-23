import type { Directive } from "@workforce/rich";
import type { ReactNode } from "react";
import { LIBRARY_DIRECTIVES, libraryDirective } from "../library/Inline";
import { SLACK_DIRECTIVES, slackDirective } from "./SlackQuote";

/** The directives an agent's reply draws live from the hub its
 *  conversation is on: a Library item, or a Slack message it quotes. */
export const CONVERSATION_DIRECTIVES = [...LIBRARY_DIRECTIVES, ...SLACK_DIRECTIVES] as const;

const isSlack = (name: string): boolean => (SLACK_DIRECTIVES as readonly string[]).includes(name);

/** How a conversation on hub `hubId` draws each of them. */
export const conversationDirective = (hubId: string): ((d: Directive) => ReactNode) => {
  const library = libraryDirective(hubId);
  const slack = slackDirective(hubId);
  return (d) => (isSlack(d.name) ? slack(d) : library(d));
};
