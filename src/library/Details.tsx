import type { FeedFrame } from "@workforce/rich";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useChat } from "../chat/store";
import { Confirm } from "../ui/Confirm";
import { askDeskTo, useCanAskDesk } from "../ui/askDesk";
import { plainError } from "../ui/plainError";
import { libraryOf, type Item, type ItemDetail } from "./api";
import { feedRefs, linksOf, useFeedRefs, useFeeds } from "./feeds";
import { backToDraft, hubNamed, openApp, publishItem, removeItem, type Held } from "./store";
import { GrantAllow } from "./GrantAllow";
import { WidgetCard } from "./WidgetCard";
import { canPublish, changeAsk, deleteEffect, feedLine, NOUN, ownAsk, sourceOf, statusOf, UNLINKED_LINE, usedByText, wireRow } from "./words";

// The Library's details: the item picked, what it's wired to, where it's
// used, its look, a live preview, and what can be done with it.

/** How many of a feed's rows its preview shows. */
export const PREVIEW_ROWS = 5;

/** Item `item`'s specs on hub `hubId`, read again whenever it changes. */
function useDetail(hubId: string, item: Item): ItemDetail | null {
  const [detail, setDetail] = useState<{ key: string; detail: ItemDetail } | null>(null);
  const key = `${hubId}/${item.id}/${item.version}/${item.published ?? ""}/${item.updated_at}`;
  const hub = useChat((s) => s.hubs.find((h) => h.id === hubId));
  useEffect(() => {
    if (!hub) return;
    let live = true;
    libraryOf(hub)
      .get(item.id)
      .then((d) => live && setDetail({ key, detail: d }))
      .catch((e: unknown) => console.warn(`couldn’t read ${item.name} on ${hub.label}:`, e));
    return () => void (live = false);
  }, [hub, key, item.id, item.name]);
  return detail?.key === key ? detail.detail : null;
}

/** A feed's latest data: its columns and first rows, read where it's
 *  read (a linked feed of your own hub's, on the hub it links to). */
function FeedPreview({ hubId, item, fallback }: { hubId: string; item: Item; fallback: FeedFrame | null }) {
  const own = useChat((s) => !!s.hubs.find((h) => h.id === hubId)?.local);
  const hubs = useChat((s) => s.hubs);
  const refs = useMemo(() => feedRefs(hubId, own, [item.id], linksOf(item)), [hubId, own, item]);
  const { feeds, unreachable, unlinked } = useFeedRefs(refs);
  const feed = feeds[item.id];
  const at = refs[item.id]!.hubId;
  const frame = feed?.frame ?? (at === hubId ? fallback : null);
  const line = unlinked.length ? UNLINKED_LINE : feedLine(feed, unreachable.length ? hubNamed(hubs, at) : null);
  return (
    <div className={`lib-feed${unreachable.length || unlinked.length ? " lib-stale" : ""}`}>
      {frame && frame.columns.length ? (
        <table className="lib-feed-table">
          <thead>
            <tr>
              {frame.columns.map((c) => (
                <th key={c.key} scope="col">
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {frame.rows.slice(0, PREVIEW_ROWS).map((row, i) => (
              <tr key={i}>
                {frame.columns.map((c, j) => (
                  <td key={c.key}>{row[j] === null || row[j] === undefined ? "—" : String(row[j])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="small muted">{feed?.refreshing || !feed ? "Waiting for its data…" : "No data yet."}</p>
      )}
      {line && <p className="small muted lib-feed-line">{line}</p>}
      {feed?.grant && <GrantAllow hubId={at} feedId={refs[item.id]!.feedId} skill={feed.grant} />}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="lib-aside-part">
      <h3 className="lib-aside-label">{title}</h3>
      {children}
    </section>
  );
}

export function Details({ held }: { held: Held | null }) {
  if (!held) {
    return (
      <aside className="screen-side lib-aside" aria-label="Details">
        <p className="muted">Pick something to see what it’s wired to and how it looks.</p>
      </aside>
    );
  }
  return <Picked key={`${held.hubId}/${held.item.id}`} held={held} />;
}

function Picked({ held: { hubId, item } }: { held: Held }) {
  const detail = useDetail(hubId, item);
  const hubLabel = useChat((s) => s.hubs.find((h) => h.id === hubId)?.label ?? "");
  const unreachable = useFeeds((s) => !!s.unreachable[hubId]);
  const canAsk = useCanAskDesk();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const status = statusOf(item);
  const run = async (act: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try {
      await act();
    } catch (e) {
      setProblem(plainError(e));
    }
    setBusy(false);
  };
  const off = busy || unreachable;
  const fixed = !!item.builtin;
  const hubs = useChat((s) => s.hubs);
  const wires = item.wired.map((w) => wireRow(w, (id) => hubNamed(hubs, id)));
  const links = useMemo(() => linksOf(item), [item]);
  return (
    <aside className="screen-side lib-aside" aria-label="Details">
      <div className="lib-aside-head">
        <h2 className="lib-aside-name">{item.name}</h2>
        <span className={`status-chip tone-${status.tone}`}>{status.text}</span>
      </div>
      {item.description && <p className="lib-aside-what">{item.description}</p>}
      <Section title="Wired to">
        {wires.length ? (
          wires.map((w, i) => (
            <div key={i} className="lib-wire">
              <span className="lib-wire-name">{w.name}</span>
              {w.how && <span className="small muted">{w.how}</span>}
            </div>
          ))
        ) : (
          <p className="small muted">Nothing yet.</p>
        )}
      </Section>
      <Section title="Used by">
        <p className="small">{usedByText(item)}</p>
      </Section>
      <Section title="Look">
        <p className="small">Follows the dashboard’s theme.</p>
      </Section>
      <Section title="Preview">
        {item.kind === "feed" ? (
          <FeedPreview hubId={hubId} item={item} fallback={detail?.data?.frame ?? null} />
        ) : (
          <WidgetCard hubId={hubId} spec={detail ? (detail.draft ?? detail.spec) : item.spec} name={item.name} source={sourceOf(item.wired)} links={links} />
        )}
      </Section>
      {problem && (
        <p className="small state-blocked" role="alert">
          {problem}
        </p>
      )}
      {fixed ? (
        <p className="small muted">This workspace comes with it, so no one can change or remove it. Desk can make one of your own from it.</p>
      ) : item.mine ? (
        unreachable && <p className="small muted">Can’t reach this workspace right now, so it can’t be changed.</p>
      ) : (
        <p className="small muted">Shared with you. Only the person who made it can change it.</p>
      )}
      <div className="lib-aside-actions">
        {item.kind === "app" && (
          <button type="button" className="btn btn-signal" onClick={() => openApp({ hubId, id: item.id })}>
            Open
          </button>
        )}
        {item.mine && canPublish(item) && (
          <button type="button" className="btn btn-signal" disabled={off} onClick={() => void run(() => publishItem(hubId, item.id))}>
            Publish
          </button>
        )}
        {item.mine && item.status === "published" && (
          <button type="button" className="btn" disabled={off} onClick={() => void run(() => backToDraft(hubId, item.id))}>
            Back to draft
          </button>
        )}
        {canAsk && (item.mine || fixed) && (
          <button type="button" className="btn" onClick={() => askDeskTo((fixed ? ownAsk : changeAsk)(item, hubLabel))}>
            {fixed ? "Make my own with Desk" : "Change it with Desk"}
          </button>
        )}
        {item.mine && (
          <button type="button" className="btn btn-ghost" disabled={off} onClick={() => setDeleting(true)}>
            Delete…
          </button>
        )}
      </div>
      {deleting && (
        <Confirm title={`Delete “${item.name}”?`} action="Delete" onConfirm={() => removeItem(hubId, item.id)} onClose={() => setDeleting(false)}>
          <p>
            It leaves your Library{deleteEffect(item)}. Your agents can make the{" "}
            {NOUN[item.kind][0]} again.
          </p>
        </Confirm>
      )}
    </aside>
  );
}
