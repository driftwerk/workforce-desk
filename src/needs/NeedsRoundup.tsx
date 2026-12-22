import { useNeedsYou, openNeed, type Held } from "./store";
import "../styles/needs.css";

/** A boss's morning roundup of what needs you, read: its headline, the line
 *  each item it lists has (in `ids`' order), and anything said after. */
export const readRoundup = (content: string, ids: string[]): { headline: string; lines: { id: string; text: string }[]; rest: string[] } => {
  const parts = content
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const [first = "", ...after] = parts;
  const listed = after.find((p) => p.startsWith("- "));
  const texts = (listed ?? "").split("\n").map((l) => l.replace(/^- /, "").trim());
  return {
    headline: first.replace(/\*\*/g, ""),
    lines: ids.map((id, i) => ({ id, text: texts[i] ?? "" })),
    rest: after.filter((p) => p !== listed),
  };
};

/** Item `id` across your hubs, when this computer has read it. */
const heldOf = (items: Record<string, Held["need"][]>, id: string): Held | null => {
  for (const [hubId, needs] of Object.entries(items)) {
    const need = needs.find((n) => n.id === id);
    if (need) return { hubId, need };
  }
  return null;
};

/** A boss's morning roundup in its DM: the headline, then a row per item
 *  that opens it in Needs you (struck through once settled; one neither
 *  read here nor written by the hub is left out), then what was done
 *  without you. */
export function NeedsRoundup({ content, ids }: { content: string; ids: string[] }) {
  const items = useNeedsYou((s) => s.items);
  const { headline, rest, ...read } = readRoundup(content, ids);
  const lines = read.lines.filter(({ id, text }) => text || heldOf(items, id));
  return (
    <div className="msg-text overseer needs-roundup">
      <p className="needs-roundup-head">
        <b>{headline}</b>
      </p>
      {lines.length > 0 && (
        <ul className="needs-roundup-rows" aria-label="What needs you">
          {lines.map(({ id, text }) => {
            const held = heldOf(items, id);
            const need = held?.need;
            const open = !need || need.state === "open" || need.state === "snoozed";
            return (
              <li key={id}>
                <button type="button" className={`link need-roundup-row${open ? "" : " settled"}`} disabled={!held} onClick={() => held && openNeed(held.hubId, id)}>
                  <span className={`dot ${need?.blocking && open ? "dot-blocked" : "dot-none"}`} aria-hidden="true" />
                  <span>{need?.title ?? text}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {rest.map((p) => (
        <p key={p} className="muted small">
          {p}
        </p>
      ))}
    </div>
  );
}
