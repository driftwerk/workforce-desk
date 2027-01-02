import { Mentions, SessionNamed } from "../mentions/Mentions";
import { useId, useState } from "react";
import type { BriefGroup, BriefItem } from "../hub/types";
import { plainError } from "../ui/plainError";
import { settledAlready, useCards } from "./cards";
import { useInRoundup } from "./inRoundup";
import { hasLink, plainWords } from "./roundup";
import { settleHere, useSettled } from "./settled";
import { UNDO_LABEL, useUndo } from "./undo";
import { Rich } from "./Words";

// The boss's update said briefly: the sessions it touched, each a small
// label with its items under it, one line an item. A green ✓ is done, an
// amber ● is for you; why follows a dash, quieter. What's longer waits
// behind "more", Undo is faint until the line is hovered or focused, and
// what was settled since folds into one faint line.

/** Its words without a closing period: the line reads on after a dash. */
const clause = (s: string): string => s.trim().replace(/[.;:]+$/, "");

export function Brief({ groups }: { groups: readonly BriefGroup[] }) {
  return (
    <>
      {groups
        .filter((g) => g.items.length > 0)
        .map((g, i) => (
          <Group key={g.sessionId ?? `g${i}`} group={g} />
        ))}
    </>
  );
}

function Group({ group }: { group: BriefGroup }) {
  const [open, setOpen] = useState(false);
  const list = useId();
  // Settled as heard since it was posted: its ids, joined, so the line
  // draws again only when one of its own is settled.
  const heard = useSettled((s) =>
    group.items
      .filter((i) => !i.settledBy && s.by[i.id])
      .map((i) => `${i.id}\u0001${s.by[i.id]}`)
      .join("\u0000"),
  );
  const heardBy = new Map(heard ? heard.split("\u0000").map((p) => p.split("\u0001") as [string, string]) : []);
  const byOf = (i: BriefItem) => i.settledBy ?? heardBy.get(i.id) ?? null;
  const live = group.items.filter((i) => !byOf(i));
  const settled = group.items.filter((i) => !!byOf(i));
  const bySession = settled.every((i) => byOf(i) === "session");
  const alone = group.leftAlone ?? 0;
  return (
    <section className="brief-group" aria-label={group.label}>
      <span className="brief-label">{group.sessionId ? <SessionNamed id={group.sessionId}>{group.label}</SessionNamed> : group.label}</span>
      <ul className="brief-items">
        {live.map((i) => (
          <Row key={i.id} item={i} />
        ))}
        {settled.length > 0 && (
          <li className="brief-row brief-settled">
            <span className="brief-mark" aria-hidden>
              ✓
            </span>
            <button type="button" className="link brief-fold" aria-expanded={open} aria-controls={list} onClick={() => setOpen((o) => !o)}>
              {bySession ? "Settled in the session" : "Settled"}
              {settled.length > 1 ? ` · ${settled.length}` : ""}
            </button>
          </li>
        )}
        {open && settled.length > 0 && (
          <li className="brief-settled-list" id={list}>
            <ul className="brief-items">
              {settled.map((i) => (
                <Row key={i.id} item={i} quiet />
              ))}
            </ul>
          </li>
        )}
        {alone > 0 && (
          <li className="brief-row brief-settled">
            <span className="brief-mark" aria-hidden />
            <span>{alone === 1 ? "Left it alone once" : `Left it alone ${alone} times`}</span>
          </li>
        )}
      </ul>
    </section>
  );
}

export function Row({ item, quiet = false }: { item: BriefItem; quiet?: boolean }) {
  const { cards } = useCards();
  const [more, setMore] = useState(false);
  const panel = useId();
  // In a roundup no markdown shows raw, and where a link goes is kept
  // behind "more".
  const inRoundup = useInRoundup();
  const words = (s: string) => clause(inRoundup ? plainWords(s) : s);
  const what = words(item.action);
  const linked = inRoundup ? [item.action, item.why ?? ""].filter(hasLink) : [];
  const detail = [...linked, item.detail ?? ""].filter(Boolean).join("\n\n");
  const forYou = item.kind === "forYou";
  const { undone, isUndone, fixed, busy, problem, undo, connected } = useUndo(item.id, false);
  const [marking, setMarking] = useState(false);
  const [markProblem, setMarkProblem] = useState<string | null>(null);
  const markDone = async () => {
    setMarking(true);
    setMarkProblem(null);
    try {
      await cards().doneItem(item.id);
      // Off your list: it folds with what else was settled.
      settleHere(item.id, "you");
      return;
    } catch (e) {
      // Settled already, or gone: it is off your list either way.
      if (settledAlready(e)) return settleHere(item.id, "you");
      setMarkProblem(plainError(e));
    }
    setMarking(false);
  };
  const open = forYou && !quiet;
  const mark = open ? "●" : "✓";
  const tone = quiet ? "faint" : forYou ? "for-you" : "done";
  const said = problem ?? markProblem;
  return (
    <li className={`brief-row${quiet ? " is-quiet" : ""}`}>
      <span className={`brief-mark ${tone}`} aria-label={open ? "For you" : "Done"} role="img">
        {mark}
      </span>
      <span className="brief-text">
        <span className={`brief-action${isUndone ? " dec-undone" : ""}`}>
          <Mentions text={what} />
        </span>
        {item.why && (
          <span className="brief-why">
            {" — "}
            <Mentions text={words(item.why)} />
          </span>
        )}
        {detail && (
          <button type="button" className="link brief-more" aria-expanded={more} aria-controls={panel} aria-label={`${more ? "Less" : "More"}: ${what}`} onClick={() => setMore((m) => !m)}>
            {more ? "less" : "more"}
          </button>
        )}
        {isUndone && (
          <span className="faint small" role="status">
            {" "}
            {undone ? `Undone: ${undone}.` : "Undone."}
          </span>
        )}
        {said && (
          <span className="small state-blocked" role="alert">
            {" "}
            {said}
          </span>
        )}
      </span>
      <span className="brief-tools">
        {!forYou && !quiet && !isUndone && item.undo && !fixed && (
          <button type="button" className="link" aria-label={`${UNDO_LABEL[item.undo]}: ${what}`} disabled={busy || !connected} onClick={() => void undo()}>
            {UNDO_LABEL[item.undo]}
          </button>
        )}
        {open && (
          <button type="button" className="link brief-done" aria-label={`Done: ${what}`} disabled={marking || !connected} onClick={() => void markDone()}>
            Done
          </button>
        )}
      </span>
      {more && detail && (
        <div className="brief-detail" id={panel}>
          {inRoundup ? <Rich text={detail} /> : <Mentions text={detail} />}
        </div>
      )}
    </li>
  );
}
