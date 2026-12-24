import type { Directive } from "@workforce/rich";
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { BatchCard } from "../chat/BatchCard";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { plainError } from "../ui/plainError";
import { calendarsOf, type FreeAnswer, type Slot } from "./api";
import { useCardAct } from "./cardAct";
import { calColour } from "./colour";
import { cardAsk, freeAskOf, hoursOf, pickedSpan, scopeOf, spanText, strips, targetOf, type CardAsk, type Strip } from "./freeTime";
import { longDayName, timeIn, wall } from "./layout";
import { calendarsHub, openFreeOn, readCalendars, READ_EVERY_MS, useCalendars, viewerZone } from "./store";
import "../styles/calendars.css";

// Free time an agent shows in its reply (`calendar.show`), drawn live from
// the calendars on Desk's own hub: a strip a day of your busy times, your
// teammates' and the times free for everyone, to hold or invite them to.

/** The directive an agent shows free time with. */
export const CALENDAR_DIRECTIVES = ["calendar"] as const;

/** A free-time card's directive drawn: a leaf only. */
export const calendarDirective = (d: Directive): ReactNode => (d.kind === "leaf" ? <FreeCard attributes={d.attributes} label={d.labelText.trim()} /> : null);

const pct = (n: number): string => `${n}%`;
const placed = (p: { left: number; width: number }): CSSProperties => ({ left: pct(p.left), width: pct(p.width) });

function Note({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="cal-card" aria-label={label || "Free time"}>
      <p className="small muted cal-card-note">{children}</p>
    </section>
  );
}

export function FreeCard({ attributes, label }: { attributes: Readonly<Record<string, string>>; label: string }) {
  const said = JSON.stringify(attributes);
  const ask = useMemo(() => cardAsk(JSON.parse(said) as Record<string, string>), [said]);
  const hub = useChat(calendarsHub);
  if ("said" in ask) return <Note label={label}>{ask.said}</Note>;
  if (!hub) return <Note label={label}>Free time is read from the calendars on Desk’s own hub, which isn’t running just now.</Note>;
  if (Date.parse(ask.to) <= Date.now()) {
    const day = wall(Date.parse(ask.to) - 1, ask.zone).day;
    return <Note label={label}>This was for {longDayName(day)}, which has passed.</Note>;
  }
  return <Card ask={ask} label={label} hub={hub} />;
}

function StripView({ strip, picked, onPick }: { strip: Strip; picked: Slot | null; onPick: (slot: Slot) => void }) {
  return (
    <div className="cal-card-strip" style={{ "--rows": strip.rows.length } as CSSProperties}>
      <span />
      <div className="cal-card-hours" aria-hidden="true">
        {strip.hours.map((h) => (
          <span key={h.label} style={{ left: pct(h.left) }}>
            {h.label}
          </span>
        ))}
      </div>
      {strip.rows.map((row) => (
        <div key={row.who} className="cal-card-row">
          <div className="cal-card-who">
            <span className="cal-card-name">{row.who}</span>
            <span className="cal-card-sub">{row.sub}</span>
          </div>
          <div className="cal-card-lane">
            {row.spans.map((s, i) => (
              <span key={i} className={s.colour ? "cal-card-busy" : "cal-card-busy is-theirs"} style={{ ...placed(s), ...calColour(s.colour) }} title={s.title} />
            ))}
          </div>
        </div>
      ))}
      <div className="cal-card-picks">
        {strip.picks.map((p) => (
          <button key={p.slot.start} type="button" className="cal-card-free" style={placed(p)} aria-pressed={picked?.start === p.slot.start} aria-label={p.aria} onClick={() => onPick(p.slot)}>
            {p.label}
            <br />
            free
          </button>
        ))}
      </div>
    </div>
  );
}

function Card({ ask, label, hub }: { ask: CardAsk; label: string; hub: HubAccount }) {
  const calendars = useCalendars((s) => s.calendars);
  const views = useCalendars((s) => s.views);
  const listed = useCalendars((s) => s.listed);
  const seen = useCalendars((s) => s.seen);
  const [answer, setAnswer] = useState<FreeAnswer | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [picked, setPicked] = useState<Slot | null>(null);
  const [chosen, setChosen] = useState<string | undefined>(ask.calendar);
  const [now, setNow] = useState(Date.now);
  const acting = useCardAct(hub);

  useEffect(() => {
    if (!listed) void readCalendars().catch((e: unknown) => setProblem(plainError(e)));
  }, [listed]);

  useEffect(() => {
    let stale = false;
    const read = () =>
      calendarsOf(hub)
        .free(freeAskOf(ask))
        .then(
          (found) => {
            if (stale) return;
            setAnswer(found);
            setProblem(null);
            setNow(Date.now());
          },
          (e: unknown) => {
            if (!stale) setProblem(plainError(e));
          },
        );
    void read();
    const timer = setInterval(() => void read(), READ_EVERY_MS);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [hub, ask, seen]);

  const scope = useMemo(() => scopeOf(ask, calendars, views), [ask, calendars, views]);
  const drawn = useMemo(() => strips(ask, answer, scope, now), [ask, answer, scope, now]);
  const picks = drawn.flatMap((s) => s.picks.map((p) => p.slot));
  const pick = picked && picks.some((s) => s.start === picked.start) ? picked : (picks[0] ?? null);
  const target = targetOf(calendars, chosen);
  const writable = calendars.filter((c) => c.writable && c.source.kind !== "ics");
  const span = pick ? pickedSpan(pick, ask.minutes) : null;
  const { start, end } = hoursOf(ask, answer);
  const elsewhere = ask.zone !== viewerZone();
  const inviting = ask.people.length > 0;
  const onGoogle = target?.source.kind === "google";
  const unseen = answer?.teammates.flatMap((t) => (t.problem ? [t.problem] : [])) ?? [];
  const note =
    problem ??
    (answer
      ? [...(picks.length ? [] : [`No free time of ${ask.minutes} minutes${inviting ? " for everyone" : ""} then.`]), ...unseen, ...answer.problems.map((p) => p.said)].join(" ")
      : "Reading your calendars…");
  const when = span ? `${timeIn(Date.parse(span.start), ask.zone)}–${timeIn(Date.parse(span.end), ask.zone)}` : null;
  const make = (invite: boolean) => {
    if (!span || !target) return;
    const title = ask.title ?? (invite ? "Meeting" : undefined);
    void acting.make(
      {
        create: {
          calendar: target.id,
          when: { start: span.start, end: span.end, zone: ask.zone },
          ...(title ? { title } : {}),
          ...(invite ? { invite: ask.people } : { hold: true }),
        },
      },
      invite ? `Invited ${ask.people.join(", ")} to ${spanText(span, ask.zone)} on ${target.name}.` : `Held ${spanText(span, ask.zone)} on ${target.name}.`,
    );
  };
  const legend = [
    ...scope.map((c) => ({ key: c.id, name: c.name, className: "cal-card-key", style: calColour(c.colour) })),
    ...(inviting ? [{ key: "theirs", name: "Teammates’ busy time", className: "cal-card-key is-theirs", style: {} }] : []),
    { key: "free", name: inviting ? "Free for everyone" : "Free", className: "cal-card-key is-free", style: {} },
  ];
  return (
    <section className="cal-card" aria-label={label || "Free time"}>
      {drawn.map((strip) => (
        <div key={strip.day} className="cal-card-day">
          <div className="cal-card-head">
            <b>
              {strip.name} · {start}–{end}
            </b>
            {elsewhere && <span className="small faint">times in {ask.zone}</span>}
          </div>
          <StripView strip={strip} picked={pick} onPick={setPicked} />
        </div>
      ))}
      <ul className="cal-card-legend">
        {legend.map((k) => (
          <li key={k.key}>
            <span className={k.className} style={k.style} aria-hidden="true" />
            {k.name}
          </li>
        ))}
      </ul>
      <p className="small muted cal-card-note" role="status">
        {note}
      </p>
      <div className="cal-card-actions">
        <button type="button" className="btn btn-sm btn-signal" disabled={!span || !target || acting.busy} onClick={() => make(false)}>
          {when ? `Hold ${when}` : "Hold"}
        </button>
        {inviting && (
          <button type="button" className="btn btn-sm" disabled={!span || !onGoogle || acting.busy} onClick={() => make(true)}>
            Send invite
          </button>
        )}
        {writable.length > 0 && (
          <label className="cal-card-on small muted">
            on
            <select value={target?.id ?? ""} onChange={(e) => setChosen(e.target.value)}>
              {writable.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <button type="button" className="btn btn-sm" onClick={() => openFreeOn(pick ? wall(Date.parse(pick.start), viewerZone()).day : (drawn[0]?.day ?? wall(Date.now(), viewerZone()).day))}>
          Open in Calendars
        </button>
      </div>
      {inviting && !onGoogle && target && <p className="small faint cal-card-hint">Invitations go from a Google calendar.</p>}
      {acting.problem && (
        <p className="small state-blocked" role="alert">
          {acting.problem}
        </p>
      )}
      {acting.card ? (
        <div className="cal-asking">
          <BatchCard hubId={hub.id} batch={acting.card} said={acting.said ?? ""} />
        </div>
      ) : (
        acting.said && (
          <div className="cal-done" role="status">
            <span>{acting.said}</span>
            {acting.undo && (
              <button type="button" className="btn btn-sm" disabled={acting.busy} onClick={() => void acting.undo()}>
                Undo
              </button>
            )}
          </div>
        )
      )}
    </section>
  );
}
