/** What a form you filled in says back to the agent that asked: its own
 *  summary of your answer, then the values as JSON. */
export const formAnswer = (summary: string, values: Record<string, unknown>): string =>
  `${summary}\n\n\`\`\`json\n${JSON.stringify(values, null, 2)}\n\`\`\``;

/** A message `formAnswer` wrote, split back into its summary and its values
 *  as written, so you read the summary and the values stay out of the way.
 *  Anything else (a message you typed with JSON in it) is `null`. */
export function formAnswerParts(text: string): { summary: string; values: string } | null {
  const m = /^([\s\S]*?\S)\n\n```json\n(\{[\s\S]*\})\n```\s*$/.exec(text);
  if (!m) return null;
  try {
    const values: unknown = JSON.parse(m[2]!);
    if (!values || typeof values !== "object" || Array.isArray(values)) return null;
  } catch {
    return null;
  }
  return { summary: m[1]!, values: m[2]! };
}
