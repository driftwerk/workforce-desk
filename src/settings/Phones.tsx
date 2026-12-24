import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useChat } from "../chat/store";
import { HubError, noRoute } from "../hub/client";
import { phonesOf, type Phone, type PhoneList, type PhoneRelay, type PhonesApi } from "../hub/phones";
import { ConnectPhone } from "../phones/ConnectPhone";
import { codeOf, linkTrouble, over, usePairing } from "../phones/pairing";
import { PhoneRow } from "../phones/PhoneRow";
import { Relay } from "../phones/Relay";
import { ALL_MAY_RUN, ALL_MAY_RUN_OFF, ALL_MAY_RUN_ON } from "../phones/words";
import { Confirm } from "../ui/Confirm";
import { plainError } from "../ui/plainError";
import { SwitchRow } from "../ui/SwitchRow";
import { useFocusAfter } from "../ui/useFocusAfter";
import "../styles/phones.css";

/** How often the phones and their relay are read again while they show. */
export const WATCH_MS = 5_000;

const gone = (e: unknown): boolean => e instanceof HubError && e.status === 404;

/** This computer's hub, asked as the person; null until it is known. */
const useLocalPhones = (): PhonesApi | null => {
  const local = useChat((s) => s.hubs.find((h) => h.local));
  const id = local?.id;
  const url = local?.url;
  return useMemo(() => (id !== undefined && url !== undefined ? phonesOf({ id, url }) : null), [id, url]);
};

export function Phones({ api: given }: { api?: PhonesApi }) {
  const local = useLocalPhones();
  const api = given ?? local;
  return (
    <section className="settings-pane" aria-label="Phones">
      <h1 className="display-lg">Phones</h1>
      <p className="muted">Carry on with this Desk from your phone.</p>
      {api ? <PhonesOn api={api} /> : <p className="faint small">Desk isn’t ready yet.</p>}
    </section>
  );
}

interface View extends PhoneList {
  /** None on a hub that lists phones but can't connect one yet; `unreadable`
   *  when the choice it kept can't be read, `away` when it couldn't say just
   *  now. */
  relay: PhoneRelay | "unreadable" | "away" | null;
}

const read = async (api: PhonesApi): Promise<View> => {
  const [list, relay] = await Promise.all([
    api.list(),
    api.relay().catch((e: unknown) => {
      if (noRoute(e)) return null;
      if (codeOf(e) === "relay_unread") return "unreadable" as const;
      if (codeOf(e) === "unavailable") return "away" as const;
      throw e;
    }),
  ]);
  return { ...list, relay };
};

function PhonesOn({ api }: { api: PhonesApi }) {
  const [view, setView] = useState<View | null | "old">(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Pick<Phone, "id" | "name"> | null>(null);
  /** Counts what changed here: an answer read before it is out of date. */
  const changes = useRef(0);
  const list = useRef<HTMLHeadingElement>(null);

  useFocusAfter(removing !== null, list);

  const reload = useCallback(async () => {
    const asked = changes.current;
    try {
      const now = await read(api);
      if (changes.current !== asked) return;
      const away = now.relay === "away";
      setView((was) => (away && was && was !== "old" ? { ...now, relay: was.relay } : now));
      setUnread(away ? over("unavailable").said : null);
    } catch (e) {
      if (changes.current !== asked) return;
      if (noRoute(e)) setView("old");
      else setUnread(plainError(e));
    }
  }, [api]);
  const old = view === "old";
  useEffect(() => {
    if (old) return;
    void reload();
    const t = setInterval(() => void reload(), WATCH_MS);
    return () => clearInterval(t);
  }, [reload, old]);

  const pairing = usePairing(api, () => {
    changes.current += 1;
    void reload();
  });

  /** Makes a change, and shows the phones as they are after it. */
  const change = async (make: () => Promise<unknown>) => {
    setSaving(true);
    setProblem(null);
    try {
      await make();
    } finally {
      changes.current += 1;
      await reload();
      setSaving(false);
    }
  };
  const save = (make: () => Promise<unknown>) => void change(make).catch((e: unknown) => setProblem(plainError(e)));

  if (view === "old") return <p className="faint small">This version of Desk can’t connect phones yet. Update Desk to use it.</p>;
  if (view === null)
    return unread ? (
      <div role="alert" className="phone-actions">
        <span className="state-blocked small">Desk couldn’t read your phones just now. {unread}</span>
        <button type="button" className="btn btn-sm" onClick={() => void reload()}>
          Try again
        </button>
      </div>
    ) : (
      <p className="faint small">Reading…</p>
    );

  const { phones, mayRun } = view;
  const unreadable = view.relay === "unreadable";
  const away = view.relay === "away";
  const relay = typeof view.relay === "string" ? null : view.relay;
  const keysLost = relay?.problem === "keysLost";
  const cut = phones.length > 0 && !!relay?.relay && !relay.connected && !!relay.problem && !keysLost;
  return (
    <>
      {unreadable ? (
        <p className="phone-none">{over("relay_unread").said}</p>
      ) : away ? (
        <p className="phone-none">Desk couldn’t read which relay phones come through just now. Still trying.</p>
      ) : !relay ? (
        <p className="muted small">This version of Desk can’t connect a new phone yet. Update Desk to use it.</p>
      ) : relay.relay === null ? (
        <p className="phone-none">{over(relay.choice === "off" ? "relay_off" : relay.problem === "badAddress" ? "bad_relay" : "no_relay").said}</p>
      ) : (
        <ConnectPhone pairing={pairing} allMayRun={mayRun} keysLost={keysLost} onRemove={setRemoving} />
      )}
      {cut && (
        <p role="status" className="small state-blocked">
          Your phones can’t reach this computer just now. {linkTrouble(relay.problem) ?? "Its connection to the relay they come through is down."} Desk keeps trying by itself.
        </p>
      )}
      {unread && !away && (
        <p role="status" className="small state-blocked">
          Desk isn’t answering just now, so this may be out of date. Still trying.
        </p>
      )}
      {problem && (
        <p role="alert" className="small state-blocked">
          {problem}
        </p>
      )}

      <h2 ref={list} className="field-label" tabIndex={-1}>
        Connected phones
      </h2>
      {phones.length === 0 ? (
        <p className="pane-empty small">No phones yet. Once you allow one, it shows here.</p>
      ) : (
        <ul className="phone-list" aria-label="Connected phones">
          {phones.map((phone) => (
            <PhoneRow
              key={phone.id}
              phone={phone}
              allMayRun={mayRun}
              saving={saving}
              onRename={(name) => save(() => api.change(phone.id, { name }))}
              onMayRun={(on) => save(() => api.change(phone.id, { mayRun: on }))}
              onRemove={() => setRemoving(phone)}
            />
          ))}
        </ul>
      )}
      {(phones.length > 0 || !mayRun) && (
        <SwitchRow
          label={ALL_MAY_RUN}
          sub={mayRun ? ALL_MAY_RUN_ON : ALL_MAY_RUN_OFF}
          on={mayRun}
          saving={saving}
          onChange={(on) => save(() => api.allMayRun(on))}
        />
      )}
      {(unreadable || relay?.choice) && (
        <Relay
          relay={relay?.choice ? { ...relay, choice: relay.choice } : null}
          onRead={api.relay}
          onChoose={(choice) =>
            change(async () => {
              const now = await api.setRelay(choice);
              if (now.relay !== relay?.relay) pairing.stop();
            })
          }
        />
      )}
      {removing && (
        <Confirm
          title={`Remove ${removing.name}?`}
          action="Remove"
          onConfirm={async () => {
            await change(() =>
              api.remove(removing.id).catch((e: unknown) => {
                if (!gone(e)) throw e;
              }),
            );
            if (pairing.step.at === "paired" && pairing.step.phone === removing.id) pairing.stop();
          }}
          onClose={() => setRemoving(null)}
        >
          <p>It’s disconnected at once, and can’t reach this computer again unless you connect it with a new code.</p>
          <p className="muted">The next time it reaches this computer, it’s told to delete what it kept from this computer.</p>
        </Confirm>
      )}
    </>
  );
}
