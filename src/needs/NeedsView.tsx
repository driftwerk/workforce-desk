import { useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { agoText } from "../board/ticketRich";
import { BatchCard } from "../chat/BatchCard";
import { useChat } from "../chat/store";
import type { Agent, HubAccount } from "../chat/types";
import { PlanCard } from "../crew/PlanCard";
import { DmThreadBody } from "../rooms/DmThread";
import { Menu, type MenuEntry } from "../ui/Menu";
import { plainError } from "../ui/plainError";
import type { Need, NeedAct, Snooze } from "./api";
import { actOnNeed, allNeeds, needsHubs, pickedNeed, useNeedsYou, type Held } from "./store";
import { backAt, KIND_LABEL } from "./words";
import { TalkCard } from "../talks/TalkCard";
import { useTalkRequests } from "../talks/requests";
import type { TalkRef } from "../talks/store";
import "../styles/needs.css";

// Needs you: the item you picked, as its own channel. On top its card
// (what it is, why it needs you, what each answer does, and the form to
// settle it), under it its chat with Desk, the thread on its card in your
// DM, to talk it through.

const SNOOZES: { until: Snooze; label: string }[] = [
  { until: "hour", label: "1 hour" },
  { until: "tomorrow", label: "Until tomorrow" },
  { until: "week", label: "Next week" },
];

/** The answer the form gives: what you wrote, else the choice you picked. */
export const answerOf = (picked: string | null, typed: string): string | null => typed.trim() || picked;

/** The decision `need`, kept on `hub`, is, as its own card draws it: an
 *  agent's grouped asks, or a plan revision (only this computer's hub's
 *  plans are read whole); none for any other item. */
const decisionOf = (hub: HubAccount | undefined, need: Need) =>
  need.approval && hub ? (
    <BatchCard hubId={hub.id} batch={{ id: need.approval.batch, since: need.approval.since, card: need.approval.card }} said={need.title} />
  ) : need.plan && hub?.local ? (
    <PlanCard mentioned={need.plan} />
  ) : null;

/** The card of `need`, kept on `hubId`: settled, it folds to what came of
 *  it, with Undo where that can be taken back. An approval or a plan is
 *  settled only by deciding it, on its own card. */
export function DecisionCard({ hubId, need }: { hubId: string; need: Need }) {
  const hub = useChat((s) => s.hubs.find((h) => h.id === hubId));
  const [picked, setPicked] = useState<string | null>(need.choices.find((c) => c.suggested)?.label ?? null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [snoozeAt, setSnoozeAt] = useState<{ x: number; y: number } | null>(null);
  const snoozeBtn = useRef<HTMLButtonElement>(null);
  const run = async (act: NeedAct) => {
    setBusy(true);
    setProblem(null);
    try {
      await actOnNeed(hubId, need.id, act);
      setTyped("");
    } catch (e) {
      setProblem(plainError(e));
    }
    setBusy(false);
  };
  const said = problem && (
    <p className="small state-blocked need-said" role="alert">
      {problem}
    </p>
  );
  if (need.state !== "open" && need.state !== "snoozed")
    return (
      <section className="need-card need-folded" aria-label={need.title}>
        <span className="need-tick" aria-hidden="true">
          ✓
        </span>
        <span className="need-result">
          <b>{need.title}</b> {need.result}
        </span>
        {need.undo && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void run({ act: "undo" })}>
            Undo
          </button>
        )}
        {said}
      </section>
    );
  const answer = answerOf(picked, typed);
  const suggested = need.choices.some((c) => c.suggested);
  const menu: MenuEntry[] = SNOOZES.map(({ until, label }) => ({ kind: "item", label, disabled: busy, onSelect: () => void run({ act: "snooze", until }) }));
  const decision = decisionOf(hub, need);
  const decidedOnly = !!(need.approval || need.plan);
  return (
    <section className="need-card" aria-label={need.title}>
      <div className="need-card-body">
        <div className="need-card-top">
          <span className={`status-chip tone-${need.blocking ? "blocked" : "signal"}`}>{KIND_LABEL[need.kind]}</span>
          <span className="small muted">
            Waiting {agoText(need.since).replace(/ ago$/, "")}
            {need.holdingUp && <> · {need.holdingUp}</>}
          </span>
        </div>
        <h1 className="need-title display-md">{need.title}</h1>
        <div className="need-cols">
          <div>
            <div className="sec-label">What it is</div>
            <p className="need-text">{need.what}</p>
          </div>
          {need.why && (
            <div>
              <div className="sec-label">Why it needs you</div>
              <p className="need-text">{need.why}</p>
            </div>
          )}
        </div>
      </div>
      {need.state === "snoozed" ? (
        <div className="need-actions">
          <span className="small muted">Snoozed until {need.snoozedUntil ? backAt(need.snoozedUntil) : "later"}</span>
          <button type="button" className="btn btn-signal" disabled={busy} onClick={() => void run({ act: "wake" })}>
            Wake it now
          </button>
          {said}
        </div>
      ) : (
        <>
          {decision && <div className="need-decision">{decision}</div>}
          {!decision && (need.choices.length > 0 || !need.forYou) && (
            <div className="need-form">
              {need.plan && <p className="small muted">Desk shows a plan whole only from this computer's hub, and this one is on {hub?.label ?? "another hub"}: decide it here.</p>}
              {need.choices.length > 0 && (
                <div className="move-opts" role="radiogroup" aria-label="Your answer">
                  {need.choices.map((c) => (
                    <label key={c.label} className="move-opt">
                      <input type="radio" name={`need-${need.id}`} checked={picked === c.label && !typed.trim()} disabled={busy} onChange={() => setPicked(c.label)} />
                      <span className="need-opt">
                        <b>
                          {c.label}
                          {c.suggested && <span className="need-suggests tiny"> Desk suggests</span>}
                        </b>
                        {c.then && <span className="small muted">{c.then}</span>}
                      </span>
                    </label>
                  ))}
                </div>
              )}
              {!need.forYou && !decidedOnly && (
                <input
                  className="need-other"
                  placeholder={need.choices.length ? "Or say something else…" : "Your answer…"}
                  aria-label="Your own answer"
                  value={typed}
                  disabled={busy}
                  onChange={(e) => setTyped(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && answer) void run({ act: "answer", answer });
                  }}
                />
              )}
            </div>
          )}
          <div className="need-actions">
            <button
              ref={snoozeBtn}
              type="button"
              className="btn"
              aria-haspopup="menu"
              aria-expanded={!!snoozeAt}
              disabled={busy}
              onClick={() => {
                const r = snoozeBtn.current?.getBoundingClientRect();
                setSnoozeAt({ x: r?.left ?? 0, y: r?.bottom ?? 0 });
              }}
            >
              Snooze ▾
            </button>
            {snoozeAt && <Menu label="Snooze" at={snoozeAt} entries={menu} onClose={() => setSnoozeAt(null)} />}
            {!decidedOnly && (
              <button type="button" className="btn" disabled={busy} onClick={() => void run({ act: "dismiss" })}>
                Not needed any more
              </button>
            )}
            {!decidedOnly && suggested && !need.forYou && (
              <button type="button" className="btn" disabled={busy} onClick={() => void run({ act: "delegate" })}>
                You decide, Desk
              </button>
            )}
            {decision ? null : need.forYou ? (
              <button type="button" className="btn btn-signal need-answer" disabled={busy} onClick={() => void run({ act: "done" })}>
                Done
              </button>
            ) : (
              <button type="button" className="btn btn-signal need-answer" disabled={busy || !answer} onClick={() => answer && void run({ act: "answer", answer })}>
                Answer
              </button>
            )}
            {said}
          </div>
        </>
      )}
    </section>
  );
}

/** The item `held`, its card over its chat with its boss `agent`. */
function Item({ held, agent, hub }: { held: Held; agent: Agent | undefined; hub: HubAccount | undefined }) {
  const { hubId, need } = held;
  const card = <DecisionCard key={`${need.id}:${need.state}`} hubId={hubId} need={need} />;
  const head = (
    <header className="channel-head need-head">
      <div className="channel-title-row">
        <span className="channel-hash" aria-hidden="true">
          #
        </span>
        <span className="need-channel">{need.channel}</span>
        {need.source && <span className="small muted">from {need.source}</span>}
      </div>
      {card}
    </header>
  );
  if (!agent || !hub || !need.anchor)
    return (
      <main className="room needs-view" aria-label="Needs you">
        {head}
        <p className="small faint need-no-chat">Its chat with Desk opens once Desk has put it in your DM.</p>
      </main>
    );
  return (
    <main className="room channel-pane needs-view" aria-label={`#${need.channel}`}>
      <DmThreadBody agent={agent} hub={hub} parent={need.anchor} channel={need.channel} writing="Talk it through with Desk…" head={head} />
    </main>
  );
}

/** An agent's request to talk to another, as its own page: its card, to
 *  answer, and once answered the conversation it opened. */
function TalkNeed({ talkRef, title }: { talkRef: TalkRef; title: string }) {
  return (
    <main className="room needs-view" aria-label="Needs you">
      <header className="channel-head need-head">
        <div className="channel-title-row">
          <span className="need-channel">Agents asking to talk</span>
        </div>
        <TalkCard key={talkRef.id} talkRef={talkRef} said={title} />
      </header>
    </main>
  );
}

/** Needs you, in the main area: the item picked in the sidebar, else the
 *  first that waits on you or is snoozed, else the first request to talk. */
export function NeedsView() {
  const hubs = useChat(useShallow(needsHubs));
  const items = useNeedsYou((s) => s.items);
  const chosen = useNeedsYou((s) => s.picked);
  const requests = useTalkRequests();
  const picked = pickedNeed({ items, picked: chosen });
  const first = allNeeds(items).find((h) => hubs.some((x) => x.id === h.hubId) && (h.need.state === "open" || h.need.state === "snoozed"));
  const held = picked ?? (chosen?.talk ? null : first) ?? null;
  const agent = useChat((s) => (held ? s.roster.find((a) => a.hubId === held.hubId && a.id === held.need.boss) : undefined));
  const hub = hubs.find((h) => h.id === held?.hubId);
  const request = chosen?.talk ? { hubId: chosen.hubId, id: chosen.id } : !held && requests[0] ? { hubId: requests[0].hubId, id: requests[0].talk.id } : null;
  if (request) return <TalkNeed talkRef={request} title={requests.find((r) => r.hubId === request.hubId && r.talk.id === request.id)?.title ?? "An agent asks to talk to another"} />;
  if (!held)
    return (
      <main className="room needs-view needs-empty" aria-label="Needs you">
        <h1 className="display-lg">Nothing needs you</h1>
        <p className="muted">When Desk or a session needs your decision, it shows here and pops up.</p>
      </main>
    );
  return <Item held={held} agent={agent} hub={hub} />;
}
