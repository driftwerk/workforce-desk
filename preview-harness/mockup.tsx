import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/figtree";
import "@fontsource-variable/geist-mono";
import "../src/styles/app.css";
import "../src/styles/crew.css";
import "../src/styles/floor.css";
import "../src/styles/panels.css";
import "../src/styles/needs.css";
import "./mockup.css";
import type { ReactNode } from "react";

const q = new URLSearchParams(location.search);
const option = q.get("opt") ?? "a";
const open = q.get("open") === "1";
const thread = q.get("thread") === "1";
const realFetch = globalThis.fetch.bind(globalThis);

const NEED = {
  id: "need-kestrel",
  boss: "desk",
  kind: "decision",
  state: "open",
  blocking: true,
  title: "Kestrel alert spam in #ops: mute it for a day, or raise the threshold?",
  what: "The disk alert fires every 5 minutes at 85%.",
  why: "It drowns real alerts in #ops.",
  source: "Desk",
  since: new Date(Date.now() - 3_600_000).toISOString(),
  choices: [{ label: "Mute for a day", suggested: false }, { label: "Raise to 90%", suggested: true }],
  forYou: true,
  undo: true,
  channel: "main",
};
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url, location.href);
  if (url.origin === location.origin) return realFetch(input);
  const body = url.pathname === "/api/desk/needs-you" ? { items: [NEED] } : url.pathname === "/api/desk/floor" ? { asOf: new Date().toISOString(), needs: [], working: [], done: [], lanes: [], counts: { working: 0, needsYou: 0, doneToday: 0 }, more: { done: 0, lanes: 0 } } : { notices: [], unseen: 0 };
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
}) as typeof fetch;

const { createRoot } = await import("react-dom/client");
const { applyTheme, resolveTheme } = await import("../src/theme/store");
const { useChat } = await import("../src/chat/store");
const { useDesk } = await import("../src/hub/store");
const { Sidebar } = await import("../src/shell/Sidebar");
const { NEEDS_FEATURE } = await import("../src/needs/api");
const { readAllNeeds } = await import("../src/needs/store");
applyTheme(resolveTheme(q.get("theme") ?? "night", [], true));
useChat.setState({
  hubs: [{ id: "dw", label: "This computer", url: "http://dw.test", local: true, revision: "t" }] as never,
  roster: [{ hubId: "dw", id: "desk", name: "Desk", model: null, provider: null, isDefault: true }] as never,
  rosterRead: true,
  activeAgent: "dw/desk",
  hubFeatures: { dw: new Set([NEEDS_FEATURE]) } as never,
});
useDesk.setState({ view: "rooms", activeRoom: null, inbox: false } as never);
await readAllNeeds();

type Tone = "working" | "blocked" | "done" | "idle";

const Mark = ({ who }: { who: "you" | "desk" }) => (
  <span className={`mark mark-md${who === "you" ? " mark-person" : ""}`}>
    <span className="mark-face" style={{ background: who === "you" ? "var(--mark6)" : "var(--mark2)" }}>
      {who === "you" ? "Y" : "D"}
    </span>
  </span>
);

const Dot = ({ tone }: { tone: Tone }) => <span className={tone === "idle" ? "dot" : `dot dot-${tone}`} aria-hidden="true" />;

interface Reply {
  tone: Tone;
  replies: number;
  said: string;
  facts?: string[];
  on?: boolean;
}

function Msg({ who, at, text, reply, quote }: { who: "you" | "desk"; at: string; text: ReactNode; reply?: Reply; quote?: string }) {
  return (
    <div className="room-msg">
      <article className={`msg msg-${who === "you" ? "user" : "assistant"}`}>
        <Mark who={who} />
        <div className="msg-body">
          <span className="msg-head">
            <b className="display">{who === "you" ? "You" : "Desk"}</b> <span className="faint small">{at}</span>
          </span>
          {quote && <span className="mk-quote small">↳ answering “{quote}”</span>}
          <p className="msg-text">{text}</p>
        </div>
      </article>
      {reply && <ReplyChip {...reply} />}
    </div>
  );
}

function ReplyChip({ tone, replies, said, facts = [], on }: Reply) {
  return (
    <button type="button" className={`thread-bar thread-chip small mk-reply mk-reply-${tone}`} aria-current={on ? "true" : undefined}>
      <span className="thread-marks">
        <span className="mark mark-xs">
          <span className="mark-face" style={{ background: "var(--mark2)" }}>
            D
          </span>
        </span>
      </span>
      <Dot tone={tone} />
      <span className="mk-reply-said">{said}</span>
      {facts.map((f) => (
        <span key={f} className="mk-fact mono">
          {f}
        </span>
      ))}
      <span className="thread-count faint">· {replies === 1 ? "1 reply" : `${replies} replies`}</span>
    </button>
  );
}

interface Row {
  tone: Tone;
  title: string;
  line: string;
  facts: string[];
  unread?: boolean;
}

const NEEDS: Row[] = [{ tone: "blocked", title: "Kestrel alert spam in #ops", line: "Mute it for a day, or raise the threshold?", facts: [] }];
const WORKING: Row[] = [
  { tone: "working", title: "Northwind staging timeouts", line: "Reading the nginx logs · 12m", facts: ["1 session"], unread: true },
  { tone: "working", title: "Northwind invoice export as CSV", line: "CI running on the PR", facts: ["PR #17"] },
  { tone: "working", title: "Larkspur PRs waiting for review", line: "Merged 2 · 2 sessions rebasing the rest", facts: ["2 sessions", "PR #43", "PR #44"] },
  { tone: "working", title: "Faster larkspur memory recall", line: "Profiling recall on long histories · 40m", facts: ["1 session"] },
];
const WAITING: Row[] = [{ tone: "idle", title: "Bramble landing page copy", line: "Waits on Sam's review · due Fri", facts: [] }];
const STALLED: Row[] = [{ tone: "idle", title: "Devbox out of disk overnight", line: "Nothing running since 11:20 · Desk was told", facts: [] }];
const FINISHED = 9;

function BoardRow({ row, compact }: { row: Row; compact?: boolean }) {
  return (
    <button type="button" className={`side-row work-row mk-row${row.unread ? " unread" : ""}`}>
      <Dot tone={row.tone} />
      <span className="work-row-title">{row.title}</span>
      {row.tone === "blocked" ? <span className="badge mk-badge-needs">1</span> : <span />}
      <span className={`work-row-line${row.tone === "blocked" ? " mk-line-needs" : ""}`}>{row.line}</span>
      {!compact && row.facts.length > 0 && (
        <span className="mk-row-facts">
          {row.facts.map((f) => (
            <span key={f} className="mk-fact mono">
              {f}
            </span>
          ))}
        </span>
      )}
    </button>
  );
}

function Group({ name, rows, tone, compact }: { name: string; rows: Row[]; tone?: "needs"; compact?: boolean }) {
  return (
    <div className="work-group" role="group" aria-label={name}>
      <span className="side-label work-label">
        <span className={tone ? `work-label-${tone}` : undefined}>{name}</span>
        <span className="work-label-count">{rows.length}</span>
      </span>
      {rows.map((r) => (
        <BoardRow key={r.title} row={r} compact={compact} />
      ))}
    </div>
  );
}

const Chevron = ({ up, down }: { up?: boolean; down?: boolean }) => (
  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <path d={up ? "M2 6.5l3-3 3 3" : down ? "M2 3.5l3 3 3-3" : "M3 2l4 3-4 3"} />
  </svg>
);

function Board() {
  return (
    <aside className="work-channels mk-board" aria-label="Desk's work">
      <header className="work-head">
        <h2>Work</h2>
        <span className="faint small">live</span>
      </header>
      <nav className="work-list">
        <Group name="Needs you" rows={NEEDS} tone="needs" />
        <Group name="Working" rows={WORKING} />
        <Group name="Waiting" rows={WAITING} />
        <Group name="Stalled" rows={STALLED} />
        <div className="work-group">
          <button type="button" className="side-label work-label work-fold">
            <span className="grp-chevron" aria-hidden="true">
              <Chevron />
            </span>
            <span>Finished today</span>
            <span className="work-label-count">{FINISHED}</span>
          </button>
        </div>
      </nav>
      <footer className="work-foot mk-foot small faint">Each row opens its thread in the chat.</footer>
    </aside>
  );
}

function Strip() {
  const all = [...NEEDS, ...WORKING, ...WAITING, ...STALLED];
  return (
    <div className={`mk-strip${open ? " mk-strip-open" : ""}`}>
      {open && (
        <div className="mk-strip-list">
          <Group name="Needs you" rows={NEEDS} tone="needs" compact />
          <Group name="Working" rows={WORKING} compact />
          <Group name="Waiting" rows={WAITING} compact />
          <Group name="Stalled" rows={STALLED} compact />
          <span className="side-label work-label">
            <span className="grp-chevron" aria-hidden="true">
              <Chevron />
            </span>
            <span>Finished today</span>
            <span className="work-label-count">{FINISHED}</span>
          </span>
        </div>
      )}
      <button type="button" className="mk-strip-bar small">
        <span className="mk-strip-dots">
          {all.map((r) => (
            <Dot key={r.title} tone={r.tone} />
          ))}
        </span>
        <b>In progress ({all.length})</b>
        <span className="mk-line-needs">· 1 needs you</span>
        <span className="faint">· 4 working · 1 waiting · 1 stalled</span>
        <span className="mk-strip-chev faint">
          <Chevron up={!open} down={open} />
        </span>
      </button>
    </div>
  );
}

function Conversation() {
  return (
    <div className="room-scroll dm-scroll">
      <div className="dm-list mk-list">
        <Msg who="desk" at="This computer · 08:30" text="Morning. Overnight the desk nightly went red on a flaky voice test; Quarry prod is healthy." />
        <Msg
          who="you"
          at="This computer · 08:50"
          text="ok Sam told me that all requests to the northwind staging box are timing out since this morning, can you look"
          reply={{ tone: "working", replies: 4, said: "Desk is on it: a session is reading the staging box's nginx logs", facts: ["northwind-staging-timeouts"] }}
        />
        <Msg
          who="you"
          at="This computer · 08:51"
          text="and I dont understand why nobody picked up the larkspur PRs, there are 4 of them sitting there green"
          reply={{ tone: "working", replies: 4, said: "Desk checked the larkspur PRs: merged #41 and #42; sessions are rebasing #43 and #44", facts: ["2 sessions"], on: thread }}
        />
        <Msg
          who="you"
          at="This computer · 08:51"
          text="check quarry prod is still on the new image and the scrape is fine"
          reply={{ tone: "done", replies: 2, said: "Quarry prod runs 4fbea12c, and the metrics scrape is healthy" }}
        />
        <Msg
          who="you"
          at="This computer · 08:52"
          text="can you get kestrel to stop spamming the #ops channel with the same alert"
          reply={{ tone: "blocked", replies: 2, said: "Needs you: mute it for a day, or raise the disk threshold to 90%?" }}
        />
        <Msg who="desk" at="This computer · 08:52" text="On it, all four. Each answer comes under your message." />
        <Msg who="desk" at="This computer · 08:58" quote="check quarry prod is still on the new image…" text="Quarry prod runs 4fbea12c, the new image, and the metrics scrape is healthy." />
        <Msg who="you" at="This computer · 09:40" text="what's the bramble domain renewal date?" />
        <Msg who="desk" at="This computer · 09:40" text="14 March 2027. Auto-renew is on, on the company card." />
        <Msg
          who="you"
          at="This computer · 10:05"
          text="Sam wants the northwind invoice export as CSV not PDF"
          reply={{ tone: "working", replies: 5, said: "A session made the change; CI is running on the PR", facts: ["northwind-invoice-csv", "PR #17"] }}
        />
        <Msg
          who="you"
          at="This computer · 10:20"
          text="make the larkspur memory recall faster, its slow on long histories"
          reply={{ tone: "working", replies: 2, said: "A session is profiling recall on a 40k-message history", facts: ["larkspur-recall-perf"] }}
        />
      </div>
    </div>
  );
}

function ThreadPanel() {
  return (
    <aside className="thread-panel mk-thread" aria-label="Thread">
      <header className="mk-thread-head">
        <b className="display">Thread</b>
        <span className="faint small">Larkspur PRs · Desk is on it · 2 sessions working</span>
      </header>
      <div className="room-scroll mk-thread-scroll">
        <Msg who="you" at="08:51" text="and I dont understand why nobody picked up the larkspur PRs, there are 4 of them sitting there green" />
        <Msg who="desk" at="08:53" text="Checking the 4 open PRs on acme/larkspur now." />
        <Msg who="desk" at="09:02" text="#41 and #42 were green with no conflicts: merged both. #43 and #44 conflict with main since the fastembed bump, so I started a session on each to rebase." />
        <div className="mk-sessions small">
          <span className="mk-fact mono">larkspur-pr-43 · working</span>
          <span className="mk-fact mono">larkspur-pr-44 · working</span>
        </div>
        <Msg who="you" at="09:30" text="ok, merge them too once they're green" />
        <Msg who="desk" at="09:31" text="Will do. I'll say here when both are in." />
      </div>
      <form className="composer">
        <textarea rows={1} placeholder="Reply about the larkspur PRs" />
        <button type="button" className="btn btn-signal composer-send" disabled>
          Send
        </button>
      </form>
    </aside>
  );
}

function Stage() {
  return (
    <div className="work-split">
      {option === "a" && <Board />}
      <main className="room" aria-label="Conversation with Desk">
        <header className="room-head">
          <span className="mark mark-lg">
            <span className="mark-face" style={{ background: "var(--mark2)" }}>
              D
            </span>
          </span>
          <span className="room-title">
            <span className="room-title-name">
              <h1 className="display-lg">Desk</h1>
            </span>
            <span className="faint small">This computer · 3 helpers working</span>
          </span>
          <div className="tabs agent-tabs" role="tablist">
            <button type="button" role="tab" aria-selected="true">
              Chat
            </button>
            <button type="button" role="tab" aria-selected="false">
              Settings
            </button>
            <button type="button" role="tab" aria-selected="false">
              Files
            </button>
          </div>
        </header>
        <div className="dm-body">
          <div className="timeline">
            <Conversation />
          </div>
        </div>
        {option === "b" && <Strip />}
        <div className="activity-line tone-done">
          <span className="activity-open activity-idle">
            <span className="status-dot" aria-hidden="true" />
            <span className="activity-words">Desk is ready · 3 helpers working</span>
          </span>
        </div>
        <form className="composer">
          <textarea rows={1} placeholder="Message Desk" />
          <button type="button" className="btn btn-signal composer-send" disabled>
            Send
          </button>
        </form>
      </main>
      {thread && <ThreadPanel />}
    </div>
  );
}

const noop = () => undefined;
createRoot(document.getElementById("root")!).render(
  <div className="app">
    <Sidebar onAsk={noop} onNewSession={noop} onNewRoom={noop} onNewCrew={noop} onSettings={noop} />
    <div className="stage">
      <div className="stage-row">
        <div className="stage-main">
          <Stage />
        </div>
      </div>
    </div>
  </div>,
);
