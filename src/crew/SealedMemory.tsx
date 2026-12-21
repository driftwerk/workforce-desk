import { useEffect, useState } from "react";
import { useChat } from "../chat/store";
import type { Agent, HubAccount } from "../chat/types";
import { Confirm } from "../ui/Confirm";
import { plainError } from "../ui/plainError";
import { ago } from "./files";
import { scopeName, SEALED_FEATURE, sealedOf, type SealedItem } from "./sealed";

/** What `agent` keeps sealed to you: each item, what it is sealed to and
 *  when it was kept, to forget one by one or all at once. Shown where the
 *  agent's hub keeps sealed memory. */
export function SealedMemory({
  agent,
  hub,
}: {
  agent: Agent;
  hub: HubAccount | undefined;
}) {
  const kept = useChat(
    (s) => s.hubFeatures[agent.hubId]?.has(SEALED_FEATURE) ?? false,
  );
  const [items, setItems] = useState<SealedItem[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const name = agent.name;

  useEffect(() => {
    if (!hub || !kept) return;
    let live = true;
    setItems(null);
    setProblem(null);
    sealedOf(hub, agent.id)
      .list()
      .then(
        (list) => live && setItems(list),
        (e: unknown) => live && setProblem(plainError(e)),
      );
    return () => {
      live = false;
    };
  }, [hub, kept, agent.id]);

  if (!hub || !kept) return null;

  const forget = async (item: SealedItem) => {
    setProblem(null);
    try {
      await sealedOf(hub, agent.id).forget(item.id);
      setItems((now) => now?.filter((i) => i.id !== item.id) ?? null);
    } catch (e) {
      setProblem(plainError(e));
    }
  };
  const forgetAll = async () => {
    await sealedOf(hub, agent.id).forgetAll();
    setItems([]);
  };

  return (
    <section
      id="sealed"
      className="agent-section"
      aria-labelledby="sealed-head"
    >
      <div className="sealed-head">
        <h2 id="sealed-head">Sealed memory</h2>
        {!!items?.length && (
          <button
            type="button"
            className="link small"
            onClick={() => setClearing(true)}
          >
            Forget all
          </button>
        )}
      </div>
      <p className="small faint">
        What {name} keeps of your private matters: what your bank showed them,
        and what you asked be kept between you or they judged sensitive. It
        comes back only in your own conversation with {name}, never in a room, a
        channel or to another agent.
      </p>
      {problem && (
        <p className="small sealed-problem" role="alert">
          {problem}
        </p>
      )}
      {items === null && !problem && (
        <p className="small faint">Reading what {name} keeps sealed…</p>
      )}
      {items?.length === 0 && (
        <p className="small faint">Nothing sealed yet.</p>
      )}
      {!!items?.length && (
        <ul className="sealed-list" aria-label={`What ${name} keeps sealed`}>
          {items.map((item) => (
            <li key={item.id} className="sealed-row">
              <div className="sealed-text">
                <span className="sealed-content">{item.content}</span>
                <span className="sealed-chips">
                  {item.scopes.map((s) => (
                    <span key={s} className="chip">
                      {scopeName(s)}
                    </span>
                  ))}
                  <span className="sealed-when">{ago(item.kept_at)}</span>
                </span>
              </div>
              <button
                type="button"
                className="btn btn-ghost sealed-forget"
                onClick={() => void forget(item)}
                aria-label={`Forget: ${item.content}`}
              >
                Forget
              </button>
            </li>
          ))}
        </ul>
      )}
      {clearing && (
        <Confirm
          title={`Forget everything ${name} keeps sealed?`}
          action="Forget all"
          onConfirm={forgetAll}
          onClose={() => setClearing(false)}
        >
          <p>
            Every sealed item {name} keeps of yours is deleted for good, with
            the key it was sealed under. {name} won’t remember any of it in your
            conversations.
          </p>
        </Confirm>
      )}
    </section>
  );
}
