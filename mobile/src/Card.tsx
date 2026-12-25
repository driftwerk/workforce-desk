import { useEffect, useState } from "react";
import { carriesCard } from "../../src/chat/cards";
import type { ChatMessage } from "../../src/chat/types";
import type { Need as Item, NeedState } from "../../src/needs/api";
import { ItemAnswers } from "./ItemAnswers";
import { readNeeds, useLive } from "./live";
import type { Computer } from "./native";

/** The item of the person's list that `m` asks of them. An offer to move
 *  their words to a channel has none. */
const askedIn = (m: ChatMessage): string | null => (m.desk?.item && m.desk.item.kind !== "move" ? m.desk.item.itemId : null);

/** Reads what waits on the person again when `messages` ask something their
 *  list doesn't have: those it still doesn't have after. */
export const useMissing = (computer: Computer, messages: readonly ChatMessage[]): ReadonlySet<string> => {
  const items = useLive((s) => s.desks[computer.id]?.items);
  const read = useLive((s) => s.fresh[computer.id]?.needs === "read");
  const [looked, setLooked] = useState<readonly string[]>([]);
  const missing = messages.flatMap((m) => askedIn(m) ?? []).filter((id) => !items?.some((i) => i.id === id));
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

const SETTLED: Record<Exclude<NeedState, "open" | "snoozed">, string> = {
  answered: "Answered",
  dismissed: "Dismissed",
  delegated: "Left to Desk",
  done: "Done",
  resolved: "Settled",
};

/** What `m` asks of the person besides its words: answered here where it's
 *  an item of their list, else said where it can be. */
export function Card({ computer, message: m, missing }: { computer: Computer; message: ChatMessage; missing: boolean }) {
  const id = askedIn(m);
  const item = useLive((s) => (id ? s.desks[computer.id]?.items?.find((i) => i.id === id) : undefined));
  if (item) return <Asked computer={computer} item={item} said={m.content} />;
  if (id) return missing ? <p className="muted">This isn’t in Needs you now. See it in Desk on {computer.name}.</p> : null;
  const { desk } = m;
  if (desk?.needsList?.length || desk?.update?.needsYou?.length || desk?.update?.waiting?.length || desk?.approvals?.length || desk?.questions?.length || m.requestId || m.batch)
    return <p className="muted">What still waits on you is in Needs you.</p>;
  const hasForm = m.content.includes("```wf-");
  return desk?.item || (carriesCard(m) && !hasForm) ? <p className="muted">The buttons for this are in Desk on {computer.name}.</p> : null;
}

function Asked({ computer, item, said }: { computer: Computer; item: Item; said: string }) {
  const at = `list/${item.id}`;
  const how = useLive((s) => s.answers[`${computer.id}/${at}`]);
  if (item.state !== "open" && item.state !== "snoozed")
    return (
      <p className="muted" role="status">
        {[SETTLED[item.state] ?? "Settled", item.result].filter(Boolean).join(": ")}
      </p>
    );
  return (
    <section className="asked" aria-label={item.title}>
      {item.what && !said.includes(item.what) && <p>{item.what}</p>}
      {item.why && <p className="muted">{item.why}</p>}
      {item.holdingUp && <p className="muted">Holding up: {item.holdingUp}</p>}
      {item.state === "snoozed" && <p className="muted">You put this off.</p>}
      {how?.state === "failed" && (
        <p className="problem" role="alert">
          {how.why}
        </p>
      )}
      <ItemAnswers
        key={JSON.stringify([item.revision, item.choices])}
        inline
        computer={computer}
        item={item}
        at={at}
        giving={{ busy: how?.state === "sending", away: computer.link !== "online", settle: (answer) => void answer }}
      />
    </section>
  );
}
