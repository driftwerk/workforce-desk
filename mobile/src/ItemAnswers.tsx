import type { ReactNode } from "react";
import type { Need as Item, NeedAct } from "../../src/needs/api";
import { actOn } from "./live";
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

/** The answers `item` takes, each given in one tap: its choices, the one
 *  Desk suggests first among equals, and Done for what only the person
 *  does. `inline`, where it stands among other things rather than on a
 *  page of its own; `brief`, on a card of the list, without putting it off. */
export function ItemAnswers({
  computer,
  item,
  at,
  inline = false,
  brief = false,
  giving: { busy, away, settle },
}: {
  computer: Computer;
  item: Item;
  at: string;
  inline?: boolean;
  brief?: boolean;
  giving: Giving;
}) {
  const act = (what: NeedAct) => settle(actOn(computer.id, at, item, what));
  const Last = inline || brief ? Beside : Foot;
  return (
    <>
      {item.choices.length > 0 && (
        <div className="choices" role="group" aria-label="Your answer">
          {item.choices.map((c) => (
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
          <Button kind={item.choices.length > 0 ? "plain" : "main"} busy={busy} disabled={away} onPress={() => act({ act: "done" })}>
            Done
          </Button>
        </Last>
      )}
    </>
  );
}
