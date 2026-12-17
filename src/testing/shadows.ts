// The box shadows a stylesheet casts, for tests: each declaration's
// layers, as written.

/** Each `box-shadow` in `css`, by the selector it is under, as its layers. */
export const shadows = (css: string): { selector: string; layers: string[] }[] =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{[^}]*?\bbox-shadow\s*:\s*([^;}]+)/g)].map((m) => ({
    selector: m[1]!.trim(),
    layers: m[2]!.split(/,(?![^(]*\))/).map((l) => l.trim()),
  }));
