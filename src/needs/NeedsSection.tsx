import { useEffect, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { agoText } from "../board/ticketRich";
import { useChat } from "../chat/store";
import { usePlans } from "../crew/planStore";
import type { FloorNeed } from "../floor/merge";
import { NeedAnswers, openNeedAt } from "../floor/NeedRow";
import { useWhoName } from "../floor/Row";
import { ask as readFloor, useFloor, useFloorTick } from "../floor/store";
import { targetOf } from "../floor/target";
import { useDesk } from "../hub/store";
import { SideSection } from "../shell/SideSection";
import { Badge, needsYou } from "../ui/Badge";
import type { Need, NeedAct } from "./api";
import { useNeedsRead, useShown, type Shown } from "./shown";
import { heldKeyOf, needsHubs, needsMoved, openNeed, readAllNeeds, READ_EVERY_MS, settleNeed, undoNeed, useNeedsYou } from "./store";
import { backAt, KIND_LABEL } from "./words";
import "../styles/needs.css";

/** What a row says under its title: who it is from, what waits on it or
 *  what it is, and how long it has waited. */
export const rowMeta = (need: Need, now: number): string =>
  [
    need.source,
    need.state === "snoozed" && need.snoozedUntil ? `until ${backAt(need.snoozedUntil)}` : need.blocking ? "a session waits" : KIND_LABEL[need.kind],
    agoText(need.since, now).replace(/ ago$/, ""),
  ]
    .filter(Boolean)
    .join(" · ");

/** A need's own words, as its row titles it: a routed approval says what it
 *  wants to do. */
const askOf = (need: FloorNeed): string =>
  need.answer.kind === "decide" && (need.answer.at.kind === "routed" || need.answer.at.kind === "batch") ? `Wants to ${need.ask}` : need.ask;

/** Answers `need` of `hubId` as `act`, its floor read again after: the
 *  floor's copy of it goes with it. */
const settle = (hubId: string, need: Need, act: NeedAct): void => void settleNeed(hubId, need, act).finally(() => readFloor([hubId]));

/** What answers an item of the list, each in one click: its choices (Desk's
 *  suggestion first in weight), Done for what only you can do, and Wake for
 *  one snoozed. A plan of this computer's hub is looked at first, on its
 *  card. */
export function ItemAnswers({ hubId, need }: { hubId: string; need: Need }) {
  const refused = useNeedsYou((s) => s.refused[heldKeyOf(hubId, need.id)]);
  const local = useChat((s) => !!s.hubs.find((h) => h.id === hubId)?.local);
  const looked = usePlans((s) => !need.plan || !local || (s.seen[need.plan.id] ?? 0) >= need.plan.revision);
  return (
    <span className="need-row-acts">
      {need.state === "snoozed" ? (
        <button type="button" className="btn btn-sm" aria-label={`Wake ${need.title}`} onClick={() => settle(hubId, need, { act: "wake" })}>
          Wake
        </button>
      ) : (
        <>
          {looked ? (
            need.choices.map((c) => (
              <button
                key={c.label}
                type="button"
                className={`btn btn-sm${c.suggested ? " btn-signal" : ""}`}
                title={c.then}
                aria-label={`${c.label}: ${need.title}`}
                onClick={() => settle(hubId, need, { act: "answer", answer: c.label })}
              >
                {c.label}
              </button>
            ))
          ) : (
            <span className="small faint">Look at it first</span>
          )}
          {need.forYou && (
            <button type="button" className={`btn btn-sm${need.choices.length ? "" : " btn-signal"}`} aria-label={`Done: ${need.title}`} onClick={() => settle(hubId, need, { act: "done" })}>
              Done
            </button>
          )}
        </>
      )}
      {refused && (
        <span className="small state-blocked need-refused" role="alert">
          {refused}
        </span>
      )}
    </span>
  );
}

function Line({ title, meta, blocked, on, onOpen, children }: { title: string; meta: string; blocked: boolean; on?: boolean; onOpen?: () => void; children: ReactNode }) {
  return (
    <li className="gi-wrap side-item need-item">
      <button type="button" className={`gi need-row${on ? " on" : ""}`} aria-current={on ? "page" : undefined} disabled={!onOpen} onClick={onOpen}>
        <span className={`dot ${blocked ? "dot-blocked" : "dot-none"}`} aria-hidden="true" />
        <span className="need-row-text">
          <span className="gi-name">{title}</span>
          <span className="need-row-meta tiny faint">{meta}</span>
        </span>
      </button>
      {children}
    </li>
  );
}

/** A need a session or agent stopped on: it opens where it is, and is
 *  answered from its row, woken by the list's copy that put it off. */
function NeedLine({ need, item, snoozed, now }: { need: FloorNeed; item: Need | null; snoozed: boolean; now: number }) {
  const rooms = useDesk((s) => s.rooms);
  const name = useWhoName(need);
  const target = targetOf(need, rooms);
  const open = target ? () => openNeedAt(need, target) : item ? () => openNeed(need.hubId, item.id) : undefined;
  const what = snoozed && item?.snoozedUntil ? `until ${backAt(item.snoozedUntil)}` : need.kind === "approval" ? "Approval" : "Question";
  return (
    <Line title={askOf(need)} meta={[name, what, agoText(need.since, now).replace(/ ago$/, "")].join(" · ")} blocked={!snoozed} onOpen={open}>
      {snoozed && item ? <ItemAnswers hubId={need.hubId} need={item} /> : <NeedAnswers need={need} compact />}
    </Line>
  );
}

function ItemLine({ hubId, item, now }: { hubId: string; item: Need; now: number }) {
  const picked = useNeedsYou((s) => s.picked?.hubId === hubId && s.picked.id === item.id);
  const on = useDesk((s) => s.view === "needs") && picked;
  return (
    <Line title={item.title} meta={rowMeta(item, now)} blocked={item.blocking && item.state === "open"} on={on} onOpen={() => openNeed(hubId, item.id)}>
      <ItemAnswers hubId={hubId} need={item} />
    </Line>
  );
}

const Row = ({ shown: { hubId, need, item, snoozed }, now }: { shown: Shown; now: number }) =>
  need ? <NeedLine need={need} item={item} snoozed={snoozed} now={now} /> : <ItemLine hubId={hubId} item={item!} now={now} />;

function Group({ label, rows, now }: { label: string; rows: Shown[]; now: number }) {
  if (!rows.length) return null;
  return (
    <>
      <div className="sec-label need-group">{label}</div>
      <ul className="grp-items" aria-label={label}>
        {rows.map((s) => (
          <Row key={s.key} shown={s} now={now} />
        ))}
      </ul>
    </>
  );
}

/** What was just settled here, a while, with Undo. */
function Undoable() {
  const undoable = Object.entries(useNeedsYou((s) => s.undoable));
  const refused = useNeedsYou((s) => s.refused);
  if (!undoable.length) return null;
  return (
    <ul className="grp-items" aria-label="Just settled">
      {undoable.map(([key, h]) => (
        <li key={key} className="need-undo tiny">
          <span className="need-undo-text" role="status">
            <span aria-hidden="true">✓ </span>
            {h.need.result ?? h.need.title}
          </span>
          <button type="button" className="link" aria-label={`Undo: ${h.need.title}`} onClick={() => void undoNeed(h)}>
            Undo
          </button>
          {refused[key] && (
            <span className="state-blocked need-refused" role="alert">
              {refused[key]}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Reads again what couldn't be read of `hubId`. */
const tryAgain = (hubId: string): void => {
  const hub = useChat.getState().hubs.find((h) => h.id === hubId);
  if (hub) void needsMoved(hub);
  void useFloor.getState().load(hubId);
};

/** What waits on you, grouped: work it holds up, the rest, and what you
 *  snoozed folded at the bottom; what you just settled with Undo; each hub
 *  that couldn't be read, with Try again; and when every hub was read and
 *  nothing waits, that. */
export function NeedsList({ now }: { now: number }) {
  const shown = useShown();
  const { failed, known } = useNeedsRead();
  const [snoozedOpen, setSnoozedOpen] = useState(false);
  const open = shown.filter((s) => !s.snoozed);
  const snoozed = shown.filter((s) => s.snoozed);
  return (
    <>
      <Undoable />
      <Group label="Blocking work" rows={open.filter((s) => s.blocking)} now={now} />
      <Group label="Waiting on you" rows={open.filter((s) => !s.blocking)} now={now} />
      {snoozed.length > 0 && (
        <>
          <button type="button" className="link tiny need-snoozed-fold" aria-expanded={snoozedOpen} onClick={() => setSnoozedOpen(!snoozedOpen)}>
            {snoozedOpen ? "Hide" : "Show"} {snoozed.length} snoozed
          </button>
          {snoozedOpen && <Group label="Snoozed" rows={snoozed} now={now} />}
        </>
      )}
      {failed.map(({ hub, why }) => (
        <p key={hub.id} className="need-unread tiny" role="alert">
          <span className="state-blocked">Couldn’t read Needs you from {hub.label}.</span> <span className="faint">{why}</span>{" "}
          <button type="button" className="link" onClick={() => tryAgain(hub.id)}>
            Try again
          </button>
        </p>
      ))}
      {!open.length && !failed.length && <p className="need-none tiny faint">{known ? "Nothing needs you" : "Reading what needs you…"}</p>}
    </>
  );
}

/** Needs you, always at the top of the sidebar: what waits on you across
 *  your hubs. Read again once a minute and when Desk comes back to the
 *  front. */
export function NeedsSection() {
  const hubs = useChat(useShallow(needsHubs));
  const ids = hubs.map((h) => h.id).join(",");
  const count = useShown().filter((s) => !s.snoozed).length;
  const [now, setNow] = useState(() => Date.now());
  useFloorTick(true);
  useEffect(() => {
    const read = () => {
      setNow(Date.now());
      void readAllNeeds();
    };
    const every = setInterval(read, READ_EVERY_MS);
    window.addEventListener("focus", read);
    return () => {
      clearInterval(every);
      window.removeEventListener("focus", read);
    };
  }, [ids]);
  return (
    <SideSection id="needs" label="Needs you" className="needs-section" marks={count > 0 && <Badge count={count} says={needsYou(count)} tone="needs" />}>
      <NeedsList now={now} />
    </SideSection>
  );
}
