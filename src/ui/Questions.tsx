import { useId, type ReactNode } from "react";

// A card's questions, one row each with its answers as chips: Act fully's
// directives, and a form the boss asks on one card.

/** One answer a question offers, by what it is known by. */
export interface ChipOption {
  key: string;
  label: string;
}

type Label = { "aria-labelledby": string } | { "aria-label": string };

/** Chips taking one answer (`value`, the one chosen), or several (`many`,
 *  every one chosen): `onPick` is given the one pressed. */
type Picking = { many?: false; value: string | null } | { many: true; value: readonly string[] };

/** Answers as chips, each offered once. One answer: one radio group, where a tap or Space or
 *  Enter chooses one, the arrow keys (and Home and End) move to the next
 *  and choose it, as radios do, and only the chosen one is a tab stop.
 *  Several: one checkbox each, a tap choosing it or letting it go. The
 *  chips stay focusable while a choice is saved, so the keyboard never
 *  loses its place. */
export function Chips({
  options,
  onPick,
  offline,
  ...rest
}: {
  options: readonly ChipOption[];
  onPick: (key: string) => void;
  offline: boolean;
} & Picking &
  Label) {
  const { many, value, ...label } = rest;
  const shown = options.filter((o, i) => options.findIndex((p) => p.key === o.key) === i);
  if (many)
    return (
      <span className="chip-row" role="group" {...label}>
        {shown.map((o, i) => (
          <button
            key={`${i}:${o.key}`}
            type="button"
            role="checkbox"
            className={value.includes(o.key) ? "chip-btn on" : "chip-btn"}
            aria-checked={value.includes(o.key)}
            disabled={offline}
            onClick={() => onPick(o.key)}
          >
            {o.label}
          </button>
        ))}
      </span>
    );
  const on = shown.findIndex((o) => o.key === value);
  const keys = (e: React.KeyboardEvent<HTMLButtonElement>, at: number) => {
    const n = shown.length;
    const to = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: n - 1 }[e.key];
    if (to === undefined || offline) return;
    e.preventDefault();
    const next = (to + n) % n;
    e.currentTarget.closest('[role="radiogroup"]')?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
    onPick(shown[next]!.key);
  };
  return (
    <span className="chip-row" role="radiogroup" {...label}>
      {shown.map((o, i) => (
        <button
          key={`${i}:${o.key}`}
          type="button"
          role="radio"
          className={o.key === value ? "chip-btn on" : "chip-btn"}
          aria-checked={o.key === value}
          tabIndex={(on < 0 ? i === 0 : i === on) ? 0 : -1}
          disabled={offline}
          onClick={() => onPick(o.key)}
          onKeyDown={(e) => keys(e, i)}
        >
          {o.label}
        </button>
      ))}
    </span>
  );
}

/** One question's row: the question, and how it is answered (`answer`,
 *  given the question's id to be labelled by), with what is said of it
 *  after. */
export function QuestionRow({ question, answer, children }: { question: string; answer: (labelledBy: string) => ReactNode; children?: ReactNode }) {
  const id = `${useId()}-q`;
  return (
    <li className="dir-row">
      <span className="dir-q" id={id}>
        {question}
      </span>
      {answer(id)}
      {children}
    </li>
  );
}
