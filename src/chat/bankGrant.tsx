import { useEffect, useRef, useState } from "react";
import { readBankAsk, type BankChoice } from "../hubs/surface";
import { plainError } from "../ui/plainError";
import type { HubAccount } from "./types";

// A helper's ask to read your bank (DW-1084), on its card: your accounts,
// none ticked, read live from the hub and without balances. Allow lets it
// read the ticked ones and nothing else of your bank; No leaves it as it is.

type Load = "loading" | { problem: string } | BankChoice[];

const key = (a: Pick<BankChoice, "connection" | "account">): string => `${a.connection}\n${a.account}`;

/** The accounts the helper asking `requestId` may read, to tick, and its
 *  answers: No, and Allow once one is ticked. */
export function BankGrant({
  hub,
  requestId,
  busy,
  onNo,
  onAllow,
}: {
  hub: HubAccount;
  requestId: string;
  busy: boolean;
  onNo: () => void;
  onAllow: (accounts: readonly BankChoice[]) => void;
}) {
  const [load, setLoad] = useState<Load>("loading");
  const [asked, setAsked] = useState(0);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const current = useRef(hub);
  current.current = hub;
  useEffect(() => {
    let live = true;
    setLoad("loading");
    readBankAsk(current.current, requestId).then(
      (ask) => live && setLoad(ask.accounts),
      (e: unknown) => live && setLoad({ problem: plainError(e) }),
    );
    return () => {
      live = false;
    };
  }, [hub.id, requestId, asked]);
  const accounts = Array.isArray(load) ? load : [];
  const chosen = accounts.filter((a) => ticked.has(key(a)));
  const tick = (a: BankChoice, on: boolean) => setTicked((was) => new Set(on ? [...was, key(a)] : [...was].filter((k) => k !== key(a))));
  const none = chosen.length === 0;
  return (
    <>
      {load === "loading" && (
        <span className="small faint" role="status">
          Reading your bank accounts…
        </span>
      )}
      {typeof load === "object" && "problem" in load && (
        <span className="small state-blocked" role="alert">
          {load.problem}{" "}
          <button type="button" className="link small" onClick={() => setAsked((n) => n + 1)}>
            Try again
          </button>
        </span>
      )}
      {Array.isArray(load) && load.length === 0 && <span className="small muted">You have no bank accounts connected for it to read.</span>}
      {accounts.length > 0 && (
        <div className="bank-ticks small" role="group" aria-label="Accounts it may read">
          <span className="muted">Tick the accounts it may read:</span>
          {accounts.map((a) => (
            <label key={key(a)} className="bank-tick">
              <input type="checkbox" checked={ticked.has(key(a))} onChange={(e) => tick(a, e.target.checked)} />
              <span>{a.label}</span>
              <span className="faint">{a.type}</span>
            </label>
          ))}
        </div>
      )}
      <span className="dm-action-buttons approval-buttons">
        <button type="button" className="btn btn-ghost" aria-disabled={busy} onClick={onNo}>
          No
        </button>
        <button type="button" className="btn btn-approve" aria-disabled={busy || none} onClick={() => !none && onAllow(chosen)}>
          {none ? "Allow" : `Allow ${chosen.length === 1 ? "1 account" : `${chosen.length} accounts`}`}
        </button>
      </span>
    </>
  );
}
