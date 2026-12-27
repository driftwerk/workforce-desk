import { vi } from "vitest";
import { HubError } from "../hub/client";
import { stable, type HubState, type LocalState, type StateEntry } from "./store";

/** Desk's file, as the native side keeps it (adopt refuses
 *  a dirty key the hub has another value for). */
export const fakeFile = (initial: Record<string, StateEntry> = {}) => {
  const entries: Record<string, StateEntry> = structuredClone(initial);
  const local: LocalState & { entries: typeof entries; flushes: number } = {
    entries,
    flushes: 0,
    load: vi.fn(async () => structuredClone(entries)),
    put: vi.fn(async (key, value) => {
      entries[key] = { value, updatedAt: entries[key]?.updatedAt ?? null, dirty: true };
    }),
    remove: vi.fn(async (key) => {
      delete entries[key];
    }),
    synced: vi.fn(async (key, value, updatedAt) => {
      if (entries[key] && stable(entries[key].value) === stable(value)) entries[key] = { value, updatedAt, dirty: false };
    }),
    adopt: vi.fn(async (key, value, updatedAt) => {
      if (entries[key]?.dirty && stable(entries[key].value) !== stable(value)) return false;
      if (value === null) delete entries[key];
      else entries[key] = { value, updatedAt, dirty: false };
      return true;
    }),
    flush: vi.fn(async () => {
      local.flushes += 1;
    }),
  };
  return local;
};

/** A hub with a state store (or, with `missing`, one without the route). */
export const fakeHub = (rows: Record<string, unknown> = {}, missing = false) => {
  const kept = new Map(Object.entries(rows).map(([k, v]) => [k, { value: v, updatedAt: "t0" }]));
  let n = 0;
  let down = false;
  const no = () => new HubError(404, "This version of Desk can’t do that yet. Update Desk to use it.");
  const hub: HubState & { kept: typeof kept; setDown: (d: boolean) => void } = {
    kept,
    setDown: (d) => (down = d),
    list: vi.fn(async (prefix: string) => {
      if (missing) throw no();
      if (down) throw new TypeError("Load failed");
      return [...kept].filter(([k]) => k.startsWith(prefix)).map(([key, e]) => ({ key, ...e }));
    }),
    put: vi.fn(async (key: string, value: unknown) => {
      if (missing) throw no();
      if (down) throw new TypeError("Load failed");
      const updatedAt = `t${String(++n).padStart(2, "0")}`;
      kept.set(key, { value, updatedAt });
      return { updatedAt };
    }),
    remove: vi.fn(async (key: string) => {
      if (down) throw new TypeError("Load failed");
      kept.delete(key);
    }),
  };
  return hub;
};
