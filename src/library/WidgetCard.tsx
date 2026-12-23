import { validateWidget, WfWidget, widgetFeeds, type FeedFrame } from "@workforce/rich";
import { useMemo, type ReactNode } from "react";
import { useWatchedFeeds } from "./feeds";
import { feedLine } from "./words";

/** A widget as a card: its title and the tools its data comes from, then
 *  its parts drawn from its feeds' latest data, watched while it's on
 *  screen, and a line on how that data stands. One that can't be shown
 *  says why. `badge` goes beside its title. */
export function WidgetCard({ hubId, spec, name, source, badge }: { hubId: string; spec: unknown; name: string; source: string; badge?: ReactNode }) {
  const valid = useMemo(() => validateWidget(spec), [spec]);
  const ids = useMemo(() => (valid.ok ? widgetFeeds(valid.spec) : []), [valid]);
  const { feeds, unreachable } = useWatchedFeeds(hubId, ids);
  const frames = useMemo(
    () => Object.fromEntries(ids.map((id) => [id, feeds[id]?.frame ?? undefined])) as Record<string, FeedFrame | undefined>,
    [ids, feeds],
  );
  const lines = [...new Set(ids.map((id) => feedLine(feeds[id], unreachable)).filter((l): l is string => !!l))];
  const title = (valid.ok && valid.spec.title) || name;
  return (
    <section className={`lib-widget${unreachable ? " lib-stale" : ""}`} aria-label={title}>
      <header className="lib-widget-head">
        <b className="lib-widget-title">{title}</b>
        {badge}
        {source && <span className="lib-source">{source}</span>}
      </header>
      {valid.ok ? <WfWidget spec={valid.spec} frames={frames} /> : <p className="small state-blocked">This widget can’t be shown: {valid.error}</p>}
      {lines.map((l) => (
        <p key={l} className="small muted lib-feed-line">
          {l}
        </p>
      ))}
    </section>
  );
}
