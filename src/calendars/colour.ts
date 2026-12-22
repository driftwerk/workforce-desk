import type { CSSProperties } from "react";
import type { Colour } from "./api";

/** The style that colours an element and what's in it by calendar slot
 *  `colour`, read in CSS as `--cal`. */
export const calColour = (colour: Colour | undefined): CSSProperties => ({ "--cal": `var(--rich-series-${colour ?? 1})` }) as CSSProperties;
