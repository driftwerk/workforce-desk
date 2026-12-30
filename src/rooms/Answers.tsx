import { useContext, useEffect, useState } from "react";
import { useChat } from "../chat/store";
import { openInMain } from "../grids/elsewhere";
import type { AnswerOption } from "../hub/types";
import { lookForNeed, untilLookedAgain, useNeedsYou } from "../needs/store";
import { turnsDown } from "../needs/waiting";
import { plainError } from "../ui/plainError";
import { CardsOn, settledAlready, useCards } from "./cards";
import { useInRoundup } from "./inRoundup";
import { plainWords } from "./roundup";

// The answers to what a boss asks, pressed wherever it is asked: the chat's
// update and question, and a plan's card.

/** The answers, each with whether it is the one recommended: as the hub
 *  says, or the only one the recommendation's words name. */
export function answerOptions(
  options: readonly AnswerOption[],
  recommendation?: string | null,
  /** The hub laid them out (`needsYou`): it says of each, so no guess
   *  over its "none". */
  told = false,
): { label: string; recommended: boolean }[] {
  const said = options.map((o) => (typeof o === "string" ? { label: o, recommended: false } : { label: o.label, recommended: !!o.recommended }));
  if (told || said.some((o) => o.recommended)) return said;
  const labels = said.map((o) => o.label);
  const best = recommended(labels, recommendation) ?? closest(labels, recommendation);
  return said.map((o) => ({ ...o, recommended: o.label === best }));
}

const words = (s: string): string[] =>
  plain(s)
    .split(" ")
    .filter((w) => w.length > 2);

/** The option most of whose words the recommendation says, when it clearly
 *  leads every other: most of its words said, and a third more of them
 *  than the next. None when it's close: a wrong button lit is worse than
 *  none. */
export function closest(options: readonly string[], recommendation?: string | null): string | null {
  const said = new Set(words(recommendation ?? ""));
  if (!said.size) return null;
  const scored = options
    .map((o) => {
      const w = words(o);
      return { o, score: w.length ? w.filter((x) => said.has(x)).length / w.length : 0 };
    })
    .sort((a, b) => b.score - a.score);
  const [first, second] = scored;
  if (!first || first.score < 0.6) return null;
  return !second || first.score - second.score >= 0.34 ? first.o : null;
}

const plain = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** The one of `options` the boss recommends: the one its recommendation
 *  is, or the only one its words name ("I'd rewrite saved copies, so …"
 *  names "Rewrite saved copies"); none when they name several or none. */
export function recommended(options: readonly string[], recommendation?: string | null): string | null {
  const r = recommendation ? plain(recommendation) : "";
  if (!r) return null;
  const exact = options.find((o) => plain(o) === r);
  if (exact) return exact;
  const named = options.filter((o) => {
    const p = plain(o);
    return p.length > 0 && ` ${r} `.includes(` ${p} `);
  });
  return named.length === 1 ? named[0]! : null;
}

/** The hub's answers that say only that it was answered. */
const ACKNOWLEDGED: ReadonlySet<string> = new Set(["Answered.", "Sent."]);

/** What is said once you answer `label`, with what the hub says came of it
 *  when that is more than that it was answered ("Going on. New work starts
 *  past your limit until Fri 14:00."). */
export const answeredText = (label: string, done: string): string => {
  const said = done.trim();
  if (!said || ACKNOWLEDGED.has(said)) return `You answered: ${label}`;
  return `You answered: ${label}${/[.!?]$/.test(label) ? "" : "."} ${said}`;
};

// What you settled here, by decision and by item, for as long as Desk
// runs: a row drawn again (scrolled away and back) says so at once, as the
// hub would when asked again.
export const settledHere = new Map<string, string>();
const heldHere = new Set<string>();
/** Answers that offer "Always", by item: the answer given. */
const offerHere = new Map<string, string>();
/** What came of an "Always" or "Just this time", by item. */
const alwaysHere = new Map<string, string>();

const labelOf = (o: AnswerOption): string => (typeof o === "string" ? o : o.label);

/** The answer only a request to talk is offered with, as an older hub puts
 *  it in the chat. */
const FOR_THE_PAIR = "allow for this pair";

/** Whether item `id`, offered `options`, is an agent's request to talk, and
 *  what opens it: its hub's Needs you list says so, or its answers do. One
 *  that may only be turned down says nothing itself, so its hub's list is
 *  read for it. */
const useTalkAsked = (id: string, options: readonly AnswerOption[]): { talk: boolean; open: (() => void) | null } => {
  const on = useContext(CardsOn);
  const hubId = useChat((s) => (on ? s.hubs.find((h) => h.id === on) : s.hubs.find((h) => h.local))?.id);
  const listed = useNeedsYou((s) => !!hubId && !!s.items[hubId]?.some((n) => n.id === id && n.talk));
  const onlyNo = options.length > 0 && options.every((o) => turnsDown(labelOf(o)));
  useEffect(() => {
    if (!hubId || !onlyNo) return;
    let drawn = true;
    const look = async () => {
      while (drawn && (await lookForNeed(hubId, id))) await untilLookedAgain(hubId);
    };
    void look();
    return () => {
      drawn = false;
    };
  }, [hubId, onlyNo, id]);
  return {
    talk: listed || options.some((o) => labelOf(o).trim().toLowerCase() === FOR_THE_PAIR),
    open: hubId ? () => openInMain({ kind: "need", hubId, id }) : null,
  };
};

/** The answers to what the boss asked: settled on its hub when pressed,
 *  the recommended one filled amber, the rest outlined, and Hold, which
 *  leaves it open for later. Drop on one set aside. One `offered`, which
 *  nothing waits on, has no Hold: its first answer filled, the rest
 *  quiet. A request to talk is only turned down here: its own card, which
 *  says what the other agent may do, is what allows it. */
export function Answers({
  id,
  label,
  options,
  recommendation,
  parked,
  generalizes,
  told,
  offered = false,
}: {
  id: string;
  /** What it answers, for a screen reader: an update may hold several. */
  label: string;
  options: readonly AnswerOption[];
  recommendation?: string | null;
  parked?: boolean;
  /** The kind of case an answer would settle from then on: offered as
   *  "Always" once it's answered. */
  generalizes?: string | null;
  told?: boolean;
  offered?: boolean;
}) {
  const { cards, connected } = useCards();
  const inRoundup = useInRoundup();
  const { talk, open } = useTalkAsked(id, options);
  const [offer, setOfferHere] = useState<string | null>(offerHere.get(id) ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  const [held, setHeldHere] = useState(heldHere.has(id));
  const setHeld = (on: boolean) => {
    if (on) heldHere.add(id);
    else heldHere.delete(id);
    setHeldHere(on);
  };
  const [settled, setSettledHere] = useState<string | null>(settledHere.get(id) ?? null);
  const setSettled = (said: string) => {
    settledHere.set(id, said);
    setSettledHere(said);
  };
  const [problem, setProblem] = useState<string | null>(null);
  // Asked with nothing to press: answered in your own words.
  if (!options.length && !parked) return <p className="faint small">Answer in this chat.</p>;
  if (settled)
    return (
      <>
        <p className="faint small" role="status">
          {settled}
        </p>
        {offer && generalizes && <Always id={id} when={generalizes} then={offer} />}
      </>
    );
  if (held)
    return (
      <p className="faint small" role="status">
        Left open. Nothing was sent.{" "}
        <button type="button" className="link small" onClick={() => setHeld(false)}>
          Answer now
        </button>
      </p>
    );
  const act = async (what: string, run: () => Promise<string>, answer?: string) => {
    setBusy(what);
    setProblem(null);
    try {
      const said = await run();
      if (answer && generalizes?.trim()) {
        offerHere.set(id, answer);
        setOfferHere(answer);
      }
      setSettled(said);
    } catch (e) {
      if (settledAlready(e)) setSettled("Already settled.");
      else setProblem(plainError(e));
    }
    setBusy(null);
  };
  const answers = answerOptions(talk ? options.filter((o) => turnsDown(labelOf(o))) : options, recommendation, told);
  return (
    <>
      <div className="dm-inline" role="group" aria-label={`Your answer: ${label}`}>
        {talk && open && (
          <button type="button" className="btn btn-sm btn-blocked" onClick={open}>
            Open the request to allow it
          </button>
        )}
        {answers.map((o, i) => (
          <button
            key={o.label}
            type="button"
            className={`btn btn-sm${offered ? (i === 0 ? " btn-signal" : " btn-ghost") : o.recommended ? " btn-blocked" : ""}`}
            disabled={busy !== null || !connected}
            onClick={() => void act(o.label, () => cards().answerItem(id, o.label).then((r) => answeredText(o.label, r.done)), o.label)}
          >
            {inRoundup ? plainWords(o.label) : o.label}
          </button>
        ))}
        {answers.length > 0 && !offered && (
          <button type="button" className="link needs-hold" disabled={busy !== null} onClick={() => setHeld(true)}>
            Hold, I'll look
          </button>
        )}
        {parked && (
          <button
            type="button"
            className="link small"
            aria-label={`Drop: ${label}`}
            disabled={busy !== null || !connected}
            onClick={() => void act("drop", () => cards().dropItem(id).then(() => "Dropped."))}
          >
            Drop
          </button>
        )}
      </div>
      {problem && (
        <p className="small state-blocked" role="alert">
          {problem}
        </p>
      )}
    </>
  );
}

/** Its first letter small, unless it starts a word in capitals ("CI"). */
const lowerFirst = (s: string): string => (/^[A-Z](?![A-Z])/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);

/** After an answer: "Always do this when …? Always · Just this time".
 *  Always keeps it as a preference, listed in the boss's settings. */
function Always({ id, when, then }: { id: string; when: string; then: string }) {
  const { cards, connected } = useCards();
  const [said, setSaidHere] = useState<string | null>(alwaysHere.get(id) ?? null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const setSaid = (s: string) => {
    alwaysHere.set(id, s);
    setSaidHere(s);
  };
  const plainWhen = lowerFirst(when.trim().replace(/^(when(ever)?|if)\s+/i, "").replace(/[.?:,]+$/, ""));
  if (said) return <p className="faint small">{said}</p>;
  const always = async () => {
    setBusy(true);
    setProblem(null);
    try {
      // The hub keeps it from the item (its boss, where it holds, the rule
      // in words) and says it back.
      const r = await cards().alwaysItem(id, then);
      setSaid(`${r.done} It’s in the boss’s settings, to change or forget.`);
    } catch (e) {
      // Dropped or gone since: nothing left to keep.
      if (settledAlready(e)) setSaid("Already settled.");
      else setProblem(plainError(e));
    }
    setBusy(false);
  };
  return (
    <p className="small" role="group" aria-label="Always or just this time">
      <span className="muted">Always do this when {plainWhen}?</span>{" "}
      <button type="button" className="link dec-undo" disabled={busy || !connected} onClick={() => void always()}>
        Always
      </button>
      <span className="faint"> · </span>
      <button type="button" className="link" disabled={busy} onClick={() => setSaid("Just this time.")}>
        Just this time
      </button>
      {problem && (
        <span className="state-blocked" role="alert">
          {" "}
          {problem}
        </span>
      )}
    </p>
  );
}
