const lowerFirst = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);

/** "thinking", with what its turn is doing when that says more. */
export const thinkingLine = (step: string | null | undefined): string =>
  step && step.toLowerCase() !== "thinking" ? `thinking · ${lowerFirst(step)}` : "thinking";
