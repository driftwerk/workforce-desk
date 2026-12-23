import type { Directive } from "@workforce/rich";
import type { ReactNode } from "react";
import { CALENDAR_DIRECTIVES, calendarDirective } from "../calendars/FreeCard";
import { LIBRARY_DIRECTIVES, libraryDirective } from "../library/Inline";

// What an agent's reply on hub `hubId` draws of its directives: a Library
// item it shows, from that hub; free time it shows, from your calendars on
// Desk's own hub.

export const MESSAGE_DIRECTIVES = [...LIBRARY_DIRECTIVES, ...CALENDAR_DIRECTIVES] as const;

const CALENDAR_NAMES: ReadonlySet<string> = new Set(CALENDAR_DIRECTIVES);

export const messageDirective = (hubId: string): ((d: Directive) => ReactNode) => {
  const library = libraryDirective(hubId);
  return (d) => (CALENDAR_NAMES.has(d.name) ? calendarDirective(d) : library(d));
};
