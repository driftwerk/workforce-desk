import { moveScopesFor, SCOPE_NAMES } from "./acting";
import type { Calendar, Occurrence, Scope } from "./api";
import { savesTo } from "./EventForm";

/** Which of a repeating event's occurrences a drag moves: this one, this
 *  and the ones after it (not on Google), or all of them (not in Apple
 *  Calendar). */
export function MoveChoice({ occurrence, calendar, onPick }: { occurrence: Occurrence; calendar: Calendar; onPick: (scope: Scope) => void }) {
  return (
    <div className="cal-pop">
      <b className="cal-pop-title">Move {occurrence.title}</b>
      <span className="small muted">It repeats. Which of its events move?</span>
      <div className="cal-pop-acts">
        {moveScopesFor(calendar).map((s) => (
          <button key={s} type="button" className="btn btn-sm" onClick={() => onPick(s)}>
            {SCOPE_NAMES[s]}
          </button>
        ))}
      </div>
      {calendar.source.kind !== "desk" && <span className="small faint">{savesTo(calendar)}</span>}
    </div>
  );
}
