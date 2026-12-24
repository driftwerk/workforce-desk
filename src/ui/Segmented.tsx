import type { ReactNode } from "react";
import { radioKeys } from "./Dialog";

/** A few choices side by side as one radio group, the one picked (if any)
 *  pressed in: Tab reaches the picked one, and the arrow keys move the pick.
 *  With `glyphs`, each shows its glyph in place of its name, which it is
 *  still called by. */
export function SegRadios<T extends string>({
  label,
  options,
  value,
  onPick,
  disabled = false,
  busy = false,
  glyphs,
}: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T | null;
  onPick: (value: T) => void;
  disabled?: boolean;
  /** Can't be picked from for a moment, and keeps the keyboard's place,
   *  which `disabled` loses: the caller ignores picks meanwhile. */
  busy?: boolean;
  glyphs?: Readonly<Record<T, ReactNode>>;
}) {
  const picked = options.findIndex(([id]) => id === value);
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map(([id, name], i) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={value === id}
          tabIndex={i === Math.max(picked, 0) ? 0 : -1}
          disabled={disabled}
          aria-disabled={busy || undefined}
          onClick={() => onPick(id)}
          onKeyDown={(e) => radioKeys(e, options, picked, ([next]) => onPick(next))}
          aria-label={glyphs ? name : undefined}
          title={glyphs ? name : undefined}
        >
          {glyphs ? glyphs[id] : name}
        </button>
      ))}
    </div>
  );
}

/** One of a few choices, side by side, under its label. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onPick,
}: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onPick: (value: T) => void;
}) {
  return (
    <div className="set-group">
      <span className="set-label">{label}</span>
      <SegRadios label={label} options={options} value={value} onPick={onPick} />
    </div>
  );
}
