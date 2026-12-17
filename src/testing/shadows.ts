/** Each `box-shadow` declared in `css`, with the selector of the rule it is
 *  in, as its layers. */
export const shadows = (css: string): { selector: string; layers: string[] }[] =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selector, body]) =>
    [...body!.matchAll(/(?:^|;)\s*box-shadow\s*:\s*([^;]+)/g)].map((d) => ({
      selector: selector!.trim(),
      layers: d[1]!.trim().split(/,(?![^(]*\))/).map((l) => l.trim()),
    })),
  );
