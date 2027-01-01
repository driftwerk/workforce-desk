import { createContext, useContext } from "react";

/** Whether it is drawn in a roundup's card, which says over all of them
 *  that they need you, and never shows markdown raw. */
export const InRoundup = createContext(false);
export const useInRoundup = (): boolean => useContext(InRoundup);
