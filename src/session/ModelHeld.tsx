// A session whose login has run out for the model it uses, or may be using:
// the line beside where the person writes, and the ways on ("Try it
// anyway…", or "Restart session…" where a yes isn't enough yet). The dialogs
// are drawn once for the window (HoldDialog), so one stays open though what
// it was opened from has gone.

import { useEffect, useState } from "react";
import { create } from "zustand";
import { MAY_BE_CHARGED } from "../cost/CostDialog";
import { OWN_SIGN_IN_LABEL } from "../engines/accounts";
import { familyName } from "../engines/holds";
import { turnedDown } from "../hub/client";
import { sessionKey } from "../hub/machines";
import { hubFor, useDesk } from "../hub/store";
import type { Session } from "../hub/types";
import { Confirm } from "../ui/Confirm";
import { hubSaid } from "../ui/hubSaid";
import { holdRead, one, useUnderWay } from "./underWay";

const NOT_READY = "Desk isn’t ready just now; try again in a moment.";

/** The login a session runs on, by name. */
const loginOf = (s: Session): string => s.account?.name ?? OWN_SIGN_IN_LABEL;

/** Whether it runs in a terminal of its own, where Desk can neither move
 *  nor restart it. */
const inOwnTerminal = (s: Session): boolean => !!s.terminalId || s.origin !== "desk";

/** Why a yes isn't enough for a session and it is restarted first, and what
 *  that does; null where a yes is enough. */
export const restartWords = (s: Session): string | null => {
  const on = s.account ? s.account.name : null;
  switch (s.modelHeld?.restartFor) {
    case "other_sign_in":
      return `This session was started on another sign-in than this computer has now, and a turn could use either. A yes for one isn't enough. Restart the session and it runs on ${on ? `${on} again` : "the present sign-in"}.`;
    case "sign_in_unread":
      return `Desk can't read who this computer is signed in as, so a yes isn't enough yet. Desk keeps trying. Or restart the session, and ${on ? `it runs on ${on} again` : "then say yes for whoever is signed in"}.`;
    default:
      return null;
  }
};

/** Under a held session's terminal, just above its line: that what the
 *  person writes may be charged. It only says so: it never asks. */
export function HeldLine({ session }: { session: Session }) {
  if (!session.modelHeld) return null;
  return (
    <p className="held-line small">
      This may be charged: its login has run out for {familyName(session.modelHeld.model)}, which this session uses or may be using.
    </p>
  );
}

type What = "try" | "restart";

/** A dialog the person opened, with the session as they read it then. */
interface HoldAsk {
  id: number;
  what: What;
  session: Session;
}

export const useHoldAsk = create<{
  asking: HoldAsk | null;
  /** Sessions whose dialog closed by itself just now, by key: said where
   *  its button was. */
  unsent: Record<string, number>;
}>(() => ({ asking: null, unsent: {} }));

/** How long that is said. */
export const UNSENT_MS = 60_000;

let last = 0;
const askHold = (what: What, session: Session) => {
  forget(sessionKey(session));
  useHoldAsk.setState({ asking: { id: ++last, what, session } });
};
const forget = (key: string, said?: number) =>
  useHoldAsk.setState((s) => {
    if (!(key in s.unsent) || (said !== undefined && s.unsent[key] !== said)) return s;
    const { [key]: _, ...unsent } = s.unsent;
    return { unsent };
  });
/** Closes that dialog, never one opened since. What it said was read there;
 *  what comes after is said beside the button. */
const closeHold = ({ id, session }: HoldAsk) => {
  if (useHoldAsk.getState().asking?.id !== id) return;
  holdRead(sessionKey(session));
  useHoldAsk.setState({ asking: null });
};

/** Closes a dialog whose session is no longer as the person read it. */
const closeUnsent = (ask: HoldAsk) => {
  if (useHoldAsk.getState().asking?.id !== ask.id) return;
  const key = sessionKey(ask.session);
  closeHold(ask);
  useHoldAsk.setState((s) => ({ unsent: { ...s.unsent, [key]: ask.id } }));
  setTimeout(() => forget(key, ask.id), UNSENT_MS);
};

/** What the person can do about a session's hold, wherever it is said why
 *  something waits on it. Nothing where there is no hold, or where it runs
 *  in a terminal of its own. */
export function HoldActions({ session }: { session: Session }) {
  const key = sessionKey(session);
  const doing = useUnderWay((s) => s.doing[key]);
  const refused = useUnderWay((s) => s.hold[key]);
  const reading = useHoldAsk((s) => !!s.asking && sessionKey(s.asking.session) === key);
  const unsent = useHoldAsk((s) => key in s.unsent);
  const changed = unsent && (
    <span className="small muted hold-words" role="status">
      This session has changed since you opened that. Nothing was sent.
    </span>
  );
  if (!session.modelHeld || inOwnTerminal(session)) return changed || null;
  const words = restartWords(session);
  return (
    <span className="hold-actions">
      {words && <span className="small muted hold-words">{words}</span>}
      <button type="button" className="btn btn-sm" disabled={!!doing} onClick={() => askHold(words ? "restart" : "try", session)}>
        {doing === "try" ? "Trying…" : doing === "restart" ? "Restarting…" : words ? "Restart session…" : "Try it anyway…"}
      </button>
      {refused && !reading && (
        <span className="small state-blocked hold-words" role="alert">
          {refused.said}
        </span>
      )}
      {changed}
    </span>
  );
}

/** The dialog before a held session is tried anyway, or restarted. */
export function HoldDialog() {
  const asking = useHoldAsk((s) => s.asking);
  if (!asking) return null;
  return asking.what === "try" ? <TryDialog key={asking.id} ask={asking} /> : <RestartDialog key={asking.id} ask={asking} />;
}

function TryDialog({ ask }: { ask: HoldAsk }) {
  const { session } = ask;
  const key = sessionKey(session);
  const account = session.account?.id ?? null;
  const model = session.modelHeld?.model ?? "";
  const until = session.modelHeld?.until ?? null;
  /** The warning was for one login and one hold of it: a yes to it is for no
   *  other, and isn't enough once a restart is needed. Another end is taken
   *  for another hold, as the same account can be signed in as someone else.
   *  A hold that has ended since is the hub's to say. */
  const isOther = (now: Session | undefined): boolean =>
    !!now && ((now.account?.id ?? null) !== account || (!!now.modelHeld && (now.modelHeld.model !== model || now.modelHeld.until !== until)) || !!restartWords(now));
  const other = useDesk((s) => isOther(s.sessions[key]));
  const doing = useUnderWay((s) => s.doing[key]);
  const [over, setOver] = useState(false);
  // Once pressed it stays, for the hub's answer to be read.
  const [pressed, setPressed] = useState(false);
  useEffect(() => {
    if (other && !pressed) closeUnsent(ask);
  }, [other, pressed, ask]);
  return (
    <Confirm
      title={MAY_BE_CHARGED}
      action="Try it, it may be charged"
      tone="signal"
      onePress
      say={hubSaid}
      disabled={!!doing}
      over={over}
      onClose={() => closeHold(ask)}
      onConfirm={async () => {
        if (isOther(useDesk.getState().sessions[key])) return closeUnsent(ask);
        setPressed(true);
        const hub = hubFor(session);
        if (!hub) throw new Error(NOT_READY);
        try {
          await one(key, "try", () => hub.switchAccountAnyway(session.id, account));
        } catch (e) {
          // It didn't go ahead: the same yes isn't asked for again.
          if (turnedDown(e)) setOver(true);
          throw e;
        }
      }}
    >
      <p>
        {loginOf(session)} has run out for {familyName(model)}. If you go on, this session may start working again straight away, and its turns may be charged as extra
        usage. Messages waiting for this session then go in. Messages waiting for other sessions on this login may go in too, and may be charged.
      </p>
    </Confirm>
  );
}

function RestartDialog({ ask }: { ask: HoldAsk }) {
  const key = sessionKey(ask.session);
  const session = useDesk((s) => s.sessions[key]) ?? ask.session;
  const doing = useUnderWay((s) => s.doing[key]);
  return (
    <Confirm
      title="Restart this session?"
      action="Restart session"
      tone="signal"
      onePress
      say={hubSaid}
      disabled={!!doing}
      onClose={() => closeHold(ask)}
      onConfirm={async () => {
        const hub = hubFor(session);
        if (!hub) throw new Error(NOT_READY);
        await one(key, "restart", () => hub.restart(session.id));
      }}
    >
      <p>
        A turn in progress stops. The conversation is kept. It starts on {session.model ?? "the model Claude Code picks itself"}. Messages waiting for it may go in after the
        restart, and may be charged.
      </p>
      {!session.account && <p>If only the present sign-in has run out, moving the session to another login may be better.</p>}
    </Confirm>
  );
}
