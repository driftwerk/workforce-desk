import { useCallback, useEffect, useState } from "react";
import { useChat } from "../chat/store";
import { connectionsOf, type ConnectionsApi, type Connector } from "../hub/connections";
import { AppSignIn } from "../settings/Connections";
import { askDeskTo } from "../ui/askDesk";
import { CloseButton, Dialog, radioKeys } from "../ui/Dialog";
import { plainError } from "../ui/plainError";
import { COLOURS, type Colour, type GoogleAccount, type GoogleCalendar } from "./api";
import { calColour } from "./colour";
import { addCalendar, calendarsHub, closeAdding, googleAccounts, removeCalendar, useCalendars, type Pane } from "./store";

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

const connectedCount = (accounts: GoogleAccount[] | null): string =>
  accounts === null ? "Your Google accounts, as many as you have." : `${accounts.length} connected. Add as many accounts as you have.`;

function GooglePane({ accounts, unread, onRead }: { accounts: GoogleAccount[] | null; unread: string | null; onRead: () => Promise<void> }) {
  const hub = useChat(calendarsHub);
  const [google, setGoogle] = useState<Connector | null>(null);
  const [connecting, setConnecting] = useState(false);
  const { busy, run, shown } = useRun();
  const connections = hub ? connectionsOf(hub) : null;
  const toggle = (account: GoogleAccount, c: GoogleCalendar) =>
    run(async () => {
      if (c.added) await removeCalendar(c.added);
      else await addCalendar({ google: { account: account.account, calendar: c.id, name: c.name, colour: c.colour } });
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
          <div className="cal-account-cals">
            {a.calendars.map((c) => (
              <button
                key={c.id}
                type="button"
                className="cal-toggle"
                style={calColour(c.colour)}
                aria-pressed={!!c.added}
                disabled={busy}
                onClick={() => void toggle(a, c)}
              >
                <span className="cal-dot" aria-hidden="true" />
                {c.name}
              </button>
            ))}
          </div>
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

function AskPane({ title, about, onAsk }: { title: string; about: string; onAsk: () => void }) {
  return (
    <div className="cal-pane">
      <b className="cal-pane-head">{title}</b>
      <span className="small muted">{about}</span>
      <div className="cal-pane-foot">
        <button type="button" className="btn btn-signal" onClick={onAsk}>
          Ask Desk to set it up
        </button>
      </div>
    </div>
  );
}

/** Adding a calendar: a Google account's calendars, a calendar link or a
 *  new Desk calendar, picked on the left; or asking Desk to do it. */
export function AddCalendar({ pane }: { pane: Pane }) {
  const sources = useCalendars((s) => s.sources);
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
    ...(sources.mac ? [{ pane: "mac" as const, name: "Calendars on this computer", meta: "Everything in the computer’s own Calendar app." }] : []),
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
          {picked === "mac" && (
            <AskPane title="Calendars on this computer" about="Desk shows what the computer’s Calendar app has, once you allow it." onAsk={() => ask("show the calendars on this computer.")} />
          )}
          {picked === "caldav" && <AskPane title="iCloud by password" about="Desk talks to iCloud Calendar with an app-specific password, kept in your vault." onAsk={() => ask("connect my iCloud calendars.")} />}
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
