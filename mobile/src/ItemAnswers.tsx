import type { ReactNode } from "react";
import type { Need as Item, NeedAct } from "../../src/needs/api";
import { actOn, type Answered } from "./live";
import type { Computer } from "./native";
import { Button, Foot } from "./ui";

/** What stands in the way of an answer, and what follows one. */
export interface Giving {
  busy: boolean;
  away: boolean;
  settle: (answer: Promise<boolean>) => void;
}

export const UseComputer = ({ children }: { children: ReactNode }) => (
  <section className="card">
    <p>{children}</p>
  </section>
);

export const Beside = ({ children }: { children: ReactNode }) => <div className="beside">{children}</div>;

/** Why an answer takes the computer: a line on a card, else its own card. */
export const TakesComputer = ({ inline, children }: { inline: boolean; children: ReactNode }) =>
  inline ? <p className="muted">{children}</p> : <UseComputer>{children}</UseComputer>;

/** What is said in place of answers of something in a workspace: only Desk on
 *  a computer gives those. */
export const ANSWERED_THERE = "Answer it in Desk on your computer.";

/** Brings back now what `item` put off. */
export const Wake = ({ computer, item, at, giving: { busy, away, settle } }: { computer: Computer; item: Item; at: string; giving: Giving }) => (
  <Button busy={busy} disabled={away} onPress={() => settle(actOn(computer.id, at, item, { act: "wake" }))}>
    Wake
  </Button>
);

export const ItemWords = ({ item }: { item: Item }) => (
  <>
    {item.what && <p>{item.what}</p>}
    {item.why && <p className="muted">{item.why}</p>}
    {item.holdingUp && <p className="muted">Holding up: {item.holdingUp}</p>}
  </>
);

/** Whether `item` is settled only by its own decision (its choices), never
 *  put aside as not needed. */
const decidedOnly = (item: Item): boolean => !!(item.approval || item.plan || item.talk || item.draft);

/** Whether a yes to `item` is only the computer's to give: a plan, a
 *  request to talk or a draft, which a phone may only turn down. */
const yesThere = (item: Item): boolean => !!(item.plan || item.talk || item.draft);

/** The words, as its hub gives them, that turn down a plan, a request to
 *  talk or a draft. */
const TURNS_DOWN: ReadonlySet<string> = new Set(["no", "deny", "keep the plan as it is", "don't send"]);

const turnsDown = (label: string): boolean => TURNS_DOWN.has(label.trim().replace(/\.$/, "").replaceAll("’", "'").toLowerCase());

/** The choices of `item` a phone may give: all of them, but only those
 *  that turn it down where a yes is the computer's. */
const phoneChoices = (item: Item): Item["choices"] => (yesThere(item) ? item.choices.filter((c) => turnsDown(c.label)) : item.choices);

/** The answers `item` takes, each given in one tap: its choices, the one
 *  Desk suggests first among equals, and Done for what only the person
 *  does. `inline`, where it stands among other things rather than on a
 *  page of its own; `brief`, on a card of the list, without putting it off.
 *  What its computer said of an answer it took there (`how`) shows. */
export function ItemAnswers({
  computer,
  item,
  at,
  how,
  inline = false,
  brief = false,
  giving: { busy, away, settle },
}: {
  computer: Computer;
  item: Item;
  at: string;
  how: Answered | undefined;
  inline?: boolean;
  brief?: boolean;
  giving: Giving;
}) {
  const act = (what: NeedAct) => settle(actOn(computer.id, at, item, what));
  const Last = inline || brief ? Beside : Foot;
  const choices = phoneChoices(item);
  const yesElsewhere = choices.length < item.choices.length;
  const why =
    how?.state === "useComputer"
      ? how.why
      : yesElsewhere
        ? `Saying yes to this takes Desk on ${computer.name}${choices.length ? "; saying no works here" : ""}.`
        : null;
  return (
    <>
      {why && <TakesComputer inline={inline || brief}>{why}</TakesComputer>}
      {choices.length > 0 && (
        <div className="choices" role="group" aria-label="Your answer">
          {choices.map((c) => (
            <button
              key={c.label}
              type="button"
              className={c.suggested ? "card choice suggests" : "card choice"}
              disabled={busy || away}
              aria-busy={busy}
              onClick={() => act({ act: "answer", answer: c.label })}
            >
              <b>{c.label}</b>
              {c.suggested && <span className="suggested">Suggested</span>}
              {c.then && <span className="muted">{c.then}</span>}
            </button>
          ))}
        </div>
      )}
      {!inline && !brief && item.choices.length === 0 && !item.forYou && <UseComputer>Answer this in Desk on {computer.name}.</UseComputer>}
      {!brief && (
        <div className="beside">
          <Button busy={busy} disabled={away} onPress={() => act({ act: "snooze", until: "tomorrow" })}>
            Tomorrow
          </Button>
          {!decidedOnly(item) && (
            <Button busy={busy} disabled={away} onPress={() => act({ act: "dismiss" })}>
              Dismiss
            </Button>
          )}
        </div>
      )}
      {item.forYou && (
        <Last>
          <Button kind={choices.length > 0 ? "plain" : "main"} busy={busy} disabled={away} onPress={() => act({ act: "done" })}>
            Done
          </Button>
        </Last>
      )}
    </>
  );
}
