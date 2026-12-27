import { carriesCard } from "./cards";
import type { ChatMessage } from "./types";

/** Whether `m` is a boss's working note: its own workings, said to no one.
 *  Its words to you, its cards and questions, and your own words never are. */
export const isWorkingNote = (m: ChatMessage): boolean => m.role === "assistant" && m.note === true && !m.told && !carriesCard(m);
