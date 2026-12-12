// A boss that runs as one conversation keeps a work list (what it owes, who
// holds each piece, what it waits on) and watches (the waits it started
// itself). The Floor shows them where its plans showed for a classic boss,
// and a session's tile says which item of it the session holds.

import { useChat } from "../chat/store";
import { splitKey } from "../chat/thread";
import { agentKey, type Agent } from "../chat/types";
import { useSessionName } from "../groups/names";
import { useDesk } from "../hub/store";
import type { BossHolder, BossState, BossWatch, BossWork, BossWorkItem } from "../hub/types";
import { useLocalAgent } from "../overview/people";
import { useOutOfSight } from "../panels/Stage";
import { conversing, shownStanding, useBossStates, useBossWork, useBossWorks } from "../rooms/bossState";
import { dayClock } from "./time";

const OPEN: ReadonlySet<BossWorkItem["state"]> = new Set(["open", "doing", "waiting"]);

const isOpen = (item: BossWorkItem): boolean => OPEN.has(item.state);

/** `items` and everything under them, each item after its children. */
const deepestFirst = (items: readonly BossWorkItem[]): BossWorkItem[] => items.flatMap((i) => [...deepestFirst(i.children), i]);

/** What a session holds of a boss's work list, and whose list it is. */
export interface Held {
  item: BossWorkItem;
  boss: string;
}

let indexed: { works: Record<string, BossWork | null>; states: Record<string, BossState | null>; by: ReadonlyMap<string, Held> } | null = null;

/** Each session holding an open item of a still conversing boss's list,
 *  by its id in lower case, with that item: the most particular first (a
 *  goal's task before the goal). Made once for each change of either store.
 *  The hub shows every item a session holds, past its cut too. */
export const holdingsOf = (works: Record<string, BossWork | null>, states: Record<string, BossState | null>): ReadonlyMap<string, Held> => {
  if (indexed?.works === works && indexed.states === states) return indexed.by;
  const held = Object.entries(works)
    .filter(([boss, work]) => work?.runtime === "conversation" && conversing(states[boss]))
    .flatMap(([boss, work]) =>
      deepestFirst(work?.conversations.flatMap((c) => c.work) ?? []).flatMap((item): [string, Held][] =>
        isOpen(item) && item.holder.kind === "session" ? [[item.holder.session.toLowerCase(), { item, boss }]] : [],
      ),
    );
  // A Map keeps the last of a key: the first found is put last.
  const by = new Map(held.reverse());
  indexed = { works, states, by };
  return by;
};

/** The item session `session` holds of a conversing boss's work list, and
 *  whose; none when it holds nothing. */
export const useHolding = (session: string | null | undefined): Held | null => {
  const works = useBossWorks();
  const states = useBossStates();
  return session ? (holdingsOf(works, states).get(session.toLowerCase()) ?? null) : null;
};

/** A tile's word that its session holds an item of a boss's work list. */
export function Holding({ session }: { session: string | null | undefined }) {
  const held = useHolding(session);
  const boss = useChat((s) => (held ? s.roster.find((a) => agentKey(a) === splitKey(held.boss).agent)?.name : undefined));
  if (!held) return null;
  return (
    <span className="chip boss-holding" title={boss ? `On ${boss}’s work list` : "On its boss’s work list"}>
      holding: {held.item.title}
    </span>
  );
}

/** A conversing boss of this computer's hub, as the Floor shows it while
 *  in sight: its agent, where its conversation stands, its work and how
 *  many of its items are open, as the hub counts them. */
export const useLocalBossWork = (id: string | null | undefined) => {
  const agent = useLocalAgent(id);
  const hub = useChat((s) => s.hubs.find((h) => h.local));
  const shown = !useOutOfSight();
  const { state, work } = useBossWork(agent ? agentKey(agent) : null, hub, agent?.id, shown);
  const open = conversing(state) ? state.conversations.reduce((n, c) => n + c.openWork, 0) : 0;
  return { agent, hub, conversing: conversing(state), standing: shownStanding(state), work, open };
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
      return `${w.number === null ? "A pull request" : `PR #${w.number}`}${repo}, until ${w.untilMerged ? "it merges or closes" : "its checks are done"}`;
    case "run":
      return `A CI run${repo}, until it completes`;
    case "branch":
      return `${w.branch ? `Branch ${w.branch}` : "A branch"}${repo}, until a pull request is opened from it`;
    case "time":
      return w.dueAt ? `Until ${dayClock(w.dueAt, now)}` : "Until a set time";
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
 *  conversations with you: `open` of its items open, as the hub counts
 *  them, past those the Floor is shown. */
export function BossWorkLists({ work, open, boss, now }: { work: BossWork | null | undefined; open: number; boss: Agent; now: number }) {
  if (work === null) return null;
  const items = work?.conversations.flatMap((c) => c.work) ?? [];
  const more = work?.conversations.reduce((n, c) => n + c.moreWork, 0) ?? 0;
  const watches = work?.conversations.flatMap((c) => c.watches) ?? [];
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
        {more > 0 && <p className="small faint boss-work-more">and {more} more</p>}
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
