import {
  MAX_PICKED,
  RichBlock,
  RichHostProvider,
  validateApp,
  WfWidget,
  type AppAction,
  type AppSpec,
  type Cell,
  type FeedFrame,
  type Picking,
  type RichHost,
} from "@workforce/rich";
import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useChat } from "../chat/store";
import { addToDashboard, dashboardsHub } from "../dashboards/store";
import { openLink } from "../shell/links";
import { DESK_RICH_HOST } from "../shell/richHost";
import { askDeskTo, useCanAskDesk } from "../ui/askDesk";
import { plainError } from "../ui/plainError";
import { APPS_FEATURE } from "./api";
import { GrantAllow } from "./GrantAllow";
import { linksOf, useFeeds } from "./feeds";
import { actOn, openedApp, openLibrary, undoClick, useLibrary, type Held } from "./store";
import { useWidgetFeeds } from "./WidgetCard";
import { changeAsk, sourceOf, statusOf } from "./words";
import "../styles/library.css";

// An app: its widget drawn from its feeds' latest data, its table parts'
// rows to pick or act on, and its actions. A click on the published version
// is the go-ahead, so the hub runs it at once and it can be undone; a
// draft's click waits for a go-ahead in Needs you.

/** What the last click said, and the click to undo while it can be. */
interface Told {
  said: string;
  undo: string | null;
  failed: boolean;
}

/** The rows picked in a table part, by their place in the frame they were
 *  picked on: once that part's data changes they no longer stand. */
interface Picks {
  on: FeedFrame | undefined;
  rows: ReadonlySet<number>;
}

const NONE: ReadonlySet<number> = new Set();

/** A frame's row `index`, by column key. */
const rowOf = (frame: FeedFrame, index: number): Record<string, Cell> =>
  Object.fromEntries(frame.columns.map((c, i) => [c.key, frame.rows[index]?.[i] ?? null]));

const GO_AHEAD = "Your click is your go-ahead, so it’s done straight away unless someone else must approve it, and you can undo it for ten minutes.";

/** What clicking the published version means, and what can't be undone. */
export function goAheadLine(published: boolean, picked: number, lasting: readonly string[]): string {
  const how = published
    ? picked
      ? `${picked} picked. ${GO_AHEAD}`
      : GO_AHEAD
    : "This version is a draft, so each click waits for a go-ahead in Needs you.";
  return lasting.length ? `${how} ${lasting.map((l) => `“${l}”`).join(" and ")} can’t be undone.` : how;
}

export function AppView() {
  const { items, app } = useLibrary(useShallow((s) => ({ items: s.items, app: s.app })));
  const held = useMemo(() => openedApp({ items, app }), [items, app]);
  if (!held) {
    return (
      <main className="screen lib-app lib-app-gone" aria-label="Apps">
        <p className="muted">This app isn’t in your Library any more, or its workspace can’t be reached.</p>
        <button type="button" className="btn" onClick={() => openLibrary("app")}>
          Open the Library
        </button>
      </main>
    );
  }
  return <Opened key={`${held.hubId}/${held.item.id}/${held.item.published ?? held.item.version}`} held={held} />;
}

function Opened({ held }: { held: Held }) {
  const valid = useMemo(() => validateApp(held.item.spec), [held.item.spec]);
  if (!valid.ok) {
    return (
      <main className="screen lib-app" aria-label={held.item.name}>
        <AppHead held={held} />
        <p className="small state-blocked lib-app-body">This app can’t be shown: {valid.error}</p>
      </main>
    );
  }
  return <Running held={held} spec={valid.spec} />;
}

function AppHead({ held: { hubId, item } }: { held: Held }) {
  const hubLabel = useChat((s) => s.hubs.find((h) => h.id === hubId)?.label ?? "");
  const canAsk = useCanAskDesk();
  const canPlace = useChat((s) => !!dashboardsHub(s));
  const [placed, setPlaced] = useState<string | null>(null);
  const status = statusOf(item);
  const source = [sourceOf(item.wired), hubLabel].filter(Boolean).join(" · ");
  const place = () =>
    addToDashboard({ hub: hubId, item: item.id, version: item.published === null ? item.version : undefined }).then(
      () => setPlaced(`Added “${item.name}” to a dashboard.`),
      (e: unknown) => setPlaced(plainError(e)),
    );
  return (
    <header className="screen-head lib-app-head">
      <h1 className="display-lg">{item.name}</h1>
      <span className={`status-chip tone-${status.tone}`}>{status.text}</span>
      {source && <span className="small muted">{source}</span>}
      <span className="lib-gap" />
      {placed && (
        <span className="small muted" aria-live="polite">
          {placed}
        </span>
      )}
      {canPlace && (
        <button type="button" className="btn" onClick={() => void place()}>
          Add to a dashboard
        </button>
      )}
      {item.mine && canAsk && (
        <button type="button" className="btn" onClick={() => askDeskTo(changeAsk(item, hubLabel))}>
          Change it with Desk
        </button>
      )}
    </header>
  );
}

function Running({ held, spec }: { held: Held; spec: AppSpec }) {
  const { hubId, item } = held;
  const links = useMemo(() => linksOf(item), [item]);
  const { frames, lines, stale, grants, linesOnly } = useWidgetFeeds(hubId, spec, links);
  const runs = useChat((s) => !!s.hubFeatures[hubId]?.has(APPS_FEATURE));
  const unreachable = useFeeds((s) => !!s.unreachable[hubId]);
  const [picks, setPicks] = useState<Record<number, Picks>>({});
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [told, setTold] = useState<Told | null>(null);
  const version = item.published ?? item.version;
  const published = item.published !== null;
  const off = busy || unreachable || !runs;

  const frameAt = (part: number): FeedFrame | undefined => frames[spec.parts[part]?.feed ?? ""];
  const pickedAt = (part: number): ReadonlySet<number> => (picks[part] && picks[part].on === frameAt(part) ? picks[part].rows : NONE);
  const pick = (part: number, rows: ReadonlySet<number>) => setPicks((p) => ({ ...p, [part]: { on: frameAt(part), rows } }));

  const run = async (go: () => Promise<Told>) => {
    setBusy(true);
    try {
      setTold(await go());
    } catch (e) {
      setTold({ said: plainError(e), undo: null, failed: true });
    }
    setBusy(false);
  };

  const click = (action: AppAction, rows: Record<string, Cell>[], form?: Record<string, unknown>) =>
    run(async () => {
      const acted = await actOn(hubId, item.id, { version, action: action.name, rows, ...(form ? { form } : {}) });
      if (action.for === "picked" && acted.done + acted.asked > 0) pick((action.part ?? 1) - 1, NONE);
      return { said: acted.said, undo: acted.undo, failed: acted.failed.length > 0 && acted.done === 0 };
    });

  const undo = (action: string) =>
    run(async () => {
      const undone = await undoClick(hubId, action);
      return { said: undone.said, undo: undone.undo, failed: undone.failed.length > 0 };
    });

  const pickedRows = (action: AppAction): Record<string, Cell>[] => {
    const part = (action.part ?? 1) - 1;
    const frame = frameAt(part);
    return frame ? [...pickedAt(part)].sort((a, b) => a - b).map((r) => rowOf(frame, r)) : [];
  };

  const onRow = (name: string, row: number) => {
    const action = spec.actions.find((a) => a.name === name);
    const frame = action?.part === undefined ? undefined : frameAt(action.part - 1);
    if (action && frame) void click(action, [rowOf(frame, row)]);
  };
  const picking = spec.actions.reduce<Record<number, Picking>>((byPart, a) => {
    if (a.part === undefined) return byPart;
    const part = a.part - 1;
    const had: Picking = byPart[part] ?? { picked: pickedAt(part), disabled: off };
    const next: Picking =
      a.for === "picked"
        ? { ...had, onPick: (rows) => pick(part, rows) }
        : { ...had, rowActions: [...(had.rowActions ?? []), { name: a.name, label: a.label }], onRow };
    return { ...byPart, [part]: next };
  }, {});

  const bar = spec.actions.filter((a) => a.for !== "row");
  const pickedCount = spec.parts.reduce((n, _, part) => n + pickedAt(part).size, 0);
  const lasting = spec.actions.filter((a) => !a.undo).map((a) => a.label);
  const formAction = bar.find((a) => a.name === asking && a.for === "form");
  const formHost: RichHost = {
    ...DESK_RICH_HOST,
    submitForm: async (_summary, values) => {
      if (!formAction) return false;
      setAsking(null);
      await click(formAction, [], values);
      return true;
    },
  };

  return (
    <main className="screen lib-app" aria-label={item.name}>
      <AppHead held={held} />
      <div className="lib-app-body">
        <section className={`lib-app-card${stale ? " lib-stale" : ""}`} aria-label={spec.title ?? item.name}>
          {spec.title && <b className="lib-widget-title">{spec.title}</b>}
          {!linesOnly && <WfWidget spec={spec} frames={frames} picks={picking} open={openLink} />}
          {lines.map((l) => (
            <p key={l} className="small muted lib-feed-line">
              {l}
            </p>
          ))}
          {grants.map(([skill, r]) => (
            <GrantAllow key={skill} hubId={r.hubId} feedId={r.feedId} skill={skill} />
          ))}
          <div className="lib-app-bar">
            <span className="small lib-app-said">{runs ? goAheadLine(published, pickedCount, lasting) : "This workspace can’t run apps’ actions yet."}</span>
            <span className="lib-gap" />
            {bar.map((a, i) => {
              const rows = a.for === "picked" ? pickedRows(a) : [];
              const tooMany = rows.length > MAX_PICKED;
              return (
                <button
                  key={a.name}
                  type="button"
                  className={`btn${i === bar.length - 1 ? " btn-signal" : ""}`}
                  disabled={off || (a.for === "picked" && (rows.length === 0 || tooMany))}
                  title={tooMany ? `Pick at most ${MAX_PICKED} rows at a time.` : undefined}
                  onClick={() => (a.for === "form" ? setAsking(asking === a.name ? null : a.name) : void click(a, rows))}
                >
                  {a.label}
                </button>
              );
            })}
          </div>
          {formAction?.form && (
            <div className="lib-app-form">
              <RichHostProvider host={formHost}>
                <RichBlock kind="form" payload={JSON.stringify(formAction.form)} streaming={false} fallback={<p className="small state-blocked">This form can’t be shown.</p>} />
              </RichHostProvider>
            </div>
          )}
        </section>
        {told && (
          <div role="status" className={`lib-app-told${told.failed ? " lib-app-told-bad" : ""}`}>
            <span className="lib-app-told-text">{told.said}</span>
            {told.undo && (
              <button type="button" className="btn" disabled={off} onClick={() => void undo(told.undo!)}>
                Undo
              </button>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
