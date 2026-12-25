import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Popover } from "../ui/Popover";
import { capitalised, NAME, useNow, useTitle, windowLabel } from "./PlanCards";
import { useBoard, useFloorTick } from "./store";
import { dayClock } from "./time";
import { shortLabel, useTopBarUi, widgets, type Account, type Bar, type Side, type TopBarUi, type Widget } from "./topBar";

/** Every account on the Plans board, named as the board names it. */
export const useTopBarAccounts = (): { accounts: Account[]; now: number } => {
  const { cards } = useBoard();
  const title = useTitle();
  const now = useNow(cards);
  const accounts = useMemo(
    () =>
      cards.map((c) => ({
        key: c.key,
        name: title(c),
        sub: [NAME[c.kind], c.plan && capitalised(c.plan)].filter(Boolean).join(" · "),
        reading: c.state === "reading" ? c.reading : null,
      })),
    [cards, title],
  );
  return { accounts, now };
};

const limitName = (minutes: number): string => {
  const l = windowLabel(minutes);
  return l === "Weekly" ? "weekly limit" : l === "5-hour window" ? "5-hour limit" : `${l} limit`;
};

/** "71% of the weekly limit used, resets Fri 09:00". */
const barLine = (b: Bar, now: number): string => {
  const when = b.resetAt === null ? null : dayClock(b.resetAt, now);
  return b.reset
    ? `${limitName(b.minutes)}: reset${when ? ` at ${when}` : ""}, no use since`
    : `${b.used}% of the ${limitName(b.minutes)} used${when ? `, resets ${when}` : ""}`;
};

/** The window's top strip: the plans' usage the person put there on each
 *  side, and what sits in the centre (the spoken conversation). The centre
 *  stays in the middle of the window; each side keeps to its half, and the
 *  widgets that don't fit fold into a "+N". */
export function TitleRow({ left, children }: { left: number; children: ReactNode }) {
  const ui = useTopBarUi();
  const on = ui.items.length > 0;
  return (
    <div className="title-row" style={{ "--title-left": `${left}px` } as CSSProperties}>
      <div className="title-slot">{children}</div>
      {on && <Sides ui={ui} />}
    </div>
  );
}

/** Both sides, from one reading of the board. The row's grid places each
 *  side by its class, either side of the centre. */
function Sides({ ui }: { ui: TopBarUi }) {
  const { percent } = ui;
  const { accounts, now } = useTopBarAccounts();
  // The board is read every minute while something shows here, as the
  // Unread page does while it's open.
  useFloorTick(true);
  const sides = useMemo(() => widgets(ui, accounts, now), [ui, accounts, now]);
  return (
    <>
      <Group side="left" items={sides.left} percent={percent} now={now} />
      <Group side="right" items={sides.right} percent={percent} now={now} />
    </>
  );
}

function Group({ side, items, percent, now }: { side: Side; items: Widget[]; percent: boolean; now: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(items.length);
  const sig = items.map((w) => `${w.key}:${w.bars.length}`).join(",");
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // Widgets that don't fit wrap onto a line the strip hides: count those
    // still on the first.
    const measure = () => {
      const kids = [...el.children] as HTMLElement[];
      const top = kids[0]?.offsetTop ?? 0;
      setFit(kids.filter((k) => k.offsetTop <= top).length);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [sig, percent]);
  const rest = items.slice(fit);
  const more = rest.length > 0 && <More items={rest} percent={percent} now={now} side={side} />;
  return (
    <div className={`title-side title-side-${side}`}>
      {side === "right" && more}
      <div ref={box} className="title-usage" role="group" aria-label={`Plan usage, ${side}`}>
        {items.map((w, i) => (
          <UsageWidget key={w.key} w={w} percent={percent} now={now} hidden={i >= fit} />
        ))}
      </div>
      {side === "left" && more}
    </div>
  );
}

const NO_READING = "no reading yet";

function Bars({ w, percent }: { w: Widget; percent: boolean }) {
  if (w.bars.length === 0) return <span className="tb-usage-none">{NO_READING}</span>;
  return (
    <span className="tb-usage-bars">
      {w.bars.map((b) => (
        <span key={b.minutes} className="tb-usage-bar">
          {w.bars.length > 1 && <span className="tb-usage-tag">{shortLabel(b.minutes)}</span>}
          <span className="tb-usage-track">
            <span className={`plan-fill plan-fill-${b.level}`} style={{ width: `${b.used}%` }} />
          </span>
          {percent && <span className={`tb-usage-pct${b.level === "ok" ? "" : ` plan-${b.level}`}`}>{b.used}%</span>}
        </span>
      ))}
    </span>
  );
}

function Details({ w, now }: { w: Widget; now: number }) {
  return (
    <div className="tb-usage-details">
      <div>
        <b>{w.name}</b>
        {w.sub && <span className="muted small"> · {w.sub}</span>}
      </div>
      {w.bars.map((b) => (
        <span key={b.minutes} className="small">
          {capitalised(barLine(b, now))}
        </span>
      ))}
      {w.bars.length === 0 && <span className="small">{capitalised(NO_READING)}: it shows after this plan next answers, for a session or an agent.</span>}
    </div>
  );
}

function UsageWidget({ w, percent, now, hidden }: { w: Widget; percent: boolean; now: number; hidden: boolean }) {
  const [from, setFrom] = useState<HTMLElement | null>(null);
  const spoken = `${w.name}: ${w.bars.length === 0 ? NO_READING : w.bars.map((b) => barLine(b, now)).join("; ")}`;
  return (
    <>
      <button
        type="button"
        className="tb-usage"
        aria-label={spoken}
        aria-haspopup="dialog"
        aria-expanded={!!from}
        aria-hidden={hidden || undefined}
        tabIndex={hidden ? -1 : undefined}
        onClick={(e) => {
          const el = e.currentTarget;
          setFrom((open) => (open ? null : el));
        }}
      >
        <span className="tb-usage-name">{w.name}</span>
        <Bars w={w} percent={percent} />
      </button>
      {from && (
        <Popover label={`${w.name} usage`} from={from} onClose={() => setFrom(null)} className="tb-usage-pop">
          <Details w={w} now={now} />
        </Popover>
      )}
    </>
  );
}

/** The widgets that don't fit, behind "+N". */
function More({ items, percent, now, side }: { items: Widget[]; percent: boolean; now: number; side: Side }) {
  const [from, setFrom] = useState<HTMLElement | null>(null);
  const names = items.map((w) => w.name).join(", ");
  return (
    <>
      <button
        type="button"
        className="tb-usage-more"
        aria-label={`${items.length} more: ${names}`}
        aria-haspopup="dialog"
        aria-expanded={!!from}
        onClick={(e) => {
          const el = e.currentTarget;
          setFrom((open) => (open ? null : el));
        }}
      >
        +{items.length}
      </button>
      {from && (
        <Popover label="More plan usage" from={from} onClose={() => setFrom(null)} align={side === "left" ? "center" : "end"} className="tb-usage-pop">
          <div className="tb-usage-more-list">
            {items.map((w) => (
              <div key={w.key} className="tb-usage-more-row">
                <Details w={w} now={now} />
                <Bars w={w} percent={percent} />
              </div>
            ))}
          </div>
        </Popover>
      )}
    </>
  );
}
