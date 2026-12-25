import { NIGHT } from "../../src/theme/builtin";
import { derive, isHex, takesAlpha, type Palette, type Theme } from "../../src/theme/tokens";

/** A theme's colours, as a computer hands them over. */
export interface Look {
  background: string;
  signal: string;
  text?: string;
  overrides: Record<string, string>;
}

/** How Desk looks on a computer: the theme in force there, or none when it
 *  follows the system, between its own Night and Day. */
export interface Appearance {
  chosen: Look | null;
  night: Look;
  day: Look;
}

/** The feature of a hub that has one to read. */
export const HAS_APPEARANCE = "desk.appearance";

const NAMES = new Set(Object.keys(derive(NIGHT).colors));

const objectOf = (x: unknown): Record<string, unknown> | null => (typeof x === "object" && x !== null ? (x as Record<string, unknown>) : null);
const isColour = (x: unknown, alpha = false): x is string => typeof x === "string" && isHex(x, alpha);

const lookOf = (x: unknown): Look | null => {
  const look = objectOf(x);
  if (!look || !isColour(look.background) || !isColour(look.signal)) return null;
  const overrides = Object.entries(objectOf(look.overrides) ?? {}).filter((o): o is [string, string] => NAMES.has(o[0]) && isColour(o[1], takesAlpha(o[0])));
  return {
    background: look.background,
    signal: look.signal,
    ...(isColour(look.text) ? { text: look.text } : {}),
    overrides: Object.fromEntries(overrides),
  };
};

/** What a computer handed over, less anything that isn't a colour Desk
 *  draws with; none when it can't be used. */
export const appearanceOf = (x: unknown): Appearance | null => {
  const given = objectOf(x);
  const night = lookOf(given?.night);
  const day = lookOf(given?.day);
  return night && day ? { chosen: lookOf(given?.chosen), night, day } : null;
};

/** The theme `appearance` gives a phone that is dark or light, in the
 *  phone's own fonts and sizes. */
export const themeOf = ({ chosen, night, day }: Appearance, dark: boolean): Theme => {
  const { background, signal, text, overrides } = chosen ?? (dark ? night : day);
  return derive({ ...NIGHT, id: "desk", name: "Desk", background, signal, ...(text ? { text } : {}), overrides: overrides as Partial<Palette> });
};
