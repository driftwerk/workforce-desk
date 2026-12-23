import type { PermissionChoice } from "./types";

// A helper's ask to use the tools it declares, as Desk shows it wherever it
// is asked: on its card in a conversation, and on a feed or widget waiting
// for it. Allow lets it for you, an admin's "Allow for everyone" for every
// user, and No leaves it as it is.

/** What one of a grant ask's answers decides. */
export const GRANT_CHOICES = {
  no: "deny_once",
  allow: "allow_once",
  everyone: "allow_always",
} as const satisfies Record<string, PermissionChoice>;

/** One of a grant ask's answers. */
export type GrantChoice = (typeof GRANT_CHOICES)[keyof typeof GRANT_CHOICES];

/** What a grant ask says it may do, a line each. */
export function GrantLines({ lines }: { lines: readonly string[] }) {
  return (
    <div className="approval-lines small">
      {lines.map((l) => (
        <span key={l}>{l}</span>
      ))}
    </div>
  );
}

/** A grant ask's answers: No, Allow, and Allow for everyone when you may
 *  give it (`everyone`). */
export function GrantButtons({ everyone, busy, onAnswer }: { everyone: boolean; busy: boolean; onAnswer: (choice: GrantChoice) => void }) {
  return (
    <span className="dm-action-buttons approval-buttons">
      <button type="button" className="btn btn-ghost" aria-disabled={busy} onClick={() => onAnswer(GRANT_CHOICES.no)}>
        No
      </button>
      {everyone && (
        <button type="button" className="btn" aria-disabled={busy} onClick={() => onAnswer(GRANT_CHOICES.everyone)}>
          Allow for everyone
        </button>
      )}
      <button type="button" className="btn btn-approve" aria-disabled={busy} onClick={() => onAnswer(GRANT_CHOICES.allow)}>
        Allow
      </button>
    </span>
  );
}
