import type { Part } from "./marks";

/** `parts` as text, what was searched for marked. */
export const Marked = ({ parts }: { parts: readonly Part[] }) => parts.map((p, i) => (p.match ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>));
