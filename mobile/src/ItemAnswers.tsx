import { useId, useState, type ReactNode } from "react";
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

const Beside = ({ children }: { children: ReactNode }) => <div className="beside">{children}</div>;

export const ItemWords = ({ item }: { item: Item }) => (
  <>
    {item.what && <p>{item.what}</p>}
    {item.why && <p className="muted">{item.why}</p>}
    {item.holdingUp && <p className="muted">Holding up: {item.holdingUp}</p>}
  </>
);

/** The answers `item` takes; `inline`, where it stands among other things
 *  rather than on a page of its own. */
export function ItemAnswers({ computer, item, at, inline = false, giving: { busy, away, settle } }: { computer: Computer; item: Item; at: string; inline?: boolean; giving: Giving }) {
  const [picked, pick] = useState<string | null>(item.choices.find((c) => c.suggested)?.label ?? null);
  const group = useId();
  const act = (what: NeedAct) => settle(actOn(computer.id, at, item, what));
  const decidedOnly = !!(item.approval || item.plan || item.talk || item.draft);
  const elsewhere = decidedOnly || !!item.session;
  const chosen = item.choices.some((c) => c.label === picked) ? picked : null;
  const Last = inline ? Beside : Foot;
  return (
    <>
      {elsewhere && <UseComputer>Answer this in Desk on {computer.name}.</UseComputer>}
      {!elsewhere && item.choices.length > 0 && (
        <fieldset className="choices" disabled={busy || away}>
          <legend className="heading">Your answer</legend>
          {item.choices.map((c) => (
            <label key={c.label} className="card choice">
              <input type="radio" name={group} checked={chosen === c.label} onChange={() => pick(c.label)} />
              <span>
                <b>{c.label}</b>
                {c.suggested && <span className="suggested">Suggested</span>}
                {c.then && <span className="muted">{c.then}</span>}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="beside">
        <Button busy={busy} disabled={away} onPress={() => act({ act: "snooze", until: "tomorrow" })}>
          Tomorrow
        </Button>
        {!decidedOnly && (
          <Button busy={busy} disabled={away} onPress={() => act({ act: "dismiss" })}>
            Dismiss
          </Button>
        )}
      </div>
      {!elsewhere && (item.choices.length > 0 || item.forYou) && (
        <Last>
          {item.choices.length > 0 && (
            <Button kind="main" busy={busy} disabled={away || !chosen} onPress={() => chosen && act({ act: "answer", answer: chosen })}>
              Answer
            </Button>
          )}
          {item.forYou && (
            <Button kind={item.choices.length > 0 ? "plain" : "main"} busy={busy} disabled={away} onPress={() => act({ act: "done" })}>
              Done
            </Button>
          )}
        </Last>
      )}
    </>
  );
}
