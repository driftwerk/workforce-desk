// A boss that runs as one conversation keeps a work list (what it owes, who
// holds each piece, what it waits on) and watches (the waits it started
// itself). The Floor shows them where its plans showed for a classic boss,
// and a session's tile says which item of it the session holds.

import { useChat } from "../chat/store";
import { agentKey, type Agent } from "../chat/types";
import { useSessionName } from "../groups/names";
import { useDesk } from "../hub/store";
import type { BossHolder, BossWatch, BossWork, BossWorkItem } from "../hub/types";
import { useLocalAgent } from "../overview/people";
import { useOutOfSight } from "../panels/Stage";
import { conversing, shownStanding, useBossStates, useBossWork, useBossWorks } from "../rooms/bossState";
import { dayClock } from "./time";

const OPEN: ReadonlySet<BossWorkItem["state"]> = new Set(["open", "doing", "waiting"]);

const isOpen = (item: BossWorkItem): boolean => OPEN.has(item.state);

/** `items` and everything under them, each item after its children. */
const deepestFirst = (items: readonly BossWorkItem[]): BossWorkItem[] => items.flatMap((i) => [...deepestFirst(i.children), i]);

/** The open item of `work`'s lists that session `session` holds, the most
 *  particular first (a goal's task before the goal); none when it holds
 *  none. */
export const heldIn = (work: BossWork | null | undefined, session: string): BossWorkItem | null => {
  const id = session.toLowerCase();
  return (
    deepestFirst(work?.runtime === "conversation" ? work.conversations.flatMap((c) => c.work) : []).find(
      (i) => isOpen(i) && i.holder.kind === "session" && i.holder.session.toLowerCase() === id,
    ) ?? null
  );
};

/** The agent key of the boss, still conversing, whose work list session
 *  `session` holds an open item of, and that item; none when it holds
 *  nothing. */
export const useHolding = (session: string | null | undefined): { item: BossWorkItem; boss: string } | null => {
  const states = useBossStates();
  const boss = useBossWorks((works) => (session ? (Object.keys(works).find((k) => conversing(states[k]) && heldIn(works[k], session)) ?? null) : null));
  const item = useBossWorks((works) => (session && boss ? heldIn(works[boss], session) : null));
  return boss && item ? { item, boss } : null;
};

/** A tile's word that its session holds an item of a boss's work list. */
export function Holding({ session }: { session: string | null | undefined }) {
  const held = useHolding(session);
  const boss = useChat((s) => (held ? s.roster.find((a) => agentKey(a) === held.boss)?.name : undefined));
  if (!held) return null;
  return (
    <span className="chip boss-holding" title={boss ? `On ${boss}’s work list` : "On its boss’s work list"}>
      holding: {held.item.title}
    </span>
  );
}

/** A conversing boss of this computer's hub, as the Floor shows it while
 *  in sight: its agent, where its conversation stands and its work. */
export const useLocalBossWork = (id: string | null | undefined) => {
  const agent = useLocalAgent(id);
  const hub = useChat((s) => s.hubs.find((h) => h.local));
  const shown = !useOutOfSight();
  const { state, work } = useBossWork(agent ? agentKey(agent) : null, hub, agent?.id, shown);
  return { agent, hub, conversing: conversing(state), standing: shownStanding(state), work };
};

const STATE_WORDS: Record<BossWorkItem["state"], string> = {
  open: "to do",
  doing: "doing",
  waiting: "waiting",
  done: "done",
  dropped: "dropped",
};

const STATE_DOT: Record<BossWorkItem["state"], string> = {
  open: "dot",
  doing: "dot dot-working",
  waiting: "dot dot-blocked",
  done: "dot dot-done",
  dropped: "dot",
};

const KIND_WORDS: Partial<Record<BossWorkItem["kind"], string>> = { ask: "asked of you", promise: "promised" };

/** Who holds an item, in words: a session by its name, you, the boss by
 *  its name, or whoever outside Desk. */
function Holder({ holder, boss }: { holder: BossHolder; boss: string }) {
  const session = holder.kind === "session" ? holder.session : null;
  const hubName = useDesk((s) => (session ? s.sessions[session]?.name : undefined));
  const name = useSessionName(session, hubName ?? "a session");
  switch (holder.kind) {
    case "session":
      return <span className="mono">{name}</span>;
    case "person":
      return <>you</>;
    case "boss":
      return <>{boss}</>;
    case "outside":
      return <>{holder.who}</>;
  }
}

/** An item of the list, with what's under it. */
function Item({ item, boss, now }: { item: BossWorkItem; boss: string; now: number }) {
  const open = isOpen(item);
  const kind = KIND_WORDS[item.kind];
  return (
    <li className={`boss-work-item${open ? "" : " boss-work-closed"}`}>
      <div className="boss-work-line">
        <span className={STATE_DOT[item.state]} aria-hidden="true" />
        <span className={item.kind === "goal" ? "boss-work-title strong" : "boss-work-title"}>{item.title}</span>
        <span className="small muted">
          {STATE_WORDS[item.state]}
          {kind && ` · ${kind}`}
          {open && (
            <>
              {" "}
              · held by <Holder holder={item.holder} boss={boss} />
            </>
          )}
          {item.waitsOn && open && ` · waits on ${item.waitsOn}`}
          {item.dueAt && open && ` · due ${dayClock(item.dueAt, now)}`}
        </span>
        {item.ticket && <span className="chip">{item.ticket}</span>}
        {item.pr && <span className="chip">PR {item.pr}</span>}
      </div>
      {item.detail && open && <p className="small muted boss-work-detail">{item.detail}</p>}
      {item.evidence && !open && <p className="small faint boss-work-detail">{item.evidence}</p>}
      {item.children.length > 0 && <Items items={item.children} boss={boss} now={now} />}
    </li>
  );
}

function Items({ items, boss, now }: { items: readonly BossWorkItem[]; boss: string; now: number }) {
  return (
    <ul className="boss-work-items">
      {items.map((item, n) => (
        <Item key={n} item={item} boss={boss} now={now} />
      ))}
    </ul>
  );
}

/** What a watch waits on, in words. */
export const watchWords = (w: BossWatch, now: number): string => {
  const repo = w.repo ? ` in ${w.repo}` : "";
  switch (w.kind) {
    case "pr":
      return `PR #${w.number ?? "?"}${repo}, until ${w.untilMerged ? "it merges or closes" : "its checks are done"}`;
    case "run":
      return `A CI run${repo}, until it completes`;
    case "branch":
      return `Branch ${w.branch ?? "?"}${repo}, until a pull request is opened from it`;
    case "time":
      return w.dueAt ? `Until ${dayClock(w.dueAt, now)}` : "A time";
  }
};

function Watch({ watch, now }: { watch: BossWatch; now: number }) {
  return (
    <li className="boss-work-item">
      <div className="boss-work-line">
        <span className="dot" aria-hidden="true" />
        <span className="boss-work-title">{watchWords(watch, now)}</span>
        {watch.failures > 0 && <span className="small state-blocked">can’t read it on GitHub just now</span>}
      </div>
      {watch.note && <p className="small muted boss-work-detail">{watch.note}</p>}
    </li>
  );
}

/** A conversing boss's work lists and open watches, in all its
 *  conversations with you. */
export function BossWorkLists({ work, boss, now }: { work: BossWork | null | undefined; boss: Agent; now: number }) {
  const items = work?.conversations.flatMap((c) => c.work) ?? [];
  const watches = work?.conversations.flatMap((c) => c.watches) ?? [];
  const open = deepestFirst(items).filter(isOpen).length;
  if (work === null) return null;
  return (
    <div className="boss-work">
      <div role="group" aria-label={`${boss.name}’s work list`}>
        <h3 className="ov-label">Work list{open > 0 && ` · ${open} open`}</h3>
        {work === undefined ? (
          <p className="small faint">Reading it…</p>
        ) : items.length === 0 ? (
          <p className="small faint">Nothing on it right now.</p>
        ) : (
          <Items items={items} boss={boss.name} now={now} />
        )}
      </div>
      {watches.length > 0 && (
        <div role="group" aria-label={`${boss.name}’s watches`}>
          <h3 className="ov-label">Watching · {watches.length}</h3>
          <ul className="boss-work-items">
            {watches.map((w, n) => (
              <Watch key={n} watch={w} now={now} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
