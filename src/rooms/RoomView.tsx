import { useEffect, useId, useMemo, useRef, useState } from "react";
import { plainError } from "../ui/plainError";
import { NotShared } from "./share";
import { AttachButton, DropOverlay, PendingFiles, pasteFiles, useFileDrop, usePendingFiles } from "../attachments/Compose";
import { useChat } from "../chat/store";
import { agentKey, type Agent } from "../chat/types";
import { useNeeds } from "../floor/store";
import { useDesk, type RoomDraft } from "../hub/store";
import type { Room, RoomMessage } from "../hub/types";
import { AgentMark } from "../ui/Mark";
import { say, stopAll } from "./engine";
import { useAuthor } from "./names";
import { MemberMark } from "./MemberMark";
import { ThreadBar } from "./ThreadBar";
import { readAllHere, Timeline } from "./Timeline";
import { insertMention, mentionAt, mentionFor, suggestions } from "./mentions";
import { memberKey } from "./routing";
import { draftKey, useDraft } from "../restore/drafts";
import { useUi } from "../shell/ui";
import { EmojiButton } from "../emoji/EmojiButton";
import { useEmojiInput } from "../emoji/useEmojiInput";
import { SidePanel } from "../panels/Stage";
import { useFocusRequest } from "../shell/focus";
import { inRoom } from "../unread/badges";
import { useInPane } from "./inPane";
import { WORDLESS } from "../threads/list";
import { firstSummary } from "../threads/summary";

/** Files dropped anywhere on a room or thread go with its next message. */
type Files = ReturnType<typeof usePendingFiles>;

function Composer({ room, threadId, placeholder, files }: { room: Room; threadId: string | null; placeholder: string; files: Files }) {
  const fail = useDesk((s) => s.fail);
  const roster = useChat((s) => s.roster);
  const hubs = useChat((s) => s.hubs);
  // Kept per room and thread until it's sent (and through a crash).
  const [draft, setDraft] = useDraft(draftKey.room(room.id, threadId));
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  // Escape closes the list until you type on.
  const [dismissed, setDismissed] = useState<number | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  // Ask… on a message: its quote and an @ are added to what's typed, with
  // the mention list open.
  useFocusRequest(threadId ? `room:${room.id}/${threadId}` : `room:${room.id}`, field, (text) => {
    const next = draft.trim() ? `${draft.trimEnd()}\n\n${text}` : text;
    setDraft(next);
    setCaret(next.length);
    setDismissed(null);
    requestAnimationFrame(() => field.current?.setSelectionRange(next.length, next.length));
  });
  // A thread reply can go to the room's timeline too; never kept between sends.
  const [alsoInRoom, setAlsoInRoom] = useState(false);
  const listId = useId();

  const typing = mentionAt(draft, caret);
  const emoji = useEmojiInput({ field, value: draft, setValue: setDraft });
  const options = typing && dismissed !== typing.start ? suggestions(typing.query, roster, room.members) : [];
  const open = options.length > 0;
  const current = Math.min(active, options.length - 1);
  const inRoom = (a: Agent) => room.members.some((m) => m.hub === a.hubId && m.agent === a.id);
  const home = (a: Agent) => hubs.find((h) => h.id === a.hubId)?.label ?? a.hubId;

  const pick = (a: Agent) => {
    if (!typing) return;
    const next = insertMention(draft, typing.start, caret, mentionFor(a, roster, hubs));
    setDraft(next.text);
    setCaret(next.caret);
    setActive(0);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(next.caret, next.caret);
    });
  };

  const [sending, setSending] = useState(false);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = emoji.settle(draft);
    const picked = files.files;
    if ((!text.trim() && !picked.length) || sending) return;
    setDraft("");
    setCaret(0);
    setSending(true);
    const also = alsoInRoom;
    setAlsoInRoom(false);
    say(room, text, threadId, picked, { alsoInRoom: also })
      .then(() => files.sent(picked))
      .catch((err: unknown) => {
        setDraft(text);
        // You said no to sharing the room: the message waits, unsent.
        if (err instanceof NotShared) return;
        if (picked.length) files.setProblem(plainError(err));
        else fail(err, { what: "sending your message" });
      })
      .finally(() => setSending(false));
  };
  return (
    <form className="composer composer-mentions composer-files" onSubmit={submit} data-composer="">
      <PendingFiles pending={files.pending} problem={files.problem} onRemove={files.remove} />
      {open && (
        <ul className="mention-menu" role="listbox" id={listId} aria-label="Mention someone">
          {options.map((a, i) => (
            <li
              key={agentKey(a)}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === current}
              className="mention-option"
              onMouseDown={(e) => {
                e.preventDefault();
                pick(a);
              }}
              onMouseEnter={() => setActive(i)}
            >
              <AgentMark agent={agentKey(a)} name={a.name} size="sm" />
              <b>{a.name}</b>
              <span className="faint small">
                {home(a)}
                {inRoom(a) ? "" : " · not in the room yet — mentioning adds them"}
              </span>
            </li>
          ))}
        </ul>
      )}
      {emoji.menu}
      <AttachButton onFiles={files.add} disabled={sending} />
      <textarea
        ref={field}
        rows={1}
        value={draft}
        placeholder={placeholder}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open || emoji.open}
        aria-controls={open ? listId : emoji.open ? emoji.listId : undefined}
        aria-activedescendant={open ? `${listId}-${current}` : emoji.activeId}
        onChange={(e) => {
          setDraft(e.target.value);
          setCaret(e.target.selectionStart ?? e.target.value.length);
          setActive(0);
          setDismissed(null);
          emoji.onChange(e);
        }}
        onSelect={(e) => {
          setCaret(e.currentTarget.selectionStart ?? 0);
          emoji.onSelect(e);
        }}
        onFocus={emoji.onFocus}
        onPaste={pasteFiles(files.add)}
        onKeyDown={(e) => {
          if (emoji.onKeyDown(e)) return;
          if (open) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const step = e.key === "ArrowDown" ? 1 : -1;
              setActive((current + step + options.length) % options.length);
              return;
            }
            if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
              e.preventDefault();
              pick(options[current]!);
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setDismissed(typing!.start);
              return;
            }
          }
          if (e.key === "Enter" && !e.shiftKey) submit(e);
        }}
      />
      <EmojiButton onPick={emoji.insert} disabled={sending} />
      <button type="submit" className="btn btn-signal" disabled={sending || (!draft.trim() && !files.pending.length)}>
        {sending ? "Sending…" : "Send"}
      </button>
      {threadId && (
        <label className="also-in-room small">
          <input type="checkbox" checked={alsoInRoom} onChange={(e) => setAlsoInRoom(e.target.checked)} /> Also send to the room
        </label>
      )}
    </form>
  );
}

/** Shift+Esc marks where it was pressed read: kept from Stage's Esc, which
 *  would otherwise also leave a focused panel. */
const shiftEscape = (e: React.KeyboardEvent, room: string, thread: string | null) => {
  if (e.key !== "Escape" || !e.shiftKey || e.defaultPrevented) return;
  e.preventDefault();
  e.stopPropagation();
  readAllHere(room, thread);
};

/** The thread open in the room Rooms shows, while its first message is
 *  loaded: it opens as a column on the right. */
export function useOpenThread(): { room: Room; thread: string } | null {
  const room = useDesk((s) => (s.view === "rooms" && s.activeRoom ? s.rooms[s.activeRoom] : undefined));
  const thread = useUi((u) => (room ? (u.roomThreads[room.id] ?? null) : null));
  const loaded = useDesk((s) => !!(room && thread && s.timelines[room.id]?.some((m) => m.id === thread)));
  return room && thread && loaded ? { room, thread } : null;
}

const NO_DRAFTS: RoomDraft[] = [];
const NO_MESSAGES: RoomMessage[] = [];

/** A room's thread: its first message, the replies, and a reply box. */
export function ThreadPanel({ room, thread }: { room: Room; thread: string }) {
  const setRoomThread = useUi((u) => u.setRoomThread);
  const parent = useDesk((s) => s.timelines[room.id]?.find((m) => m.id === thread));
  const all = useDesk((s) => s.timelines[room.id]) ?? NO_MESSAGES;
  const drafts = useDesk((s) => s.roomDrafts[room.id]) ?? NO_DRAFTS;
  const author = useAuthor();
  const floorNeeds = useNeeds();
  const needs = useMemo(() => inRoom(floorNeeds, room.id), [floorNeeds, room.id]);
  if (!parent) return null;
  const replies = all.filter((m) => m.threadId === parent.id);
  const summary = firstSummary([parent.content, replies[0]?.content]);
  const writers = [...new Set([parent.author, ...replies.map((m) => m.author)])];
  return (
    <SidePanel
      className="thread-panel"
      label="Thread"
      noun="the thread"
      onClose={() => setRoomThread(room.id, null)}
      title={
        <span className="thread-head">
          <span className="thread-head-row">
            <b className="display rpanel-name" title={summary?.full}>
              {summary?.short ?? WORDLESS}
            </b>
            <span className="member-stack">
              {writers.map((w) => (
                <MemberMark key={w} member={w} name={author(w).name} size="sm" />
              ))}
            </span>
          </span>
          <ThreadBar
            room={room.id}
            parent={parent}
            count={parent.replyCount ?? replies.length}
            drafts={drafts.filter((d) => d.threadId === parent.id)}
            authors={parent.replyAuthors ?? []}
            needs={needs}
          />
        </span>
      }
    >
      <RoomThreadBody room={room} thread={parent.id} />
    </SidePanel>
  );
}

/** What a room's thread holds, wherever it shows: its first message, the
 *  replies, and a reply box, taking dropped files. */
export function RoomThreadBody({ room, thread }: { room: Room; thread: string }) {
  const files = usePendingFiles();
  const drop = useFileDrop(files.add, files.setProblem);
  return (
    <div className="thread-body drop-target" {...drop.handlers} onKeyDown={(e) => shiftEscape(e, room.id, thread)}>
      <Timeline room={room} thread={thread} />
      <Composer room={room} threadId={thread} placeholder="Reply in thread — @ someone to ask them" files={files} />
      {drop.dragging && <DropOverlay to="the thread" />}
    </div>
  );
}

export function RoomView({ room }: { room: Room }) {
  const openThread = useDesk((s) => s.openThread);
  const drafts = useDesk((s) => s.roomDrafts[room.id]) ?? NO_DRAFTS;
  const files = usePendingFiles();
  const drop = useFileDrop(files.add, files.setProblem);
  // The open thread, per room (and across launches): shown beside, as a
  // column of its own.
  const thread = useUi((u) => u.roomThreads[room.id] ?? null);
  const connected = useDesk((s) => s.connected);
  const liveCount = drafts.filter((d) => d.state === "live").length;
  // A thread put back on launch, or open while the hub restarted: its
  // replies are read (again).
  useEffect(() => {
    if (thread && connected) void openThread(room.id, thread);
  }, [room.id, thread, connected, openThread]);

  const author = useAuthor();
  // In a grid's pane, under the pane's own header: the timeline and the
  // composer alone.
  const inPane = useInPane();
  const Root = inPane ? "div" : "main";

  return (
    <Root
      className={`room ${inPane ? "room-in-pane" : ""} drop-target`}
      aria-label={`Room ${room.name}`}
      {...drop.handlers}
      onKeyDown={(e) => shiftEscape(e, room.id, null)}
    >
      {!inPane && (
        <header className="room-head">
          <span className="room-title">
            <span className="room-title-row">
              <h1 className="display-lg">
                <button
                  type="button"
                  className="room-name-btn"
                  title="Room details"
                  onClick={() => useUi.getState().setRoomDetails({ room: room.id, rename: false })}
                >
                  {room.name}
                </button>
              </h1>
              <span className="member-stack">
                {room.members.map((m) => (
                  <AgentMark key={memberKey(m)} agent={memberKey(m)} name={author(memberKey(m)).name} size="sm" />
                ))}
              </span>
            </span>
            <span className="faint small">
              {room.members.map((m) => `@${author(memberKey(m)).name}`).join(" ") || "No members yet"}
              {room.defaultMember ? ` · unaddressed messages go to @${author(room.defaultMember).name}` : ""}
            </span>
          </span>
          <span className="room-head-actions">
            {liveCount >= 2 && (
              <button type="button" className="btn btn-ghost" onClick={() => stopAll(room.id)}>
                Stop all ({liveCount})
              </button>
            )}
            <button
              type="button"
              className="icon-btn-sm"
              aria-label="Search this room"
              title="Search this room"
              onClick={() => useUi.getState().setSearch(`in:#${room.slug} `)}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                <circle cx="7" cy="7" r="4.5" />
                <path d="M10.5 10.5L14 14" />
              </svg>
            </button>
          </span>
        </header>
      )}
      <Timeline room={room} thread={null} />
      <Composer
        room={room}
        threadId={null}
        placeholder={inPane ? `Message ${room.name}` : `Message ${room.name} — @ someone to ask them, or to bring them in`}
        files={files}
      />
      {drop.dragging && <DropOverlay to={room.name} />}
    </Root>
  );
}
