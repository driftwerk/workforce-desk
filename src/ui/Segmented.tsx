import { radioKeys } from "./Dialog";

/** A few choices side by side as one radio group, the one picked (if any)
 *  pressed in: Tab reaches the picked one, and the arrow keys move the pick. */
export function SegRadios<T extends string>({
  label,
  options,
  value,
  onPick,
  disabled = false,
}: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T | null;
  onPick: (value: T) => void;
  disabled?: boolean;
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
          onClick={() => onPick(id)}
          onKeyDown={(e) => radioKeys(e, options, picked, ([next]) => onPick(next))}
        >
          {name}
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
