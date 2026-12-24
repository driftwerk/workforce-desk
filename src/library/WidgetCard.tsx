import { validateWidget, WfWidget, widgetFeeds, type FeedFrame, type WidgetSpec } from "@workforce/rich";
import { useMemo, type ReactNode } from "react";
import { useChat } from "../chat/store";
import { linkFrom } from "../shell/hubLinks";
import { openLink } from "../shell/links";
import type { Link } from "./api";
import { feedRefs, useFeedRefs, type FeedRef } from "./feeds";
import { GrantAllow } from "./GrantAllow";
import { hubNamed } from "./store";
import { feedLine, UNLINKED_LINE } from "./words";

const NO_LINKS: Readonly<Record<string, Link>> = {};

/** The columns of links each feed of `spec` gives, by feed. */
const linkColumns = (spec: WidgetSpec | null): Map<string, string[]> =>
  (spec?.parts ?? []).reduce((found, { feed, view }) => {
    const link = "link" in view ? view.link : undefined;
    return link ? found.set(feed, [...(found.get(feed) ?? []), link]) : found;
  }, new Map<string, string[]>());

/** `frame`, read on hub `hubId`, with its links in `columns` as this
 *  computer opens them. */
const linkedFrom = (hubId: string, frame: FeedFrame, columns: readonly string[]): FeedFrame => {
  const at = new Set(columns.map((key) => frame.columns.findIndex((c) => c.key === key)));
  return { ...frame, rows: frame.rows.map((row) => row.map((cell, i) => (at.has(i) && typeof cell === "string" ? linkFrom(hubId, cell) : cell))) };
};

/** The latest data of widget `spec`'s feeds on hub `hubId`, watched while
 *  the caller is on screen, a linked feed of your own hub's (one of
 *  `links`) read on the hub it links to, and the links another hub's data
 *  gives made ones this computer opens; the lines on how that data stands,
 *  whether a hub it's read on is down or gone, and each helper its feeds
 *  wait for, with a feed that waits for it; and whether those lines are
 *  all there is to show, no feed having data and each saying why. */
export function useWidgetFeeds(
  hubId: string,
  spec: WidgetSpec | null,
  links: Readonly<Record<string, Link>>,
): { frames: Record<string, FeedFrame | undefined>; lines: string[]; stale: boolean; grants: [string, FeedRef][]; linesOnly: boolean } {
  const localId = useChat((s) => s.hubs.find((h) => h.local)?.id);
  const own = hubId === localId;
  const hubs = useChat((s) => s.hubs);
  const refs = useMemo(() => feedRefs(hubId, own, spec ? widgetFeeds(spec) : [], links), [hubId, own, spec, links]);
  const { feeds, unreachable, unlinked } = useFeedRefs(refs);
  const frames = useMemo(() => {
    const linked = linkColumns(spec);
    return Object.fromEntries(
      Object.entries(refs).map(([id, r]) => {
        const frame = feeds[id]?.frame ?? undefined;
        const columns = linked.get(id);
        return [id, frame && columns && r.hubId !== localId ? linkedFrom(r.hubId, frame, columns) : frame];
      }),
    ) as Record<string, FeedFrame | undefined>;
  }, [refs, feeds, spec, localId]);
  const lines = [
    ...new Set(
      Object.entries(refs)
        .map(([id, r]) => (unlinked.includes(r.hubId) ? UNLINKED_LINE : feedLine(feeds[id], unreachable.includes(r.hubId) ? hubNamed(hubs, r.hubId) : null)))
        .filter((l): l is string => !!l),
    ),
  ];
  const grants = [
    ...new Map(
      Object.entries(refs).flatMap(([id, r]): [string, FeedRef][] => {
        const skill = feeds[id]?.grant;
        return skill ? [[skill, r]] : [];
      }),
    ),
  ];
  const refused = ([id, r]: [string, FeedRef]): boolean =>
    !frames[id] && (unlinked.includes(r.hubId) || unreachable.includes(r.hubId) || !!feeds[id]?.missing || !!feeds[id]?.error);
  const linesOnly = Object.keys(refs).length > 0 && Object.entries(refs).every(refused);
  return { frames, lines, stale: unreachable.length > 0 || unlinked.length > 0, grants, linesOnly };
}

/** A widget as a card: its title, the tools its data comes from and any
 *  `badge`, then its parts drawn from its feeds' latest data, watched while
 *  it's on screen, and a line on how that data stands, with the Allow of
 *  each helper its feeds wait for, then `children`. A linked feed of your
 *  own hub's (one of `links`) is read on the hub it links to. One that
 *  can't be shown says why. */
export function WidgetCard({
  hubId,
  spec,
  name,
  source,
  links = NO_LINKS,
  badge,
  className = "",
  children,
}: {
  hubId: string;
  spec: unknown;
  name: string;
  source: string;
  links?: Readonly<Record<string, Link>>;
  badge?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  const valid = useMemo(() => validateWidget(spec), [spec]);
  const { frames, lines, stale, grants, linesOnly } = useWidgetFeeds(hubId, valid.ok ? valid.spec : null, links);
  const title = (valid.ok && valid.spec.title) || name;
  return (
    <section className={`lib-widget${stale ? " lib-stale" : ""}${className ? ` ${className}` : ""}`} aria-label={title}>
      <header className="lib-widget-head">
        <b className="lib-widget-title">{title}</b>
        {source && <span className="lib-source">{source}</span>}
        {badge}
      </header>
      {!valid.ok ? <p className="small state-blocked">This widget can’t be shown: {valid.error}</p> : !linesOnly && <WfWidget spec={valid.spec} frames={frames} open={openLink} />}
      {lines.map((l) => (
        <p key={l} className="small muted lib-feed-line">
          {l}
        </p>
      ))}
      {grants.map(([skill, r]) => (
        <GrantAllow key={skill} hubId={r.hubId} feedId={r.feedId} skill={skill} />
      ))}
      {children}
    </section>
  );
}
