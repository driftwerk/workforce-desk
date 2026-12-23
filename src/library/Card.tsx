import type { Item } from "./api";
import { sourceOf, statusOf, usedShort } from "./words";

// One item of the Library as a card: a small strip that hints at how it
// shows its data, its name and status, what it shows, where its data comes
// from and where it's used.

/** The ways an item shows its data, at most three, for its strip: a
 *  widget's or an app's parts' views, a feed's rows. */
export const lookOf = (item: Pick<Item, "kind" | "spec">): string[] => {
  if (item.kind === "feed") return ["table"];
  const parts = Array.isArray(item.spec.parts) ? (item.spec.parts as unknown[]) : [];
  const kinds = parts.map((p) => (p && typeof p === "object" ? (p as { view?: { kind?: unknown } }).view?.kind : undefined)).filter((k): k is string => typeof k === "string");
  return kinds.length ? [...new Set(kinds)].slice(0, 3) : ["custom"];
};

const BARS = [55, 80, 40, 70];

/** One view's hint, drawn in the theme's colours, never its data. */
function Look({ kind }: { kind: string }) {
  switch (kind) {
    case "stat":
      return <span className="lib-look lib-look-stat">42</span>;
    case "chart":
    case "bars":
      return (
        <span className="lib-look lib-look-bars">
          {BARS.map((h, i) => (
            <span key={i} style={{ height: `${h}%` }} />
          ))}
        </span>
      );
    case "chips":
      return (
        <span className="lib-look lib-look-chips">
          <span />
          <span />
          <span />
        </span>
      );
    case "stages":
    case "flow":
      return (
        <span className="lib-look lib-look-stages">
          <span />
          <span />
          <span />
        </span>
      );
    default:
      return (
        <span className="lib-look lib-look-lines">
          <span />
          <span />
          <span />
        </span>
      );
  }
}

export function LibraryCard({ item, hub, on, onPick }: { item: Item; hub: string | undefined; on: boolean; onPick: () => void }) {
  const status = statusOf(item);
  const where = [hub, sourceOf(item.wired), usedShort(item)].filter(Boolean).join(" · ");
  return (
    <button type="button" className={`lib-card${on ? " on" : ""}`} aria-pressed={on} onClick={onPick}>
      <span className="lib-strip" aria-hidden="true">
        {lookOf(item).map((k) => (
          <Look key={k} kind={k} />
        ))}
      </span>
      <span className="lib-card-body">
        <span className="lib-card-top">
          <b className="lib-card-name">{item.name}</b>
          <span className={`status-chip status-chip-sm tone-${status.tone}`}>{status.text}</span>
        </span>
        {item.description && <span className="lib-card-what">{item.description}</span>}
        <span className="small faint">{where}</span>
      </span>
    </button>
  );
}
