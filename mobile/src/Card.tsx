import { useEffect, useRef, useState } from "react";
import type { ChatMessage } from "../../src/chat/types";
import type { Need as Item, NeedState } from "../../src/needs/api";
import { wouldBeListed, type CardOf } from "./cards";
import { ItemAnswers, ItemWords } from "./ItemAnswers";
import { readNeeds, useLive } from "./live";
import type { Computer } from "./native";
import { Button } from "./ui";
import { sameAsk, sameThing } from "./waiting";

/** Reads what waits on the person again when `cards` ask something their
 *  list doesn't have: those it still doesn't have after. */
export const useMissing = (computer: Computer, cards: ReadonlyMap<string, CardOf>): ReadonlySet<string> => {
  const items = useLive((s) => s.desks[computer.id]?.items);
  const read = useLive((s) => s.fresh[computer.id]?.needs === "read");
  const [looked, setLooked] = useState<readonly string[]>([]);
  const missing = [...cards.values()].flatMap((c) => (typeof c === "object" && !items?.some((i) => i.id === c.item) ? c.item : []));
  const all = missing.join();
  const online = computer.link === "online";
  useEffect(() => {
    if (!all || !online) return;
    let current = true;
    void readNeeds(computer.id).then(() => current && setLooked(all.split(",")));
    return () => {
      current = false;
    };
  }, [computer.id, online, all]);
  return new Set(read ? missing.filter((id) => looked.includes(id)) : []);
};

/** What `message` asks of the person besides its words: answered here where
 *  it's an item of their list, else said where it can be. */
export function Card({ computer, message, card, missing }: { computer: Computer; message: ChatMessage; card: CardOf; missing: boolean }) {
  const id = typeof card === "object" ? card.item : null;
  const item = useLive((s) => (id ? s.desks[computer.id]?.items?.find((i) => i.id === id) : undefined));
  const failed = useLive((s) => s.fresh[computer.id]?.needs === "failed");
  if (item) return <Asked key={item.id} computer={computer} item={item} said={message.content} />;
  if (card === "needs") return <p className="muted">What still waits on you is in Needs you.</p>;
  if (card === "computer") return <p className="muted">The buttons for this are in Desk on {computer.name}.</p>;
  if (!wouldBeListed(message.at)) return null;
  if (missing) return <p className="muted">This isn’t in Needs you now. See it in Desk on {computer.name}.</p>;
  if (computer.link !== "online") return <p className="muted">You can answer this when {computer.name} is back.</p>;
  return failed ? <p className="muted">What waits on you couldn’t be read. Desk keeps trying.</p> : null;
}

const SETTLED: Record<Exclude<NeedState, "open" | "snoozed">, string> = {
  answered: "Answered",
  dismissed: "Dismissed",
  delegated: "Left to Desk",
  done: "Done",
  resolved: "Settled",
};

const waits = ({ state }: Item): boolean => state === "open" || state === "snoozed";

/** What `item` says that isn't in the words `said` with it. */
const beyond = (said: string, { title, what }: Item): string => {
  if (!said.includes(title)) return what.startsWith(title) ? what : [title, what].filter(Boolean).join("\n\n");
  return what.startsWith(title) ? what.slice(title.length).trim() : said.includes(what) ? "" : what;
};

const asking = (item: Item) => ({ from: "list" as const, key: item.id, computer: "", since: item.since, item });

/** `item` as it was when the person first saw it here. One that changes
 *  meanwhile is answered only once it's shown again as it is. */
function Asked({ computer, item, said }: { computer: Computer; item: Item; said: string }) {
  const at = `list/${item.id}`;
  const how = useLive((s) => s.answers[`${computer.id}/${at}`]);
  const unread = useLive((s) => s.fresh[computer.id]?.needs !== "read");
  const inNeeds = useLive((s) => !!s.desks[computer.id]?.floor?.needs.some((n) => sameThing(item, n)));
  const [seen, see] = useState(item);
  const [given, give] = useState(false);
  const box = useRef<HTMLElement>(null);
  const open = waits(item);
  useEffect(() => {
    if (given && !open) box.current?.focus();
  }, [given, open]);
  const answers = () => {
    if (inNeeds) return <p className="muted">Answer this in Needs you.</p>;
    if (given && unread) return <p className="muted">Your answer was sent.</p>;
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
        {choices.length === 0 && !forYou && !(session || approval || plan || talk || draft) && <p>To answer, write a message here.</p>}
        <ItemAnswers
          key={seen.revision}
          inline
          computer={computer}
          item={seen}
          at={at}
          giving={{ busy: how?.state === "sending", away: computer.link !== "online", settle: (answer) => void answer.then((done) => done && give(true)) }}
        />
      </>
    );
  };
  return (
    <section className="in-chat" aria-label={seen.title} ref={box} tabIndex={-1}>
      {open ? (
        <>
          <ItemWords item={{ ...seen, what: beyond(said, seen) }} />
          {how?.state === "failed" && (
            <p className="problem" role="alert">
              {how.why}
            </p>
          )}
          {answers()}
        </>
      ) : (
        <p className="muted">{item.result || SETTLED[item.state as keyof typeof SETTLED] || "Settled"}</p>
      )}
    </section>
  );
}
