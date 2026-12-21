import { useEffect, useRef, useState } from "react";
import { useChat } from "../chat/store";
import type { Agent, HubAccount } from "../chat/types";
import { Confirm } from "../ui/Confirm";
import { plainError } from "../ui/plainError";
import { ago } from "./files";
import { hubKey, unavailable } from "./MailSorting";
import { scopeName, SEALED_FEATURE, sealedOf, type SealedItem, type SealedList } from "./sealed";

type Load = "loading" | "missing" | { problem: string } | SealedList;

/** What `agent` keeps sealed to you: each item, what it is sealed to and
 *  when it was kept, to forget one by one or all at once. Shown where the
 *  agent's hub keeps sealed memory. */
export function SealedMemory({ agent, hub }: { agent: Agent; hub: HubAccount | undefined }) {
  const kept = useChat((s) => s.hubFeatures[agent.hubId]?.has(SEALED_FEATURE) ?? false);
  const [load, setLoad] = useState<Load>("loading");
  const [problem, setProblem] = useState<string | null>(null);
  const [forgetting, setForgetting] = useState<ReadonlySet<string>>(new Set());
  const [clearing, setClearing] = useState(false);
  const [asked, setAsked] = useState(0);
  const current = useRef(hub);
  current.current = hub;
  const key = hubKey(hub);
  const name = agent.name;

  useEffect(() => {
    const at = current.current;
    if (!at || !kept) return;
    let live = true;
    setLoad("loading");
    setProblem(null);
    setForgetting(new Set());
    sealedOf(at, agent.id)
      .list()
      .then(
        (list) => live && setLoad(list),
        (e: unknown) => live && setLoad(unavailable(e) ? "missing" : { problem: plainError(e) }),
      );
    return () => {
      live = false;
    };
  }, [key, kept, agent.id, asked]);

  if (!hub || !kept) return null;

  const list = typeof load === "object" && "items" in load ? load : null;
  const without = (id: string) => (s: ReadonlySet<string>) => new Set([...s].filter((x) => x !== id));
  const forget = async (item: SealedItem) => {
    setProblem(null);
    setForgetting((s) => new Set(s).add(item.id));
    try {
      await sealedOf(hub, agent.id).forget(item.id);
      setLoad((l) => (typeof l === "object" && "items" in l ? { items: l.items.filter((i) => i.id !== item.id), full: false } : l));
    } catch (e) {
      setProblem(plainError(e));
    } finally {
      setForgetting(without(item.id));
    }
  };
  const forgetAll = async () => {
    await sealedOf(hub, agent.id).forgetAll();
    setProblem(null);
    setLoad({ items: [], full: false });
  };

  return (
    <section id="sealed" className="agent-section" aria-labelledby="sealed-head">
      <div className="sees-head">
        <h2 id="sealed-head">Sealed memory</h2>
        <span className="oversee-sub">
          What {name} keeps of your private matters: what your bank showed them, and what you asked be kept between you or they judged sensitive. It comes back only in your own
          conversation with {name}, never in a room, a channel or to another agent.
        </span>
      </div>
      {load === "loading" && (
        <p className="small faint" role="status">
          Reading what {name} keeps sealed…
        </p>
      )}
      {load === "missing" && (
        <p className="small muted" role="status">
          {name}’s hub doesn’t keep sealed memory yet: it comes with a newer hub.
        </p>
      )}
      {typeof load === "object" && "problem" in load && (
        <p className="small state-blocked" role="alert">
          {load.problem}{" "}
          <button type="button" className="link link-signal small" onClick={() => setAsked((n) => n + 1)}>
            Try again
          </button>
        </p>
      )}
      {problem && (
        <p className="small state-blocked" role="alert">
          {problem}
        </p>
      )}
      {list?.items.length === 0 && <p className="small faint">Nothing sealed yet.</p>}
      {list?.full && (
        <p className="small state-blocked" role="status">
          {name} keeps as much sealed with you as they may: forget what’s no longer needed so they can keep more.
        </p>
      )}
      {!!list?.items.length && (
        <>
          <ul className="ability-card sealed-list" aria-label={`What ${name} keeps sealed`}>
            {list.items.map((item) => (
              <li key={item.id} className="ability-row ability-row-center">
                <span className="ability-text">
                  <span className="sealed-content">{item.content}</span>
                  <span className="ability-sub">
                    {item.scopes.map(scopeName).join(", ")} · {ago(item.kept_at)}
                  </span>
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={forgetting.has(item.id)}
                  onClick={() => void forget(item)}
                  aria-label={`Forget: ${item.content}`}
                >
                  Forget
                </button>
              </li>
            ))}
          </ul>
          <p className="small">
            <button type="button" className="link small" onClick={() => setClearing(true)}>
              Forget all
            </button>
          </p>
        </>
      )}
      {clearing && (
        <Confirm title={`Forget everything ${name} keeps sealed?`} action="Forget all" onConfirm={forgetAll} onClose={() => setClearing(false)}>
          <p>
            Every sealed item {name} keeps of yours is deleted for good, with the key it was sealed under. {name} won’t remember any of it in your conversations.
          </p>
        </Confirm>
      )}
    </section>
  );
}
