// The plans' usage in the window's top strip: which accounts show there, on
// which side of the centre (where the spoken conversation sits), in what
// order, which of their limits, and whether each bar says its percentage.
// Kept in Desk's own store (`ui.topbar`), so every window has it. An
// account the person hasn't put there doesn't show.

import { useSyncExternalStore } from "react";
import { deskState } from "../restore/boot";
import type { DeskStateStore } from "../restore/store";
import type { PlanReading } from "../hub/types";
import { fullness, windowNow, type Fullness } from "./usage";

export const TOP_BAR_KEY = "ui.topbar";

export type Side = "left" | "right";

/** One account in the strip, by its Plans card's key. */
export interface TopBarItem {
  key: string;
  side: Side;
  /** Its limits (by their length in minutes) left out of the strip. */
  hidden: number[];
}

export interface TopBarUi {
  /** In order: left to right on each side. */
  items: TopBarItem[];
  percent: boolean;
}

const EMPTY: TopBarUi = { items: [], percent: true };

/** This computer's card of a kind, under each key it has: read, waiting
 *  for a reading, or signed out. */
const HERE = /^(claude|chatgpt)@(?:computer|none|out)$/;

/** The card a key holds a place for: this computer's of its kind is one,
 *  whichever key it has now. */
const slotOf = (key: string): string => {
  const kind = HERE.exec(key)?.[1];
  return kind ? `${kind}@computer` : key;
};

/** What was kept, as far as it can be read: anything else is dropped, and
 *  of two for one card, the second. */
export const sanitize = (raw: unknown): TopBarUi => {
  if (!raw || typeof raw !== "object") return EMPTY;
  const r = raw as Record<string, unknown>;
  const seen = new Set<string>();
  const items: TopBarItem[] = Array.isArray(r.items)
    ? r.items.flatMap((i: unknown) => {
        const x = i as Record<string, unknown> | null;
        if (!x || typeof x.key !== "string") return [];
        const slot = slotOf(x.key);
        if (seen.has(slot)) return [];
        seen.add(slot);
        const hidden = Array.isArray(x.hidden) ? x.hidden.filter((m): m is number => typeof m === "number" && Number.isFinite(m)) : [];
        return [{ key: x.key, side: x.side === "right" ? "right" : "left", hidden }];
      })
    : [];
  return { items, percent: r.percent !== false };
};

let cached: { raw: unknown; value: TopBarUi } = { raw: undefined, value: EMPTY };

const read = (store: DeskStateStore): TopBarUi => {
  const raw = store.get(TOP_BAR_KEY);
  if (raw !== cached.raw) cached = { raw, value: sanitize(raw) };
  return cached.value;
};

const write = (f: (t: TopBarUi) => TopBarUi, store: DeskStateStore = deskState) => store.set(TOP_BAR_KEY, f(read(store)));

export const useTopBarUi = (store: DeskStateStore = deskState): TopBarUi =>
  useSyncExternalStore(
    (on) => store.subscribe(TOP_BAR_KEY, on),
    () => read(store),
  );

const each = (t: TopBarUi, key: string, f: (i: TopBarItem) => TopBarItem): TopBarUi => ({ ...t, items: t.items.map((i) => (i.key === key ? f(i) : i)) });

/** Whether `item` puts the card `key` in the strip: it holds that card's
 *  place, or stands for it now. */
const holds = (item: TopBarItem, key: string, accounts: readonly Account[]): boolean =>
  slotOf(item.key) === slotOf(key) || accountOf(item.key, accounts)?.key === key;

/** The card shows in the strip (last, on the left), or no longer does,
 *  whichever of its keys put it there. */
export const showInTopBar = (key: string, on: boolean, accounts: readonly Account[], store?: DeskStateStore) =>
  write(
    (t) => ({
      ...t,
      items: on
        ? t.items.some((i) => holds(i, key, accounts))
          ? t.items
          : [...t.items, { key, side: "left", hidden: [] }]
        : t.items.filter((i) => !holds(i, key, accounts)),
    }),
    store,
  );

export const setTopBarSide = (key: string, side: Side, store?: DeskStateStore) => write((t) => each(t, key, (i) => ({ ...i, side })), store);

/** One place earlier (-1) or later (1) among the cards shown: it swaps
 *  with its neighbour there, past any item whose card isn't. */
export const moveInTopBar = (key: string, by: -1 | 1, accounts: readonly Account[], store?: DeskStateStore) =>
  write((t) => {
    const order = placed(t, accounts).map((p) => p.item.key);
    const other = order[order.indexOf(key) + by];
    if (!order.includes(key) || other === undefined) return t;
    const of = (k: string) => t.items.find((x) => x.key === k) as TopBarItem;
    return { ...t, items: t.items.map((i) => (i.key === key ? of(other) : i.key === other ? of(key) : i)) };
  }, store);

/** The limit `minutes` long shows on the account's widget, or doesn't. */
export const showLimit = (key: string, minutes: number, on: boolean, store?: DeskStateStore) =>
  write((t) => each(t, key, (i) => ({ ...i, hidden: on ? i.hidden.filter((m) => m !== minutes) : [...new Set([...i.hidden, minutes])] })), store);

export const setTopBarPercent = (percent: boolean, store?: DeskStateStore) => write((t) => ({ ...t, percent }), store);

/** "5h", "wk", else "3h" or "2d". */
export const shortLabel = (minutes: number): string =>
  minutes === 10_080 ? "wk" : minutes % 1440 === 0 ? `${minutes / 1440}d` : minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;

/** One limit's bar. */
export interface Bar {
  minutes: number;
  used: number;
  level: Fullness;
  /** When it resets, or, once it has, when it did. */
  resetAt: number | null;
  reset: boolean;
}

/** One account's widget. */
export interface Widget {
  key: string;
  name: string;
  /** "Claude · Max". */
  sub: string;
  bars: Bar[];
}

/** An account as the strip needs it: its Plans card, named. */
export interface Account {
  key: string;
  name: string;
  sub: string;
  reading: PlanReading | null;
}

/** The limits an account reports, shortest first, as they stand now. */
export const barsOf = (reading: PlanReading | null, now: number): Bar[] =>
  reading
    ? [...reading.windows]
        .sort((a, b) => a.minutes - b.minutes)
        .map((w) => {
          const { used, resetAt, reset } = windowNow(w, reading.observedAt, now);
          const percent = Math.round(Math.min(100, Math.max(0, used)));
          return { minutes: w.minutes, used: percent, level: fullness(percent), resetAt, reset };
        })
    : [];

/** The card an item stands for: its own; for this computer's card of a
 *  kind, that card under whichever key it has now, else the kind's agents'
 *  plan's. */
export const accountOf = (key: string, accounts: readonly Account[]): Account | undefined => {
  const kind = HERE.exec(key)?.[1];
  return accounts.find((x) => slotOf(x.key) === slotOf(key)) ?? (kind ? accounts.find((x) => x.key === `${kind}@agents`) : undefined);
};

/** One item in the strip, on the card it stands for. */
export interface Placed {
  item: TopBarItem;
  account: Account;
}

/** The items whose cards are on the board, in order: of two standing for
 *  one card, the first. */
export const placed = (ui: TopBarUi, accounts: readonly Account[]): Placed[] =>
  ui.items.reduce<Placed[]>((out, item) => {
    const account = accountOf(item.key, accounts);
    return account && !out.some((p) => p.account.key === account.key) ? [...out, { item, account }] : out;
  }, []);

/** Each side's widgets, in order: an account with no reading yet shows as
 *  waiting for one (no bars); one with every limit it reports left out
 *  isn't shown. */
export const widgets = (ui: TopBarUi, accounts: readonly Account[], now: number): Record<Side, Widget[]> => {
  const out: Record<Side, Widget[]> = { left: [], right: [] };
  for (const { item, account: a } of placed(ui, accounts)) {
    const all = barsOf(a.reading, now);
    const bars = all.filter((b) => !item.hidden.includes(b.minutes));
    if (bars.length > 0 || all.length === 0) out[item.side].push({ key: a.key, name: a.name, sub: a.sub, bars });
  }
  return out;
};
