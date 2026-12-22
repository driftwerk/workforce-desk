import { useRef, useState } from "react";
import { resumeChannel, setChannelState, stopChannel, type ChannelState, type WorkChannel } from "../chat/channels";
import { isRunning, useChat } from "../chat/store";
import { threadKey } from "../chat/thread";
import { FEATURES, type Agent, type HubAccount } from "../chat/types";
import { dayClock } from "../floor/time";
import { openLink } from "../shell/links";
import { Menu, type MenuEntry } from "../ui/Menu";
import { plainError } from "../ui/plainError";
import { DmThreadBody } from "./DmThread";
import { liftsPause } from "./bossState";
import { usePicked } from "./picked";
import { chipOf, prLabel, titleOf } from "./workList";

// A boss's work channel in place of its main conversation (DW-927 §9.3):
// the way back to main, its title and where it stands, the facts of its
// work its hub says, what you can do to it, and its conversation.

/** What `key`'s conversation is doing while its own turn runs here. */
export const useStep = (key: string): string | undefined =>
  useChat((s) => {
    const c = s.conversations[key];
    return isRunning(c) ? (c?.working?.step ?? "Thinking") : undefined;
  });

/** What can be done to channel `c` from its header, how it is said, and
 *  what it says once done while `c` is still paused, when that is more
 *  than the list shows. */
type Act = { label: string; run: (hub: HubAccount, agent: string, conversation: string) => Promise<string | void> };

const stated = (label: string, state: ChannelState): Act => ({ label, run: (hub, agent, conversation) => setChannelState(hub, agent, conversation, state) });

const DONE = stated("Mark done", "done");
const REOPEN = stated("Reopen", "open");
const ARCHIVE = stated("Archive", "archived");
const STOP: Act = { label: "Stop this channel", run: stopChannel };
/** What a Resume that lifted nothing says, where its hub doesn't say why. */
export const STAYS_PAUSED = "It stays paused while everything is stopped or work channels are off.";

const RESUME: Act = {
  label: "Resume",
  run: async (hub, agent, conversation) => {
    const { lifted, said } = await resumeChannel(hub, agent, conversation);
    return lifted ? undefined : (said ?? STAYS_PAUSED);
  },
};

/** Whether Resume lifts what paused channel `c`. */
export const resumesChannel = (c: WorkChannel): boolean => liftsPause(c.paused, c.resumable);

/** The facts of `c`'s work its hub says: its ticket, the sessions at it,
 *  its PR and when it opened. */
function Facts({ c }: { c: WorkChannel }) {
  const facts = [
    c.ticket && (
      <span key="ticket" className="channel-fact">
        <span className="mono">{c.ticket}</span>
        {c.ticketTitle && <b>{c.ticketTitle}</b>}
      </span>
    ),
    ...c.sessions.map((s) => (
      <span key={`session:${s.id}`} className="channel-fact">
        <span className={s.state === "working" ? "dot dot-working" : "dot"} aria-hidden="true" />
        <b>{s.name}</b>
      </span>
    )),
    c.pr && (
      <span key="pr" className="channel-fact">
        <b>{prLabel(c.pr)}</b>
      </span>
    ),
    c.openedAt && (
      <span key="opened" className="channel-fact">
        opened {dayClock(c.openedAt)}
      </span>
    ),
  ].filter(Boolean);
  return facts.length ? <p className="channel-facts small">{facts}</p> : null;
}

/** What writing in channel `c` does besides: reopens it once done, and
 *  lifts your Stop, as Resume does. */
const writingDoes = (c: WorkChannel): string | undefined =>
  c.state !== "open" ? "Writing here reopens the channel" : c.paused === "stop" ? "Writing here resumes the channel" : undefined;

/** Channel `c` of boss `agent` (`base`), in place of its main conversation. */
export function ChannelPane({ base, agent, hub, c }: { base: string; agent: Agent; hub: HubAccount; c: WorkChannel }) {
  const key = threadKey(base, c.anchor);
  const thinking = useStep(key) !== undefined || c.running;
  const resumes = useChat((s) => !!s.conversations[base]?.features?.has(FEATURES.channelResume));
  const loadChannels = useChat((s) => s.loadChannels);
  const [, show] = usePicked(base);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const more = useRef<HTMLButtonElement>(null);
  const chip = chipOf(c, thinking);
  const closed = c.state !== "open";
  const title = titleOf(c);
  const act = async ({ run }: Act) => {
    setBusy(true);
    setProblem(null);
    try {
      const said = await run(hub, agent.id, c.conversation);
      await loadChannels(base);
      const now = useChat.getState().channels[base]?.find((x) => x.conversation === c.conversation);
      if (said && now?.paused) setProblem(said);
    } catch (e) {
      setProblem(plainError(e));
    }
    setBusy(false);
  };
  const menu: MenuEntry[] = [
    ...((thinking || c.queued) && !c.paused ? [STOP] : []),
    ...(resumesChannel(c) && resumes ? [RESUME] : []),
    ...(c.state !== "archived" ? [ARCHIVE] : []),
  ].map((a) => ({ kind: "item", label: a.label, disabled: busy, onSelect: () => void act(a) }));
  const head = (
    <>
      <header className="channel-head">
        <button type="button" className="channel-crumb small" onClick={() => show(null)}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M7.5 2.5L4 6l3.5 3.5" />
          </svg>
          {agent.name} · Main
        </button>
        <div className="channel-title-row">
          <span className="channel-hash" aria-hidden="true">
            #
          </span>
          <h1 className="display-lg">{title}</h1>
          <span className={`status-chip tone-${chip.tone}`}>
            <span className={chip.live ? "status-dot status-dot-live" : "status-dot"} aria-hidden="true" />
            {chip.label}
          </span>
          <span className="channel-actions">
            {c.slack && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => openLink(c.slack!)}>
                Slack
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void act(closed ? REOPEN : DONE)}>
              {closed ? REOPEN.label : DONE.label}
            </button>
            {menu.length > 0 && (
              <button
                ref={more}
                type="button"
                className="icon-btn-sm"
                aria-label={`More for #${title}`}
                aria-haspopup="menu"
                aria-expanded={!!menuAt}
                onClick={() => {
                  const r = more.current?.getBoundingClientRect();
                  setMenuAt({ x: r?.left ?? 0, y: r?.bottom ?? 0 });
                }}
              >
                <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
                  <circle cx="3" cy="7" r="1.3" />
                  <circle cx="7" cy="7" r="1.3" />
                  <circle cx="11" cy="7" r="1.3" />
                </svg>
              </button>
            )}
          </span>
        </div>
        <Facts c={c} />
        {c.paused && c.state === "open" && (
          <p className="channel-done small" role="status" aria-label={`#${title} is paused`}>
            <span className="dot dot-blocked" aria-hidden="true" />
            <span>{c.pausedSaid ?? "Paused."}</span>
            {resumesChannel(c) && resumes && (
              <button type="button" className="link small" disabled={busy} onClick={() => void act(RESUME)}>
                Resume
              </button>
            )}
          </p>
        )}
        {problem && (
          <p className="small state-blocked" role="alert">
            {problem}
          </p>
        )}
      </header>
      {c.state === "done" && (
        <p className="channel-done small" role="status">
          <span className="dot dot-done" aria-hidden="true" />
          <span>
            Done{c.doneEvidence ? ` · ${c.doneEvidence}` : ""}. It moves to Archived
            {c.archivesAt ? ` on ${dayClock(c.archivesAt)}` : " when its ticket closes, or a week after it was done"}; it stays searchable.
          </span>
          <button type="button" className="link small" disabled={busy} onClick={() => void act(ARCHIVE)}>
            Archive now
          </button>
        </p>
      )}
    </>
  );
  return (
    <main className="room channel-pane" aria-label={`#${title}`}>
      {menuAt && <Menu label={`#${title}`} at={menuAt} entries={menu} onClose={() => setMenuAt(null)} />}
      <DmThreadBody agent={agent} hub={hub} parent={c.anchor} channel={title} writing={writingDoes(c)} head={head} />
    </main>
  );
}
