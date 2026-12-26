import { useEffect, useRef, useState } from "react";
import type { ChatMessage } from "../../src/chat/types";
import type { Need as Item, NeedState } from "../../src/needs/api";
import { wouldBeListed, type CardOf } from "./cards";
import { ItemAnswers, ItemWords } from "./ItemAnswers";
import { readNeeds, useLive } from "./live";
import type { Computer } from "./native";
import { isReached, isWorkspace, type Place } from "./places";
import { Button } from "./ui";
import { answersFor, sameThing, waits } from "../../src/needs/waiting";
import { Still } from "./Still";
import { askedOf, sameAsk } from "./waiting";

/** Reads what waits on the person again when `cards` ask something their
 *  list doesn't have: those it still doesn't have after. */
export const useMissing = (place: Place, cards: ReadonlyMap<string, CardOf>): ReadonlySet<string> => {
  const items = useLive((s) => s.desks[place.id]?.items);
  const read = useLive((s) => s.fresh[place.id]?.needs === "read");
  const [looked, setLooked] = useState<readonly string[]>([]);
  const missing = [...cards.values()].flatMap((c) => (typeof c === "object" && !items?.some((i) => i.id === c.item) ? c.item : []));
  const all = missing.join();
  const online = isReached(place);
  useEffect(() => {
    if (!all || !online) return;
    let current = true;
    void readNeeds(place.id).then(() => current && setLooked(all.split(",")));
    return () => {
      current = false;
    };
  }, [place.id, online, all]);
  return new Set(read ? missing.filter((id) => looked.includes(id)) : []);
};

/** What `message` asks of the person besides its words: answered here where
 *  it's an item of their list, else said where it can be. In a `writable`
 *  conversation, words answer too. */
export function Card({ place, message, card, missing, writable }: { place: Place; message: ChatMessage; card: CardOf; missing: boolean; writable: boolean }) {
  const id = typeof card === "object" ? card.item : null;
  const item = useLive((s) => (id ? s.desks[place.id]?.items?.find((i) => i.id === id) : undefined));
  const failed = useLive((s) => s.fresh[place.id]?.needs === "failed");
  if (isWorkspace(place)) return <p className="muted">The buttons for this are in Desk on your computer.</p>;
  if (item) return <Asked key={item.id} computer={place} item={item} said={message.content} here={writable && !message.pointer} />;
  if (card === "needs") return <p className="muted">What still waits on you is in Needs you.</p>;
  if (card === "computer") return <p className="muted">The buttons for this are in Desk on {place.name}.</p>;
  if (!wouldBeListed(message.at)) return null;
  if (missing) return <p className="muted">This isn’t in Needs you now. See it in Desk on {place.name}.</p>;
  if (!isReached(place)) return <p className="muted">You can answer this when {place.name} is back.</p>;
  return failed ? <p className="muted">What waits on you couldn’t be read. Desk keeps trying.</p> : null;
}

const SETTLED: Record<Exclude<NeedState, "open" | "snoozed">, string> = {
  answered: "Answered",
  dismissed: "Dismissed",
  delegated: "Left to Desk",
  done: "Done",
  resolved: "Settled",
};

/** What `item` says that isn't in the words `said` with it. */
const beyond = (said: string, { title, what }: Item): string => {
  if (!said.includes(title)) return what.startsWith(title) ? what : [title, what].filter(Boolean).join("\n\n");
  const rest = what.startsWith(title) ? what.slice(title.length) : null;
  if (rest === null || /^[\p{L}\p{N}]/u.test(rest)) return said.includes(what) ? "" : what;
  return rest.replace(/^[ .,:;!?…–—-]+/, "").trim();
};

const asking = (item: Item) => ({ from: "list" as const, item });

/** `item` as it was when the person first saw it. One that changes meanwhile
 *  is answered only once it's shown again as it is. Words written `here`
 *  answer it, or they don't. */
function Asked({ computer, item, said, here }: { computer: Computer; item: Item; said: string; here: boolean }) {
  const at = `list/${item.id}`;
  const how = useLive((s) => s.answers[`${computer.id}/${at}`]);
  const unread = useLive((s) => s.fresh[computer.id]?.needs !== "read");
  const inNeeds = useLive((s) => !!s.desks[computer.id]?.floor?.needs.some((n) => sameThing(item, n) && !answersFor(item, n)));
  const [seen, see] = useState(item);
  /** The item as it was when the person answered it, until it's read again. */
  const [given, give] = useState<Item | null>(null);
  const outcome = useRef<HTMLParagraphElement>(null);
  const open = waits(item);
  useEffect(() => {
    if (!given || given === item) return;
    // The button they pressed is gone: go on from what came of it, unless
    // they are elsewhere by now.
    if (!open && document.activeElement === document.body) outcome.current?.focus({ preventScroll: true });
    give(null);
  }, [given, item, open]);
  const answers = () => {
    if (inNeeds) return <p className="muted">Answer this in Needs you.</p>;
    if (given === item && unread) return <p className="muted">Sent to {computer.name}.</p>;
    if (!sameAsk(asking(seen), asking(item)))
      return (
        <>
          <p role="alert">This changed after it was shown here.</p>
          <Button kind="main" onPress={() => see(item)}>
            Show it as it is now
          </Button>
        </>
      );
    const { choices, forYou, session, approval, plan, talk, draft } = seen;
    return (
      <>
        {item.state === "snoozed" && <p className="muted">You put this off.</p>}
        {choices.length === 0 && !forYou && !(session || approval || plan || talk || draft) && <p>{here ? "To answer, write a message here." : `Answer this in Desk on ${computer.name}.`}</p>}
        <ItemAnswers
          key={seen.revision}
          inline
          computer={computer}
          item={seen}
          at={at}
          how={how}
          giving={{ busy: how?.state === "sending", away: computer.link !== "online", settle: (answer) => void answer.then((done) => done && give(item)) }}
        />
      </>
    );
  };
  return (
    <section className="in-chat" aria-label={seen.title}>
      {open ? (
        <>
          <ItemWords item={{ ...seen, what: beyond(said, seen) }} />
          {how?.state === "failed" && (
            <p className="problem" role="alert">
              {how.why}
            </p>
          )}
          <Still className="answers" asks={askedOf(asking(seen))}>
            {answers()}
          </Still>
        </>
      ) : (
        <p className="muted" ref={outcome} tabIndex={-1}>
          {item.result || SETTLED[item.state as keyof typeof SETTLED] || "Settled"}
        </p>
      )}
    </section>
  );
}
