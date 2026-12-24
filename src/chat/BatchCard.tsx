import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { allowBank, decideApprovals, readBatch, type BankChoice } from "../hubs/surface";
import { useFloorRead } from "../floor/store";
import { HubError } from "../hub/client";
import { plainError } from "../ui/plainError";
import "../styles/computer.css";
import { Unconnected } from "./Approvals";
import { BankGrant } from "./bankGrant";
import { GrantButtons, GrantLines } from "./grant";
import { cell, changes, folded, outcome, pending, sentence, summary, trusted, trustWords, UNDO, type BatchRequest, type BatchView, type ViewField } from "./batch";
import { useChat } from "./store";
import type { DeskBatch, HubAccount, PermissionChoice } from "./types";

/** How many of a card's requests show before "Show n more". */
const SHOWN = 6;

const RESOLVED: Record<Exclude<BatchRequest["status"], "pending">, string> = {
  approved: "Approved",
  denied: "Denied",
  expired: "Lapsed",
};

/** What a batch's card holds: read, gone from its hub, or not read yet;
 *  with why the last read failed, if it did. */
type Read = { view: BatchView | null; gone: boolean; problem: string | null };

/** The card of `batch` on `hub`, read now and again whenever the hub says
 *  your floor changed (a request joined, or one was answered anywhere)
 *  while any of it waits, and when `reread` is called; only the latest read
 *  is kept. */
const useBatch = (hub: HubAccount | undefined, batch: DeskBatch): [Read, () => Promise<void>] => {
  const moved = useFloorRead(hub?.id ?? "");
  const [read, setRead] = useState<Read>({ view: null, gone: false, problem: null });
  const latest = useRef(0);
  const settled = useRef(false);
  const { id, since, card } = batch;
  const reread = useCallback(async () => {
    if (!hub) return;
    const nth = ++latest.current;
    try {
      const view = await readBatch(hub, { id, since, card });
      if (nth !== latest.current) return;
      settled.current = !view || pending(view).length === 0;
      setRead({ view, gone: !view, problem: null });
    } catch (e) {
      if (nth === latest.current) setRead((was) => ({ ...was, problem: plainError(e) }));
    }
  }, [hub, id, since, card]);
  useEffect(() => {
    settled.current = false;
  }, [reread]);
  useEffect(() => {
    if (!settled.current) void reread();
  }, [reread, moved]);
  return [read, reread];
};

/** A value as its kind shows it: a command whole, an amount in even
 *  figures, a tag, a code. */
function Value({ field }: { field: ViewField }) {
  switch (field.kind) {
    case "full":
      return <code className="computer-command">{field.value}</code>;
    case "mono":
      return <span className="mono">{field.value}</span>;
    case "amount":
      return <span className="approval-amount">{field.value}</span>;
    case "tag":
      return <span className="approval-tag">{field.value}</span>;
    default:
      return <>{field.value}</>;
  }
}

/** The requests of a card as one table, a tick box each while it waits:
 *  every card's table. Unticked and answered rows are dimmed. */
function ApprovalTable({
  view,
  unticked,
  onTick,
}: {
  view: BatchView;
  unticked: ReadonlySet<string>;
  onTick: (ids: readonly string[], on: boolean) => void;
}) {
  const [more, setMore] = useState(false);
  const waiting = pending(view);
  const ticked = waiting.filter((r) => !unticked.has(r.request_id)).length;
  const all = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (all.current) all.current.indeterminate = ticked > 0 && ticked < waiting.length;
  }, [ticked, waiting.length]);
  const rows = more ? view.requests : view.requests.slice(0, SHOWN);
  const hidden = view.requests.length - SHOWN;
  const amount = (column: string) => view.requests.some((r) => cell(r, column)?.kind === "amount");
  return (
    <>
      <table className="approval-table">
        <thead>
          <tr>
            <th scope="col" className="approval-tick">
              <input
                ref={all}
                type="checkbox"
                aria-label="Select all"
                checked={waiting.length > 0 && ticked === waiting.length}
                disabled={!waiting.length}
                onChange={(e) => onTick(waiting.map((r) => r.request_id), e.target.checked)}
              />
            </th>
            {view.columns.map((column) => (
              <th key={column} scope="col" className={amount(column) ? "approval-amount" : undefined}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const waits = r.status === "pending";
            const on = waits && !unticked.has(r.request_id);
            return (
              <tr key={r.request_id} className={on ? undefined : "approval-row-off"}>
                <td className="approval-tick">
                  {r.status === "pending" ? (
                    <input type="checkbox" aria-label={`Select ${summary(r.fields)}`} checked={on} onChange={(e) => onTick([r.request_id], e.target.checked)} />
                  ) : (
                    <span className={`small ${r.status === "approved" ? "state-done" : "faint"}`}>{RESOLVED[r.status]}</span>
                  )}
                </td>
                {view.columns.map((column) => {
                  const field = cell(r, column);
                  return (
                    <td key={column} className={field?.kind === "amount" ? "approval-amount" : undefined}>
                      {field && <Value field={field} />}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      {hidden > 0 && (
        <button type="button" className="link small approval-more" aria-expanded={more} onClick={() => setMore((m) => !m)}>
          {more ? "Show fewer" : `Show ${hidden} more`}
        </button>
      )}
    </>
  );
}

/** A request alone: its fields on one line. */
function OneRequest({ request }: { request: BatchRequest }) {
  return (
    <span className="approval-one">
      {request.fields.map((f, i) => (
        <span key={f.label} className={f.kind === "full" ? "approval-one-whole" : undefined}>
          {i > 0 && f.kind !== "full" && <span className="faint"> · </span>}
          <span className="muted">{f.label}: </span>
          <Value field={f} />
        </span>
      ))}
    </span>
  );
}

/** The card a batch of routed approvals is asked on: what the agent wants
 *  to do, in words, and each request it asked, to approve all, only those
 *  ticked, or deny all; where the hub says its action can be trusted, with
 *  a tick box to not be asked about it again today. Requests that join show
 *  as they come; answered here or anywhere else, it folds to one line of
 *  what became of them, said in
 *  the one status line it keeps. Decided from its buttons, focus stays on
 *  them, and moves to that line once the card folds. */
export function BatchCard({ hubId, batch, said }: { hubId: string; batch: DeskBatch; said: string }) {
  const hub = useChat((s) => s.hubs.find((h) => h.id === hubId));
  const me = useChat((s) => s.me[hubId]?.id ?? "");
  const [{ view, gone, problem: unread }, reread] = useBatch(hub, batch);
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [trustToday, setTrustToday] = useState(false);
  const [told, setTold] = useState<{ said: string; problem: string | null } | null>(null);
  const group = useRef<HTMLDivElement>(null);
  const result = useRef<HTMLSpanElement>(null);
  const deciding = useRef(false);
  const refocus = useRef(false);
  const waiting = view ? pending(view) : [];
  const done = !!view && waiting.length === 0;
  useEffect(() => {
    if (done && refocus.current) result.current?.focus();
    refocus.current = false;
  }, [done, told]);
  const tick = (ids: readonly string[], on: boolean) =>
    setUnticked((was) => new Set(on ? [...was].filter((id) => !ids.includes(id)) : [...was, ...ids]));
  /** Answers the card with `run`, once at a time, and reads it again. */
  const answer = async (run: (at: HubAccount) => Promise<{ said: string; problem: string | null }>) => {
    if (!hub || deciding.current) return;
    deciding.current = true;
    setBusy(true);
    const answered = await run(hub);
    refocus.current = !!group.current?.contains(document.activeElement);
    await reread();
    deciding.current = false;
    setBusy(false);
    setTold(answered);
  };
  const decide = async (requests: readonly BatchRequest[], choice: PermissionChoice) => {
    if (!requests.length) return;
    const approve = choice !== "deny_once";
    const trust = approve && trustToday && view?.trustable ? { batch: batch.id, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone } : undefined;
    await answer((at) =>
      decideApprovals(
        at,
        requests.map((r) => ({ request_id: r.request_id, choice })),
        trust,
      ).then(
        (results) => outcome(results, approve),
        (e: unknown) => {
          if (trust && e instanceof HubError && e.status === 403) setTrustToday(false);
          return { said: "", problem: plainError(e) };
        },
      ),
    );
  };
  const allowAccounts = (request: BatchRequest, accounts: readonly BankChoice[]) =>
    answer((at) =>
      allowBank(at, request.request_id, accounts).then(
        (status) => ({ said: status === "already_resolved" ? "It was already answered." : "", problem: null }),
        (e: unknown) => ({ said: "", problem: plainError(e) }),
      ),
    );
  const grant = view?.grant;
  const alone = view?.requests.length === 1;
  const [question, ...lines] = view?.requests[0]?.reason.trim().split("\n") ?? [];
  const lead = view ? (grant && alone && question ? question : `${view.agent.name} wants to ${sentence(view.action, view.requests.length)}.`) : said;
  const from = view && !grant && [view.from && `From ${view.from}.`, view.requests[0]?.reason.trim()].filter(Boolean).join(" ");
  const problem = told?.problem ?? unread;
  const careful = view ? UNDO[view.undo] : null;
  const selected = waiting.filter((r) => !unticked.has(r.request_id));
  /** A helper's ask to read your bank, alone on its card: answered by
   *  ticking the accounts it may read. */
  const ticks = grant?.bank && alone ? waiting[0] : undefined;
  return (
    <div ref={group} className="approval-batch" role="group" aria-label={view ? `${view.agent.name}’s requests` : "Approval"}>
      <p className="msg-text">{lead}</p>
      {from && <p className="small muted">{from}</p>}
      {!hub ? (
        <Unconnected />
      ) : (
        !done && (
          <div className="dm-action approval-card">
            {view && (
              <div className="approval-head small">
                <span className="muted">
                  {[changes(view), `new requests from ${view.agent.name} join this card`].filter(Boolean).join(" · ")}
                  {careful && <span className="state-blocked"> · {careful}</span>}
                </span>
                {!alone && (
                  <span className="faint">
                    {selected.length} of {waiting.length} selected
                  </span>
                )}
              </div>
            )}
            {!view ? (
              <span className="small muted">{gone ? "Nothing here waits on you." : unread ? "Its requests couldn’t be read." : "Reading its requests…"}</span>
            ) : alone && grant ? (
              <GrantLines lines={lines} />
            ) : alone ? (
              <OneRequest request={view.requests[0]!} />
            ) : (
              <ApprovalTable view={view} unticked={unticked} onTick={tick} />
            )}
            {view && grant && ticks && (
              <BankGrant hub={hub} requestId={ticks.request_id} busy={busy} onNo={() => void decide(waiting, "deny_once")} onAllow={(accounts) => void allowAccounts(ticks, accounts)} />
            )}
            {view && grant && !ticks && <GrantButtons everyone={grant.everyone} busy={busy} onAnswer={(choice) => void decide(alone ? waiting : selected, choice)} />}
            {view && !grant && (
              <span className="dm-action-buttons approval-buttons">
                {view.trustable && (
                  <label className="approval-trust small muted">
                    <input type="checkbox" checked={trustToday} onChange={(e) => setTrustToday(e.target.checked)} />
                    {trustWords(view)}
                  </label>
                )}
                <button type="button" className="btn btn-ghost" aria-disabled={busy} onClick={() => void decide(waiting, "deny_once")}>
                  {alone ? "Deny" : "Deny all"}
                </button>
                {!alone && (
                  <button type="button" className="btn" aria-disabled={busy || !selected.length} onClick={() => void decide(selected, "allow_once")}>
                    Approve selected ({selected.length})
                  </button>
                )}
                <button type="button" className={careful ? "btn" : "btn btn-approve"} aria-disabled={busy} onClick={() => void decide(waiting, "allow_once")}>
                  {alone ? "Approve" : `Approve all ${waiting.length}`}
                </button>
              </span>
            )}
          </div>
        )
      )}
      <p className={done ? "dm-action approval-folded small" : "approval-told small muted"}>
        {done && (
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="state-done">
            <path d="M3 8.5l3.2 3L13 5" />
          </svg>
        )}
        <span ref={result} tabIndex={-1} role="status">
          {done ? (trusted(view) ? `${folded(view, me)} ${view.agent.name} won’t ask again today for this.` : folded(view, me)) : (told?.said ?? "")}
        </span>
      </p>
      {problem && (
        <span className="small state-blocked" role="alert">
          {problem}
          {problem === unread && (
            <>
              {" "}
              <button type="button" className="link small" onClick={() => void reread()}>
                Try again
              </button>
            </>
          )}
        </span>
      )}
    </div>
  );
}
