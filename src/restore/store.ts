// What Desk restores, by key (`ui.main`, `window.main.<arrangement>`, and
// later grids and terminals): kept in Desk's own file at once and on the
// hub's Desk state store shortly after, so it comes back after a hub
// restart, a quit, a crash or a restart of the computer.
//
// The file (written by the native side, atomically) is what Desk reads
// before it has a hub, and all it has while the hub has no state store; once
// the hub has one, whatever the hub hasn't been told is sent to it.

import { HubError } from "../hub/client";
import { backoff } from "../hub/socket";

export interface StateEntry {
  value: unknown;
  /** When the hub stored it, as it says; none until it has. */
  updatedAt?: string | null;
  /** Changed here and not yet stored by the hub. */
  dirty?: boolean;
}

/** Desk's own file, through its native side. */
export interface LocalState {
  load(): Promise<Record<string, StateEntry>>;
  put(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
  synced(key: string, value: unknown, updatedAt: string | null): Promise<void>;
  /** The hub's value (null: it has none), unless this one is dirty; true when taken. */
  adopt(key: string, value: unknown, updatedAt: string | null): Promise<boolean>;
  flush(): Promise<void>;
}

/** The hub's Desk state store. A missing route throws a 404 `HubError`. */
export interface HubState {
  list(prefix: string): Promise<{ key: string; value: unknown; updatedAt: string | null }[]>;
  put(key: string, value: unknown): Promise<{ updatedAt: string | null }>;
  remove(key: string): Promise<void>;
}

/** The key families Desk keeps; another kind of state registers its own. */
export const STATE_PREFIXES = new Set(["ui.", "window.", "draft."]);

/** Keys kept in Desk's file alone, never sent to a hub nor taken from one:
 *  what Desk remembers of the workspaces' keys (`talks/keyRecord.ts`) is this
 *  computer's, and each window's copy but the main one's may be old. */
const FILE_ONLY = "hub.key.";
const fileOnly = (key: string): boolean => key.startsWith(FILE_ONLY);

/** JSON with keys sorted, so equal values compare equal. */
export const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : x,
  );

const same = (a: unknown, b: unknown) => stable(a) === stable(b);

const routeMissing = (e: unknown) => e instanceof HubError && e.status === 404;

/** The hub is there and won't take this value, however often it is sent. */
const refused = (e: unknown) => e instanceof HubError && (e.status === 400 || e.status === 413);

/** How long changes wait before going to the hub together. */
export const HUB_DEBOUNCE_MS = 300;

/** How often one connection's hub is read again after a listing that failed. */
const REREADS = 6;

/** Where a change came from: made here (this page, or Desk's native side
 *  for window frames), or taken from the hub. */
export type ChangeOrigin = "local" | "native" | "hub";

/** Is notified of every change to keys under `prefix` (value null: removed). */
type Subscriber = { prefix: string; f: (key: string, value: unknown, origin: ChangeOrigin) => void };

/**
 * The keyed store everything restorable goes through:
 * `get` / `set` / `remove` / `list(prefix)`, `subscribe(prefix, …)` for every
 * change and `watch(key, …)` for the hub replacing a value. A new key family
 * is registered with `register("grid.")` (at any time): it is listed from,
 * and sent to, the hub with the rest.
 */
export class DeskStateStore {
  private entries = new Map<string, StateEntry>();
  private watchers = new Map<string, Set<(value: unknown) => void>>();
  private subscribers = new Set<Subscriber>();
  private readers = new Set<() => void>();
  private hub: HubState | null = null;
  /** Whether the hub has a state store: unknown until it's asked. */
  hubHas: "unknown" | "no" | "yes" = "unknown";
  /** Keys whose value the hub hasn't been sent. */
  private pending = new Set<string>();
  /** Keys removed here that the hub still has. */
  private removed = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The wait to read the hub again, after a listing that failed. */
  private rereading: ReturnType<typeof setTimeout> | undefined;
  /** Counts connections, so that one replaced is not read again. */
  private connection = 0;
  /** Reads of the hub, one at a time: two would send and take over each
   *  other. */
  private reads: Promise<void> = Promise.resolve();
  /** Stops waiting for a listing in flight, its connection replaced. */
  private abandon: () => void = () => {};
  private sending: Promise<void> = Promise.resolve();
  /** Values `setSoon` is holding back, by key. */
  private soon = new Map<string, { value: unknown; timer: ReturnType<typeof setTimeout> }>();

  constructor(
    private readonly local: LocalState,
    private readonly delay = HUB_DEBOUNCE_MS,
  ) {}

  private markLoaded: (held: Readonly<Record<string, StateEntry>>) => void = () => {};
  /** Whether Desk's file has been read (or couldn't be). */
  fileRead = false;
  /** Settles once Desk's file has been read (or couldn't be): what opened
   *  before then, waiting longer than the shell did, can look again. Hands
   *  over what the file held, for what is joined with what was changed
   *  meanwhile, not replaced by it. */
  readonly loaded = new Promise<Readonly<Record<string, StateEntry>>>((done) => (this.markLoaded = done));

  /** Reads Desk's file. */
  async load(): Promise<void> {
    let held: Record<string, StateEntry> = {};
    try {
      held = await this.local.load();
      for (const [key, e] of Object.entries(held)) {
        // Changed or heard of while the file was read: that's newer.
        if (this.entries.has(key) || this.removed.has(key)) continue;
        this.entries.set(key, e);
        if (e.dirty) this.owe(key);
      }
      if (this.pending.size) this.schedule();
    } finally {
      this.fileRead = true;
      this.markLoaded(held);
    }
  }

  get(key: string): unknown {
    if (this.soon.has(key)) return this.soon.get(key)!.value;
    return this.entries.get(key)?.value;
  }

  entry(key: string): StateEntry | undefined {
    return this.entries.get(key);
  }

  /** Every key under `prefix`, with its value, sorted by key. */
  list(prefix: string): { key: string; value: unknown }[] {
    return [...this.entries]
      .filter(([k]) => k.startsWith(prefix))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, e]) => ({ key, value: e.value }));
  }

  /** Every change under `prefix`, wherever it came from. */
  subscribe(prefix: string, f: Subscriber["f"]): () => void {
    const s = { prefix, f };
    this.subscribers.add(s);
    return () => this.subscribers.delete(s);
  }

  /** Called each time the hub's values have been read and taken. */
  onRead(f: () => void): () => void {
    this.readers.add(f);
    return () => this.readers.delete(f);
  }

  /** `key` is to be sent to the hub, unless it is the file's alone. */
  private owe(key: string): void {
    if (!fileOnly(key)) this.pending.add(key);
  }

  private changed(key: string, value: unknown, origin: ChangeOrigin) {
    for (const s of this.subscribers) if (key.startsWith(s.prefix)) s.f(key, value, origin);
  }

  /** A change made here: in the file at once, on the hub shortly. */
  set(key: string, value: unknown): void {
    this.cancelSoon(key);
    const was = this.entries.get(key);
    if (was && same(was.value, value)) return;
    this.entries.set(key, { value, updatedAt: was?.updatedAt ?? null, dirty: true });
    this.removed.delete(key);
    this.local.put(key, value).catch((e: unknown) => console.warn(`couldn't keep ${key}:`, e));
    this.owe(key);
    this.schedule();
    this.changed(key, value, "local");
  }

  /** `set`, done once the file on disk has it: throws when it couldn't be
   *  written, for what mustn't go on unless it outlives Desk. */
  async setWritten(key: string, value: unknown): Promise<void> {
    this.set(key, value);
    await this.local.put(key, value);
    await this.local.flush();
  }

  /** `set`, for values that change with every keystroke (drafts): held
   *  back until they've been still for the debounce, or the next flush. */
  setSoon(key: string, value: unknown): void {
    this.cancelSoon(key);
    const timer = setTimeout(() => this.set(key, value), this.delay);
    this.soon.set(key, { value, timer });
  }

  private cancelSoon(key: string) {
    clearTimeout(this.soon.get(key)?.timer);
    this.soon.delete(key);
  }

  remove(key: string): void {
    this.cancelSoon(key);
    if (!this.entries.delete(key)) return;
    this.pending.delete(key);
    this.removed.add(key);
    this.local.remove(key).catch((e: unknown) => console.warn(`couldn't forget ${key}:`, e));
    this.schedule();
    this.changed(key, null, "local");
  }

  /** Changes Desk's native side made and wrote (a window's frame), for the hub. */
  native(changes: [string, StateEntry][]): void {
    for (const [key, e] of changes) {
      this.entries.set(key, { ...e, dirty: true });
      this.owe(key);
      this.changed(key, e.value, "native");
    }
    if (changes.length) this.schedule();
  }

  /** Called with the hub's value whenever it replaces this one. */
  watch(key: string, f: (value: unknown) => void): () => void {
    const set = this.watchers.get(key) ?? new Set();
    set.add(f);
    this.watchers.set(key, set);
    return () => set.delete(f);
  }

  private schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.send(), this.delay);
  }

  /** Sends what's waiting to the hub, and has the file written, now. */
  async flush(): Promise<void> {
    for (const [key, { value }] of [...this.soon]) this.set(key, value);
    clearTimeout(this.timer);
    await Promise.all([this.send(), this.local.flush().catch(() => undefined)]);
  }

  /** Keeps keys under `prefix` on the hub too; if the hub is connected, its
   *  keys under it are read now (else on connecting). */
  async register(prefix: string): Promise<void> {
    if (STATE_PREFIXES.has(prefix)) return;
    STATE_PREFIXES.add(prefix);
    if (this.hub) await this.connect(this.hub);
  }

  /** The hub is (again) there: asks it for its state store, and once it has
   *  one, sends it what it hasn't been told and takes what it has newer.
   *  A hub that doesn't answer, or fails, is asked a few times more, less
   *  and less often; one that refuses waits for the next connection (null:
   *  there is none). */
  async connect(hub: HubState | null): Promise<void> {
    this.hub = hub;
    clearTimeout(this.rereading);
    this.connection += 1;
    this.abandon();
    if (hub) await this.readNext(hub, this.connection, 0);
  }

  private readNext(hub: HubState, connection: number, retry: number): Promise<void> {
    const next = this.reads.then(() => {
      // Dropped once another connection is made: that one reads everything.
      if (connection !== this.connection) return;
      return this.read(hub, connection, retry);
    });
    this.reads = next.catch(() => undefined);
    return next;
  }

  private async read(hub: HubState, connection: number, retry: number): Promise<void> {
    let remote: Awaited<ReturnType<HubState["list"]>>;
    const replaced = new Promise<null>((done) => (this.abandon = () => done(null)));
    try {
      const listed = await Promise.race([Promise.all([...STATE_PREFIXES].map((p) => hub.list(p))), replaced]);
      if (!listed) return;
      remote = listed.flat();
    } catch (e) {
      // No state store yet: the file keeps everything until there is one.
      if (routeMissing(e)) this.hubHas = "no";
      else {
        console.warn("couldn't read the hub's Desk state; keeping it in Desk's file:", e);
        const refusal = e instanceof HubError && e.status < 500;
        if (!refusal && retry < REREADS) this.rereading = setTimeout(() => void this.readNext(hub, connection, retry + 1), backoff(retry));
      }
      return;
    }
    if (this.hub !== hub) return;
    this.hubHas = "yes";
    const theirs = new Map(remote.map((r) => [r.key, r]));
    // What only this computer has (everything, the first time) goes to the hub.
    for (const [key, e] of this.entries) {
      const r = theirs.get(key);
      if (e.dirty || !r) this.owe(key);
    }
    for (const r of remote) {
      if (this.removed.has(r.key) || this.pending.has(r.key)) continue;
      await this.take(r.key, r.value, r.updatedAt);
    }
    await this.send();
    for (const f of this.readers) f();
  }

  /** Gives the hub each of `values` (keys under `prefix`), in order, that
   *  neither it nor this computer has, kept here once the hub has it: one
   *  chosen on either side meanwhile stays, and one the hub refuses is kept
   *  here alone. True once the hub was told them and every change made under
   *  `prefix` before; false when it couldn't be. */
  fill(prefix: string, values: readonly { key: string; value: unknown }[]): Promise<boolean> {
    const filled = this.sending.then(() => this.fillNow(prefix, values));
    this.sending = filled.then(() => undefined);
    return filled;
  }

  private async fillNow(prefix: string, values: readonly { key: string; value: unknown }[]): Promise<boolean> {
    const hub = this.hub;
    if (!hub || !(await this.sendNow(prefix))) return false;
    try {
      const theirs = new Set((await hub.list(prefix)).flatMap((r) => (r.value === null ? [] : [r.key])));
      for (const { key, value } of values) {
        if (theirs.has(key) || this.entries.has(key)) continue;
        try {
          const { updatedAt } = await hub.put(key, value);
          if (!this.pending.has(key)) await this.take(key, value, updatedAt);
        } catch (e) {
          if (!refused(e)) throw e;
          if (!this.entries.has(key)) this.set(key, value);
        }
      }
      return true;
    } catch (e) {
      console.warn(`couldn't give the hub its ${prefix} values yet:`, e);
      return false;
    }
  }

  /** A change the hub announced (null: removed). */
  async heard(key: string, value: unknown): Promise<void> {
    if (this.pending.has(key) || this.removed.has(key) || this.entries.get(key)?.dirty) return;
    await this.take(key, value, null);
  }

  private async take(key: string, value: unknown, updatedAt: string | null) {
    if (fileOnly(key)) return;
    const mine = this.entries.get(key);
    if (value === null || value === undefined) {
      if (!mine) return;
      if (!(await this.local.adopt(key, null, null))) return;
      this.entries.delete(key);
    } else {
      if (mine && same(mine.value, value)) {
        if (!updatedAt || mine.updatedAt === updatedAt) return;
        this.entries.set(key, { ...mine, updatedAt });
        await this.local.synced(key, value, updatedAt).catch(() => undefined);
        return;
      }
      if (!(await this.local.adopt(key, value, updatedAt))) return;
      // Changed here while the native side was asked.
      if (this.pending.has(key)) return;
      this.entries.set(key, { value, updatedAt, dirty: false });
    }
    for (const f of this.watchers.get(key) ?? []) f(value ?? null);
    this.changed(key, value ?? null, "hub");
  }

  private send(): Promise<void> {
    this.sending = this.sending.then(async () => void (await this.sendNow()));
    return this.sending;
  }

  /** Whether the hub was told everything under `prefix` that was waiting,
   *  whether or not it took it. */
  private async sendNow(prefix = ""): Promise<boolean> {
    const hub = this.hub;
    if (!hub || this.hubHas !== "yes") return false;
    const waiting = (keys: ReadonlySet<string>) => [...keys].filter((key) => key.startsWith(prefix) && !fileOnly(key));
    for (const key of waiting(this.removed)) {
      try {
        await hub.remove(key);
        this.removed.delete(key);
      } catch (e) {
        if (routeMissing(e)) this.removed.delete(key);
        else return false; // The hub is away: tried again when it's back.
      }
    }
    for (const key of waiting(this.pending)) {
      const e = this.entries.get(key);
      this.pending.delete(key);
      if (!e) continue;
      try {
        const { updatedAt } = await hub.put(key, e.value);
        const now = this.entries.get(key);
        if (now && same(now.value, e.value) && !this.pending.has(key)) {
          this.entries.set(key, { value: now.value, updatedAt, dirty: false });
          await this.local.synced(key, e.value, updatedAt).catch(() => undefined);
        }
      } catch (err) {
        if (routeMissing(err)) this.hubHas = "no";
        else console.warn(`couldn't save ${key} on the hub:`, err);
        // Stays in the file as unsent, tried again at the next connection.
        if (refused(err)) continue;
        this.pending.add(key);
        return false;
      }
    }
    return true;
  }
}
