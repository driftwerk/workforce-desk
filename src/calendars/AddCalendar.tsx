import { useCallback, useEffect, useState } from "react";
import { useChat } from "../chat/store";
import { connectionsOf, type ConnectionsApi, type Connector } from "../hub/connections";
import { AppSignIn } from "../settings/Connections";
import { useHost } from "../shell/host";
import { askDeskTo } from "../ui/askDesk";
import { CloseButton, Dialog, radioKeys } from "../ui/Dialog";
import { plainError } from "../ui/plainError";
import { openPane, useRecheckOnFocus } from "../ui/privacy";
import { COLOURS, type Colour, type GoogleAccount, type ICloud, type MacCalendar, type NewCalendar } from "./api";
import { calColour } from "./colour";
import {
  addCalendar,
  allowMac,
  calendarsHub,
  closeAdding,
  connectIcloud,
  disconnectIcloud,
  googleAccounts,
  icloud,
  macAccess,
  macCalendars,
  removeCalendar,
  useCalendars,
  type Pane,
  type ThisMac,
} from "./store";

const EVERY: readonly (readonly [number, string])[] = [
  [3600, "Every hour"],
  [86400, "Every day"],
  [900, "Every 15 minutes"],
];

/** A pane's busy state and what went wrong, and how to run what it does. */
const useRun = () => {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const run = async (act: () => Promise<void>) => {
    setBusy(true);
    setSaid(null);
    try {
      await act();
    } catch (e) {
      setSaid(plainError(e));
    }
    setBusy(false);
  };
  const shown = said && (
    <p className="small state-blocked" role="alert">
      {said}
    </p>
  );
  return { busy, run, shown };
};

/** A calendar of another source, as its pane lists it. */
interface Offered {
  id: string;
  name: string;
  colour: Colour;
  /** Ours, when it is already added. */
  added?: string;
}

/** Adds `c` as `made`, or removes it when it is already added. */
const toggled = async (c: Offered, made: NewCalendar): Promise<void> => {
  if (c.added) await removeCalendar(c.added);
  else await addCalendar(made);
};

/** A source's calendars as toggles: pressed for each already added. */
function Toggles<C extends Offered>({ calendars, busy, onToggle }: { calendars: readonly C[]; busy: boolean; onToggle: (c: C) => void }) {
  return (
    <div className="cal-account-cals">
      {calendars.map((c) => (
        <button key={c.id} type="button" className="cal-toggle" style={calColour(c.colour)} aria-pressed={!!c.added} disabled={busy} onClick={() => onToggle(c)}>
          <span className="cal-dot" aria-hidden="true" />
          {c.name}
        </button>
      ))}
    </div>
  );
}

const connectedCount = (accounts: GoogleAccount[] | null): string =>
  accounts === null ? "Your Google accounts, as many as you have." : `${accounts.length} connected. Add as many accounts as you have.`;

function GooglePane({ accounts, unread, onRead }: { accounts: GoogleAccount[] | null; unread: string | null; onRead: () => Promise<void> }) {
  const hub = useChat(calendarsHub);
  const [google, setGoogle] = useState<Connector | null>(null);
  const [connecting, setConnecting] = useState(false);
  const { busy, run, shown } = useRun();
  const connections = hub ? connectionsOf(hub) : null;
  const toggle = (account: GoogleAccount, c: Offered) =>
    run(async () => {
      await toggled(c, { google: { account: account.account, calendar: c.id, name: c.name, colour: c.colour } });
      await onRead();
    });
  const connect = (api: ConnectionsApi) =>
    run(async () => {
      const found = (await api.list()).connectors.find((x) => x.id === "google");
      if (!found) throw new Error("This hub has no Google connection to sign in with.");
      setGoogle(found);
      setConnecting(true);
    });
  return (
    <div className="cal-pane">
      <b className="cal-pane-head">Google accounts</b>
      <span className="small muted">One connection per Google account. Connect as many as you like; changes Desk makes to them ask you first.</span>
      {accounts === null && <span className="small faint">Reading your Google accounts…</span>}
      {unread ? (
        <p className="small state-blocked" role="alert">
          {unread}
        </p>
      ) : (
        accounts?.length === 0 && <span className="small faint">No Google account is connected yet.</span>
      )}
      {accounts?.map((a) => (
        <section key={a.account} className="cal-account" aria-label={a.account}>
          <div className="cal-account-head">
            <b>{a.account}</b>
            {a.email && <span className="small faint">{a.email}</span>}
            {!a.problem && <span className="status-chip tone-done">Connected</span>}
          </div>
          {a.problem && <p className="small state-blocked">{a.problem}</p>}
          <Toggles calendars={a.calendars} busy={busy} onToggle={(c) => void toggle(a, c)} />
        </section>
      ))}
      {shown}
      {connecting && google && connections ? (
        <AppSignIn
          api={connections}
          connector={google}
          at={{ level: "all" }}
          onDone={async () => {
            setConnecting(false);
            await onRead();
          }}
          onCancel={() => setConnecting(false)}
        />
      ) : (
        <div className="cal-pane-foot">
          <button type="button" className="btn btn-signal" disabled={busy || !connections} onClick={() => connections && void connect(connections)}>
            Connect another account
          </button>
          <span className="small faint">Google’s sign-in opens in your browser; pick the account there.</span>
        </div>
      )}
    </div>
  );
}

function LinkPane({ onDone }: { onDone: () => void }) {
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [every, setEvery] = useState(3600);
  const { busy, run, shown } = useRun();
  const subscribe = () =>
    run(async () => {
      await addCalendar({ ics: { url: url.trim(), name: name.trim(), every_secs: every } });
      onDone();
    });
  return (
    <form
      className="cal-pane"
      aria-label="Calendar link"
      onSubmit={(e) => {
        e.preventDefault();
        void subscribe();
      }}
    >
      <b className="cal-pane-head">Calendar link (.ics)</b>
      <span className="small muted">Paste a link to a public or shared calendar: holidays, a school term, a team’s rota. It’s read-only; Desk checks the link for changes.</span>
      <label className="field-stack">
        <span className="field-label">Link</span>
        <input type="url" placeholder="https://example.org/calendar.ics" value={url} disabled={busy} onChange={(e) => setUrl(e.target.value)} />
      </label>
      <div className="cal-pane-pair">
        <label className="field-stack">
          <span className="field-label">Name</span>
          <input type="text" placeholder="School terms" value={name} disabled={busy} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field-stack">
          <span className="field-label">Check for changes</span>
          <select value={every} disabled={busy} onChange={(e) => setEvery(Number(e.target.value))}>
            {EVERY.map(([secs, label]) => (
              <option key={secs} value={secs}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {shown}
      <div className="cal-pane-foot">
        <button type="submit" className="btn btn-signal" disabled={busy || !url.trim() || !name.trim()}>
          Subscribe
        </button>
      </div>
    </form>
  );
}

function NewPane({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState("");
  const [colour, setColour] = useState<Colour>(1);
  const { busy, run, shown } = useRun();
  const create = () =>
    run(async () => {
      await addCalendar({ desk: { name: name.trim(), colour } });
      onDone();
    });
  return (
    <form
      className="cal-pane"
      aria-label="New Desk calendar"
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
    >
      <b className="cal-pane-head">New Desk calendar</b>
      <span className="small muted">A calendar that lives in Desk, good for plans and launches. Agents can add to it once you say go.</span>
      <label className="field-stack">
        <span className="field-label">Name</span>
        <input type="text" placeholder="Launch plan" value={name} disabled={busy} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="field-stack">
        <span className="field-label">Colour</span>
        <div role="radiogroup" aria-label="Colour" className="cal-swatches">
          {COLOURS.map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={colour === n}
              aria-label={`Colour ${n}`}
              tabIndex={colour === n ? 0 : -1}
              className="cal-swatch"
              style={calColour(n)}
              disabled={busy}
              onClick={() => setColour(n)}
              onKeyDown={(e) => radioKeys(e, COLOURS, COLOURS.indexOf(colour), setColour)}
            />
          ))}
        </div>
      </div>
      <span className="small faint">Only you can see it.</span>
      {shown}
      <div className="cal-pane-foot">
        <button type="submit" className="btn btn-signal" disabled={busy || !name.trim()}>
          Create calendar
        </button>
      </div>
    </form>
  );
}

/** The computer's own calendars, grouped by their account in its Calendar
 *  app, in the order it lists them. */
const bySource = (calendars: readonly MacCalendar[]): [string, MacCalendar[]][] =>
  [...calendars.reduce((m, c) => m.set(c.source, [...(m.get(c.source) ?? []), c]), new Map<string, MacCalendar[]>())];

const MAC_OFF = "Calendar access is off for Desk. Turn it on in System Settings › Privacy & Security › Calendars.";
const MAC_RESTRICTED = "This computer’s settings don’t let apps see calendars; whoever manages it can change that.";

function MacPane() {
  const [access, setAccess] = useState<ThisMac | null>(null);
  const [calendars, setCalendars] = useState<MacCalendar[] | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const { busy, run, shown } = useRun();
  const read = useCallback(async () => {
    try {
      setCalendars((await macCalendars()).calendars);
      setUnread(null);
    } catch (e) {
      setCalendars([]);
      setUnread(plainError(e));
    }
  }, []);
  const check = useCallback(async () => {
    const now = await macAccess();
    setAccess(now);
    if (now === "granted") await read();
    return now === "granted";
  }, [read]);
  useEffect(() => {
    void check();
  }, [check]);
  useRecheckOnFocus("calendars", access !== null && access !== "granted", () => undefined, check);
  const allow = () =>
    run(async () => {
      const now = await allowMac();
      setAccess(now);
      if (now === "granted") await read();
    });
  const toggle = (c: MacCalendar) =>
    run(async () => {
      await toggled(c, { mac: { calendar: c.id, name: c.name, colour: c.colour } });
      await read();
    });
  return (
    <div className="cal-pane">
      <b className="cal-pane-head">Calendars on this computer</b>
      <span className="small muted">Everything the computer’s Calendar app has: iCloud, Google, Exchange and subscriptions. Changes Desk makes to them ask you first.</span>
      {access === null && <span className="small faint">Checking whether Desk may see them…</span>}
      {access === "notAsked" && (
        <div className="cal-pane-foot">
          <button type="button" className="btn btn-signal" disabled={busy} onClick={() => void allow()}>
            Allow Desk to see your calendars
          </button>
          <span className="small faint">macOS asks you once.</span>
        </div>
      )}
      {access === "denied" && (
        <>
          <p className="small state-blocked" role="alert">
            {MAC_OFF}
          </p>
          <div className="cal-pane-foot">
            <button type="button" className="btn" onClick={() => void openPane("calendars")}>
              Open System Settings
            </button>
          </div>
        </>
      )}
      {access === "restricted" && (
        <p className="small state-blocked" role="alert">
          {MAC_RESTRICTED}
        </p>
      )}
      {access === "unsupported" && <span className="small faint">Desk can’t see this computer’s own calendars.</span>}
      {access === "granted" && calendars === null && <span className="small faint">Reading this computer’s calendars…</span>}
      {access === "granted" && unread && (
        <p className="small state-blocked" role="alert">
          {unread}
        </p>
      )}
      {access === "granted" && calendars?.length === 0 && !unread && <span className="small faint">This computer’s Calendar app has no calendars yet.</span>}
      {access === "granted" &&
        calendars &&
        bySource(calendars).map(([source, cals]) => (
          <section key={source} className="cal-account" aria-label={source}>
            <div className="cal-account-head">
              <b>{source}</b>
            </div>
            <Toggles calendars={cals} busy={busy} onToggle={(c) => void toggle(c)} />
          </section>
        ))}
      {shown}
    </div>
  );
}

function ICloudSignIn({ onConnected, onCancel }: { onConnected: (now: ICloud) => void; onCancel?: () => void }) {
  const [appleId, setAppleId] = useState("");
  const [password, setPassword] = useState("");
  const { busy, run, shown } = useRun();
  const connect = () =>
    run(async () => {
      const now = await connectIcloud(appleId.trim(), password.trim());
      setPassword("");
      onConnected(now);
    });
  return (
    <form
      className="cal-pane"
      aria-label="Connect iCloud"
      onSubmit={(e) => {
        e.preventDefault();
        void connect();
      }}
    >
      <ol className="cal-steps">
        <li>
          Go to <b>account.apple.com</b> and sign in.
        </li>
        <li>Open Sign-In and Security › App-Specific Passwords.</li>
        <li>Make one called “Desk” and paste it here. Desk keeps it in your vault, only for you.</li>
      </ol>
      <div className="cal-pane-pair">
        <label className="field-stack">
          <span className="field-label">Apple ID</span>
          <input type="email" autoComplete="username" placeholder="you@icloud.com" value={appleId} disabled={busy} onChange={(e) => setAppleId(e.target.value)} />
        </label>
        <label className="field-stack">
          <span className="field-label">App-specific password</span>
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="xxxx-xxxx-xxxx-xxxx"
            value={password}
            disabled={busy}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
      </div>
      {shown}
      <div className="cal-pane-foot">
        <button type="submit" className="btn btn-signal" disabled={busy || !appleId.trim() || !password.trim()}>
          Connect
        </button>
        {onCancel && (
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

function ICloudPane() {
  const [account, setAccount] = useState<ICloud | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [another, setAnother] = useState(false);
  const { busy, run, shown } = useRun();
  const read = useCallback(async () => {
    try {
      setAccount(await icloud());
      setUnread(null);
    } catch (e) {
      setAccount({ calendars: [] });
      setUnread(plainError(e));
    }
  }, []);
  useEffect(() => {
    void read();
  }, [read]);
  const toggle = (c: Offered) =>
    run(async () => {
      await toggled(c, { caldav: { calendar: c.id, name: c.name, colour: c.colour } });
      await read();
    });
  const disconnect = () =>
    run(async () => {
      await disconnectIcloud();
      await read();
    });
  const connected = (now: ICloud) => {
    setAccount(now);
    setAnother(false);
  };
  return (
    <div className="cal-pane">
      <b className="cal-pane-head">iCloud by password</b>
      <span className="small muted">Desk talks to iCloud Calendar with an app-specific password, for a hub on a computer without your Apple calendars.</span>
      {account === null && <span className="small faint">Reading your iCloud account…</span>}
      {unread && (
        <p className="small state-blocked" role="alert">
          {unread}
        </p>
      )}
      {account?.account && !another && (
        <>
          <section className="cal-account" aria-label={account.account}>
            <div className="cal-account-head">
              <b>{account.account}</b>
              {!account.problem && <span className="status-chip tone-done">Connected</span>}
            </div>
            {account.problem && <p className="small state-blocked">{account.problem}</p>}
            <Toggles calendars={account.calendars} busy={busy} onToggle={(c) => void toggle(c)} />
          </section>
          {shown}
          <div className="cal-pane-foot">
            <button type="button" className="btn" disabled={busy} onClick={() => setAnother(true)}>
              Use another Apple ID
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void disconnect()}>
              Disconnect
            </button>
          </div>
        </>
      )}
      {account && (!account.account || another) && <ICloudSignIn onConnected={connected} {...(another ? { onCancel: () => setAnother(false) } : {})} />}
    </div>
  );
}

/** Adding a calendar: this computer's calendars, a Google account's, iCloud's
 *  by password, a calendar link or a new Desk calendar, picked on the
 *  left; or asking Desk to do it. */
export function AddCalendar({ pane }: { pane: Pane }) {
  const sources = useCalendars((s) => s.sources);
  const onMac = useHost((s) => s.platform) === "macos";
  const [accounts, setAccounts] = useState<GoogleAccount[] | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState("");
  const readAccounts = useCallback(async () => {
    try {
      setAccounts(await googleAccounts());
      setUnread(null);
    } catch (e) {
      setAccounts([]);
      setUnread(plainError(e));
    }
  }, []);
  useEffect(() => {
    void readAccounts();
  }, [readAccounts]);
  const ask = (text: string) => {
    if (askDeskTo(`Please set up my calendars in Desk: ${text}`)) closeAdding();
    else setProblem("Desk’s agent isn’t on this computer to ask.");
  };
  const options: { pane: Pane; name: string; meta: string }[] = [
    ...(sources.mac && onMac ? [{ pane: "mac" as const, name: "Calendars on this computer", meta: "Everything in the computer’s own Calendar app." }] : []),
    { pane: "google", name: "Google account", meta: connectedCount(accounts) },
    ...(sources.caldav ? [{ pane: "caldav" as const, name: "iCloud by password", meta: "With an app-specific password, for a hub on another computer." }] : []),
    { pane: "ics", name: "Calendar link (.ics)", meta: "Holidays, school terms, rotas. Read-only." },
    { pane: "new", name: "New Desk calendar", meta: "Start an empty calendar that lives in Desk." },
  ];
  const picked = options.some((o) => o.pane === pane) ? pane : "google";
  const pick = (p: Pane) => useCalendars.setState({ adding: p });
  return (
    <Dialog
      wide
      onClose={closeAdding}
      title={(id) => (
        <header className="dialog-head dialog-head-rule">
          <span className="dialog-title">
            <h1 id={id} className="display-lg">
              Add a calendar
            </h1>
            <p>Bring in calendars you already have, or start a new one. They all show together in Everything.</p>
          </span>
          <CloseButton onClose={closeAdding} />
        </header>
      )}
    >
      <div className="dialog-body cal-add-body">
        <div role="radiogroup" aria-label="Where from" className="cal-add-from">
          {options.map((o) => (
            <button
              key={o.pane}
              type="button"
              role="radio"
              aria-checked={o.pane === picked}
              tabIndex={o.pane === picked ? 0 : -1}
              className="cal-add-opt"
              onClick={() => pick(o.pane)}
              onKeyDown={(e) => radioKeys(e, options, options.findIndex((x) => x.pane === picked), (x) => pick(x.pane))}
            >
              <span className="cal-add-opt-name">{o.name}</span>
              <span className="small muted">{o.meta}</span>
            </button>
          ))}
        </div>
        <div className="cal-add-pane">
          {picked === "google" && <GooglePane accounts={accounts} unread={unread} onRead={readAccounts} />}
          {picked === "ics" && <LinkPane onDone={closeAdding} />}
          {picked === "new" && <NewPane onDone={closeAdding} />}
          {picked === "mac" && <MacPane />}
          {picked === "caldav" && <ICloudPane />}
        </div>
      </div>
      <footer className="dialog-foot cal-add-foot">
        <b className="small">Or ask Desk to set it up for you</b>
        <form
          className="cal-add-ask"
          onSubmit={(e) => {
            e.preventDefault();
            if (asking.trim()) ask(asking.trim());
          }}
        >
          <input aria-label="Ask Desk" placeholder="e.g. “Add my work Google calendar and the school holidays”" value={asking} onChange={(e) => setAsking(e.target.value)} />
          <button type="submit" className="btn btn-signal" disabled={!asking.trim()}>
            Ask Desk
          </button>
        </form>
        {problem && (
          <p className="small state-blocked" role="alert">
            {problem}
          </p>
        )}
      </footer>
    </Dialog>
  );
}
