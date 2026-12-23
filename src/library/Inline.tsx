import type { Directive } from "@workforce/rich";
import { useMemo, useState, type ReactNode } from "react";
import { useChat } from "../chat/store";
import { addToDashboard, dashboardsHub } from "../dashboards/store";
import { askDeskTo, useCanAskDesk } from "../ui/askDesk";
import { plainError } from "../ui/plainError";
import { LIBRARY_FEATURE, type ItemDetail } from "./api";
import { linksOf, useFeeds } from "./feeds";
import { useShownItem } from "./shown";
import { copyToLibrary, openLibraryItem, ownLibraryHub, publishItem } from "./store";
import { WidgetCard } from "./WidgetCard";
import { changeAsk, sourceOf, unreachableText, UNLINKED_HUB } from "./words";
import "../styles/library.css";

// A widget or an app an agent shows in its reply (`library.show`), drawn
// live in the conversation. It's always the item of that id on the hub
// the conversation is on, read there as you: a directive never names a
// hub, and one that does is not believed, so a remote agent shows only its
// own hub's items, fed by its own hub's feeds.

/** The directives an agent shows a Library item with. */
export const LIBRARY_DIRECTIVES = ["widget", "app"] as const;

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VERSION = /^[1-9]\d{0,8}$/;

/** The item and version a directive shows, when its attributes name one;
 *  every other attribute is ignored. */
export const shownRef = (d: Pick<Directive, "attributes">): { id: string; version: number | undefined } | null => {
  const id = d.attributes.id?.trim().toLowerCase() ?? "";
  const v = d.attributes.v?.trim() ?? "";
  if (!ID.test(id) || (v && !VERSION.test(v))) return null;
  return { id, version: v ? Number(v) : undefined };
};

/** How a conversation on hub `hubId` draws a Library item's directive: a
 *  leaf naming an item is drawn live; one that doesn't is its name, as
 *  written. */
export const libraryDirective =
  (hubId: string) =>
  (d: Directive): ReactNode => {
    if (d.kind !== "leaf") return null;
    const ref = shownRef(d);
    return ref ? <InlineItem hubId={hubId} id={ref.id} version={ref.version} label={d.labelText.trim()} /> : <p className="lib-inline-note">{d.label}</p>;
  };

function Note({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="lib-widget lib-inline lib-stale" aria-label={label}>
      <header className="lib-widget-head">
        <b className="lib-widget-title">{label || "From the Library"}</b>
      </header>
      <p className="small muted lib-feed-line">{children}</p>
    </section>
  );
}

function InlineItem({ hubId, id, version, label }: { hubId: string; id: string; version: number | undefined; label: string }) {
  const hub = useChat((s) => s.hubs.find((h) => h.id === hubId));
  const shown = useShownItem(hubId, id, version);
  const unreachable = useFeeds((s) => !!s.unreachable[hubId]);
  const keepsNone = useChat((s) => !!s.hubFeatures[hubId] && !s.hubFeatures[hubId].has(LIBRARY_FEATURE));
  if (!hub) return <Note label={label}>This is on {UNLINKED_HUB}.</Note>;
  if (keepsNone) return <Note label={label}>{hub.label} doesn’t keep a Library yet.</Note>;
  const detail = shown?.detail;
  if (detail?.entry.kind === "feed") return <Note label={label}>“{detail.entry.name}” is a feed, which a widget shows: it’s in the Library on {hub.label}.</Note>;
  if (detail) return <Shown hubId={hubId} hubLabel={hub.label} remote={!hub.local} copyable={!hub.local && !hub.machine} detail={detail} unreachable={unreachable} />;
  if (shown?.gone) return <Note label={label}>This isn’t in the Library on {hub.label} any more, or isn’t yours to see.</Note>;
  if (unreachable || shown?.unreached) return <Note label={label}>{unreachableText(hub.label)} It shows here once it’s back.</Note>;
  if (shown?.refused) return <Note label={label}>{shown.refused}</Note>;
  return <Note label={label}>Fetching…</Note>;
}

function Shown({
  hubId,
  hubLabel,
  remote,
  copyable,
  detail,
  unreachable,
}: {
  hubId: string;
  hubLabel: string;
  remote: boolean;
  copyable: boolean;
  detail: ItemDetail;
  unreachable: boolean;
}) {
  const { entry } = detail;
  const at = detail.shown?.version ?? entry.published ?? entry.version;
  const spec = detail.shown?.spec ?? detail.spec;
  const draft = at !== entry.published;
  const canCopy = useChat((s) => copyable && !!ownLibraryHub(s));
  const canPlace = useChat((s) => !!dashboardsHub(s));
  const canAsk = useCanAskDesk();
  const links = useMemo(() => linksOf(entry), [entry]);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (act: () => Promise<string>) => {
    setBusy(true);
    setProblem(null);
    try {
      setSaid(await act());
    } catch (e) {
      setProblem(plainError(e));
    }
    setBusy(false);
  };
  const off = busy || unreachable;
  const badge = (
    <>
      <span className="small faint">
        {entry.kind === "app" ? "app" : "widget"} from the Library{remote ? ` · ${hubLabel}` : ""}
      </span>
      {draft && <span className="status-chip status-chip-sm tone-working">Draft</span>}
    </>
  );
  return (
    <WidgetCard hubId={hubId} spec={spec} name={entry.name} source={sourceOf(entry.wired)} links={links} badge={badge} className={`lib-inline${draft ? " lib-inline-draft" : ""}`}>
      {problem && (
        <p className="small state-blocked" role="alert">
          {problem}
        </p>
      )}
      {said && (
        <p className="small muted" role="status">
          {said}
        </p>
      )}
      <div className="lib-inline-actions">
        {entry.mine && draft && at === entry.version && (
          <button
            type="button"
            className="btn btn-sm btn-signal"
            disabled={off}
            onClick={() =>
              void run(async () => {
                await publishItem(hubId, entry.id);
                return `Published “${entry.name}”.`;
              })
            }
          >
            Publish
          </button>
        )}
        <button type="button" className="btn btn-sm" onClick={() => void openLibraryItem(entry.id, hubId)}>
          Open in the Library
        </button>
        {entry.mine && canAsk && (
          <button type="button" className="btn btn-sm" onClick={() => askDeskTo(changeAsk(entry, hubLabel))}>
            Change it
          </button>
        )}
        {canPlace && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={off}
            onClick={() =>
              void run(async () => {
                await addToDashboard({ hub: hubId, item: entry.id, version: detail.shown?.version });
                return `Added “${entry.name}” to a dashboard.`;
              })
            }
          >
            Add to a dashboard
          </button>
        )}
        {canCopy && (
          <button type="button" className="btn btn-sm" disabled={off} onClick={() => void run(() => copyToLibrary(hubId, detail, spec))}>
            Copy to my Library
          </button>
        )}
      </div>
    </WidgetCard>
  );
}
