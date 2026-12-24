import type { Occurrence } from "./api";

// The video call an event's notes invite you to: Google Meet's fenced
// section and Zoom's invitation are boilerplate, so they become a Join
// button and a fold of dial-in lines, and only the rest is shown as notes.

export type CallService = "Google Meet" | "Zoom";

export interface Meeting {
  join: { on: CallService; url: string } | null;
  dialIn: string[];
  notes: string;
}

const MEET = /https:\/\/meet\.google\.com\/[a-z0-9-]+/i;
const ZOOM = /https:\/\/(?:[\w-]+\.)?zoom\.us\/(?:j|my|w|s)\/[^\s<>"')]+/i;
const MEET_FENCE = /-?::~[:~]*::-?/g;
const MEET_WORDS = /^(join with google meet|learn more about meet|please do not edit this section)/i;
const ZOOM_LINE =
  /zoom|meeting id|passcode|password|one tap|dial by|find your local number|join by|^(topic|time):|^[•·*\s]*[+(]?\d[\d\s,#*().-]{5,}|^[•·*\s]*\d{1,3}(\.\d{1,3}){3}|^-{2,}$/i;
const ZOOM_WORDS = /^(join zoom meeting|.*inviting you to a scheduled zoom meeting|topic:|time:|-{2,}$)/i;

const lines = (text: string): string[] => text.split(/\r?\n/).map((l) => l.trim());
const tidy = (text: string): string => text.replace(/\n{3,}/g, "\n\n").trim();

/** Google Meet's fenced section, cut out of `notes`. */
const meetOf = (notes: string): Meeting | null => {
  const fences = [...notes.matchAll(MEET_FENCE)];
  const first = fences[0];
  if (first?.index === undefined) return null;
  const from = first.index + first[0].length;
  const last = fences[1];
  const to = last?.index ?? notes.length;
  const section = notes.slice(from, to);
  const rest = last ? to + last[0].length : notes.length;
  const url = section.match(MEET)?.[0];
  return {
    join: url ? { on: "Google Meet", url } : null,
    dialIn: lines(section)
      .filter((l) => l && !MEET_WORDS.test(l))
      .map((l) => l.replace(/^or dial:\s*/i, "")),
    notes: tidy(`${notes.slice(0, first.index)}\n\n${notes.slice(rest)}`),
  };
};

/** A Zoom invitation, the lines around its link that belong to it, cut
 *  out of `notes`. */
const zoomOf = (notes: string): Meeting | null => {
  const url = notes.match(ZOOM)?.[0];
  if (!url) return null;
  const all = lines(notes);
  const at = all.findIndex((l) => l.includes(url));
  const theirs = (l: string) => l === "" || ZOOM_LINE.test(l);
  const before = all.slice(0, at).reverse().findIndex((l) => !theirs(l));
  const after = all.slice(at + 1).findIndex((l) => !theirs(l));
  const start = before < 0 ? 0 : at - before;
  const end = after < 0 ? all.length : at + 1 + after;
  return {
    join: { on: "Zoom", url },
    dialIn: all.slice(start, end).filter((l) => l && !l.includes(url) && !ZOOM_WORDS.test(l)),
    notes: tidy([all.slice(0, start), all.slice(end)].map((part) => part.join("\n")).join("\n\n")),
  };
};

/** The call `o` invites you to, from its notes, else its link or place,
 *  and its notes without the call's boilerplate. */
export const meetingOf = (o: Pick<Occurrence, "notes" | "link" | "location">): Meeting => {
  const notes = o.notes?.trim() ?? "";
  const meet = meetOf(notes);
  const zoom = zoomOf(meet?.notes ?? notes);
  const linked = [o.link, o.location].flatMap((at) => {
    const url = at?.match(MEET)?.[0] ?? at?.match(ZOOM)?.[0];
    return url ? [{ on: (MEET.test(url) ? "Google Meet" : "Zoom") as CallService, url }] : [];
  });
  return {
    join: meet?.join ?? zoom?.join ?? linked[0] ?? null,
    dialIn: [...(meet?.dialIn ?? []), ...(zoom?.dialIn ?? [])],
    notes: zoom?.notes ?? meet?.notes ?? notes,
  };
};
