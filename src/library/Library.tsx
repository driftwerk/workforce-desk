import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { useShallow } from "zustand/react/shallow";
import { useChat } from "../chat/store";
import { hubShown } from "../chat/types";
import { askDeskTo, useCanAskDesk } from "../ui/askDesk";
import type { ItemKind, ItemStatus } from "./api";
import { LibraryCard } from "./Card";
import { Details } from "./Details";
import { allItems, libraryHubs, pickedItem, pickItem, readAllLibraries, setLibraryQuery, showKind, useLibrary, type Held } from "./store";
import { makeAsk } from "./words";
import "../styles/library.css";

// The Library: the widgets, apps and feeds your agents made, across your
// hubs. Tabs by kind, a search and a status filter the hubs answer, a card
// for each item, and the details of the one picked.

/** How long the search waits for typing to stop before asking. */
export const SEARCH_WAIT_MS = 250;

const TABS: readonly [ItemKind, string][] = [
  ["widget", "Widgets"],
  ["app", "Apps"],
  ["feed", "Feeds"],
];

/** Where an arrow, Home or End moves from tab `at`, as tabs do. */
const TAB_KEYS: Record<string, (at: number) => number> = {
  ArrowRight: (at) => (at + 1) % TABS.length,
  ArrowLeft: (at) => (at + TABS.length - 1) % TABS.length,
  Home: () => 0,
  End: () => TABS.length - 1,
};

const STATUSES: readonly [ItemStatus | null, string][] = [
  [null, "All"],
  ["published", "Published"],
  ["draft", "Draft"],
];

const NONE_YET: Record<ItemKind, string> = {
  widget: "No widgets yet. Ask Desk to make one.",
  app: "No apps yet. Ask Desk to make one.",
  feed: "No feeds yet. Ask Desk to make one.",
};

/** The search box: what's typed, sent once typing stops. */
function Search() {
  const sent = useLibrary((s) => s.query.q);
  const [typed, setTyped] = useState(sent);
  useEffect(() => {
    if (typed === sent) return;
    const t = setTimeout(() => void setLibraryQuery({ q: typed }), SEARCH_WAIT_MS);
    return () => clearTimeout(t);
  }, [typed, sent]);
  return (
    <input
      type="search"
      className="lib-search"
      placeholder="Search by name, source or what it shows"
      aria-label="Search the Library"
      value={typed}
      onChange={(e) => setTyped(e.target.value)}
    />
  );
}

/** What the grid says when it has no cards. */
function emptyText(kind: ItemKind, narrowed: boolean, reading: boolean, failed: boolean): string {
  if (reading) return "Reading your Library…";
  if (failed) return "Couldn’t read your Library just now. It’s read again when your workspace says something changed.";
  return narrowed ? "Nothing here matches that." : NONE_YET[kind];
}

export function Library() {
  const hubs = useChat(useShallow(libraryHubs));
  const allHubs = useChat((s) => s.hubs);
  const { items, failed, query, picked } = useLibrary(useShallow((s) => ({ items: s.items, failed: s.failed, query: s.query, picked: s.picked })));
  const kind = useLibrary((s) => s.kind);
  const setKind = showKind;
  const pickedKind = useLibrary((s) => pickedItem(s)?.item.kind);
  useEffect(() => {
    if (pickedKind) showKind(pickedKind);
  }, [picked, pickedKind]);
  const canAsk = useCanAskDesk();
  const tabsId = useId();
  const tabId = (k: ItemKind) => `${tabsId}-${k}`;
  const panel = { id: `${tabsId}-panel`, role: "tabpanel", "aria-labelledby": tabId(kind) } as const;
  const tabKeys = (e: KeyboardEvent<HTMLButtonElement>, at: number) => {
    const to = TAB_KEYS[e.key]?.(at);
    if (to === undefined) return;
    e.preventDefault();
    setKind(TABS[to]![0]);
    document.getElementById(tabId(TABS[to]![0]))?.focus();
  };
  const ids = hubs.map((h) => h.id).join(" ");
  useEffect(() => void readAllLibraries(), [ids]);
  const held = allItems(Object.fromEntries(hubs.map((h) => [h.id, items[h.id] ?? []])));
  const shown = held.filter((h) => h.item.kind === kind);
  const selected: Held | null = shown.find((h) => h.hubId === picked?.hubId && h.item.id === picked.id) ?? shown[0] ?? null;
  const reading = hubs.some((h) => !items[h.id] && !failed[h.id]);
  const allFailed = hubs.length > 0 && hubs.every((h) => failed[h.id]);
  return (
    <main className="screen" aria-label="Library">
      <div className="lib-main">
        <header className="screen-head lib-head">
          <div className="lib-title-row">
            <h1 className="display-lg">Library</h1>
            <span className="lib-gap" />
            {canAsk && (
              <button type="button" className="btn btn-signal" onClick={() => askDeskTo(makeAsk(kind))}>
                Ask Desk to make one…
              </button>
            )}
          </div>
          <div className="tabs lib-tabs" role="tablist" aria-label="Kind">
            {TABS.map(([k, label], i) => (
              <button
                key={k}
                id={tabId(k)}
                type="button"
                role="tab"
                aria-selected={k === kind}
                aria-controls={panel.id}
                tabIndex={k === kind ? 0 : -1}
                onClick={() => setKind(k)}
                onKeyDown={(e) => tabKeys(e, i)}
              >
                {label} <span className="faint">{held.filter((h) => h.item.kind === k).length}</span>
              </button>
            ))}
          </div>
          <div className="lib-filters">
            <Search />
            <div className="seg lib-status" role="group" aria-label="Status">
              {STATUSES.map(([s, label]) => (
                <button key={label} type="button" aria-pressed={query.status === s} onClick={() => void setLibraryQuery({ status: s })}>
                  {label}
                </button>
              ))}
            </div>
          </div>
        </header>
        {!hubs.length ? (
          <p {...panel} className="lib-empty muted">None of your workspaces keeps a Library yet. It arrives with their next update.</p>
        ) : shown.length ? (
          <div {...panel} className="lib-grid">
            {shown.map((h) => (
              <LibraryCard
                key={`${h.hubId}/${h.item.id}`}
                item={h.item}
                hub={hubShown(allHubs, h.hubId)}
                on={selected === h}
                onPick={() => pickItem({ hubId: h.hubId, id: h.item.id })}
              />
            ))}
          </div>
        ) : (
          <p {...panel} className="lib-empty muted">{emptyText(kind, !!query.status || !!query.q.trim(), reading && !held.length, allFailed)}</p>
        )}
      </div>
      <Details held={selected} />
    </main>
  );
}
