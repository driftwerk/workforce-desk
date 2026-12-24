import { useEffect, useRef, useState } from "react";
import { HubError } from "../hub/client";
import type { OfferState, PhoneOffer, PhonesApi } from "../hub/phones";
import { useNow } from "../settings/Machines";
import { plainError } from "../ui/plainError";
import { useStable } from "../ui/useStable";

/** How long a code is shown at most. */
export const CODE_MS = 120_000;
/** How often Desk asks how far a code has come. */
export const LOOK_MS = 1_000;

/** Why there is no code, or no phone came of one. */
const WHY = {
  expired: "That code ran out before a phone used it.",
  replaced: "That code was replaced by a newer one.",
  declined: "You didn’t allow that phone, so it can’t see or do anything here.",
  unanswered: "That phone waited too long to be allowed. Scan a new code to try again.",
  left: "The phone went away before you allowed it. Keep Desk open on it and scan a new code.",
  lost: "The phone went away before it finished connecting. Keep Desk open on it and scan a new code.",
  no_relay: "Phones can’t connect to this computer yet: the relay they come through isn’t set up.",
  relay_off: "Phones can’t connect to this computer: the relay they come through is off, below.",
  too_many_phones: "You have as many phones as you can connect. Remove one below, then try again.",
  full: "This computer has as many phones as it can have, counting everyone who uses it. One has to be removed first.",
  keys_lost: "The keys this computer knows its phones by are missing or can’t be read, so none of them can connect.",
  relay_unreachable: "Desk couldn’t reach the relay phones connect through. Check that this computer is online, then try again.",
  relay_refused: "The relay phones connect through has no room for another code just now. Try again later.",
  cut_off: "That code was used but the phone didn’t connect. Make a new one.",
  unknown: "That code can’t be used any more.",
  unavailable: "Desk couldn’t read or save what it needs just now. Try again in a moment.",
} as const;
export type Why = keyof typeof WHY;

const NEW_CODE: readonly Why[] = ["expired", "replaced", "declined", "unanswered", "left", "lost", "cut_off", "unknown"];

/** The relay's names for having no room, or asking to wait. */
const NO_ROOM = ["full", "tooMany", "tooManyNew"];

export interface Over {
  at: "over";
  /** None for what Desk has no words of its own for. */
  why: Why | null;
  said: string;
  /** What asks again. */
  again: "New code" | "Try again";
}

/** How far connecting a phone has come. Only `code` holds what the QR code
 *  says, so it is gone with that step. */
export type Step =
  | { at: "idle" }
  | { at: "making" }
  /** `computer` is what the phone will call this one, when the hub says. */
  | { at: "code"; id: string; code: string; until: number; computer: string | null }
  /** The code was taken down; a phone that scanned it just before may still come. */
  | { at: "spent"; id: string }
  | { at: "waiting"; id: string; name: string; words: string[] }
  | { at: "finishing"; id: string; name: string }
  | { at: "paired"; name: string }
  | Over;

export const over = (why: Why): Over => ({ at: "over", why, said: WHY[why], again: NEW_CODE.includes(why) ? "New code" : "Try again" });

const codeOf = (e: unknown): string => (e instanceof HubError ? (e.code ?? "") : "");

/** A refusal in the person's words, by the hub's own name for it; one Desk
 *  doesn't know, in the hub's. */
export const refused = (e: unknown): Over => {
  const code = codeOf(e);
  if (code === "no_offer") return over("replaced");
  if (Object.hasOwn(WHY, code)) return over(code as Why);
  return { at: "over", why: null, said: code && e instanceof HubError ? e.message : plainError(e), again: "Try again" };
};

/** An offer that ended, in the hub's words when it gives any, else for `why`. */
const ended = ({ error }: { error?: string }, why: Why): Over => (error ? { at: "over", why: null, said: error, again: "New code" } : over(why));

/** The offer has moved on, or is gone: how far it came says what happened. */
const movedOn = (e: unknown): boolean => ["not_waiting", "no_offer"].includes(codeOf(e));

/** `offer` as it is shown from `now`, by this page's clock: the hub's may be
 *  another's (Windows' own Linux), whose time isn't quite this one. */
export const shown = (offer: PhoneOffer, now: number): Step => {
  const left = Date.parse(offer.expiresAt) - now;
  const { computer } = offer.code;
  return {
    at: "code",
    id: offer.id,
    code: JSON.stringify(offer.code),
    until: now + (left > 0 && left < CODE_MS ? left : CODE_MS),
    computer: typeof computer === "string" && computer ? computer : null,
  };
};

/** Where `step` goes once the hub says its offer is as `state`. */
export const after = (step: Step, state: OfferState): Step => {
  if (!("id" in step)) return step;
  const met = step.at === "waiting" || step.at === "finishing";
  switch (state.state) {
    case "opening":
    case "ready":
      return step;
    case "waiting":
      // Once finishing, an answer from before the person's yes.
      return step.at === "finishing" ? step : { at: "waiting", id: step.id, name: state.name, words: state.words.split(/\s+/).filter(Boolean) };
    case "allowed":
      return { at: "finishing", id: step.id, name: state.name };
    case "paired":
      return { at: "paired", name: met ? step.name : "Your phone" };
    case "declined":
    case "lost":
      return ended(state, state.state);
    case "expired":
      return ended(state, met ? "unanswered" : "expired");
    case "ended":
      return ended(state, met ? "left" : state.reason ? "cut_off" : "replaced");
    case "refused":
      return ended(state, NO_ROOM.includes(state.reason ?? "") ? "relay_refused" : "cut_off");
    default:
      return ended(state, "unknown");
  }
};

export interface Pairing {
  step: Step;
  /** Seconds the code is still shown for. */
  left: number;
  /** The hub didn't answer when last asked. */
  unheard: boolean;
  /** Shows a new code in place of any other. */
  start: (startAgain?: boolean) => void;
  /** Takes the code down, and ends it. */
  stop: () => void;
  /** Says yes to the phone that waits; why not, when the hub refuses. */
  allow: (mayRun: boolean) => Promise<Over | null>;
  decline: () => void;
}

/** Connecting a phone through `api`, one code at a time and each only when
 *  asked for: one left behind is ended. `changed` runs when the phones may
 *  have. */
export function usePairing(api: PhonesApi, changed: () => void): Pairing {
  const [step, setStep] = useState<Step>({ at: "idle" });
  const [unheard, setUnheard] = useState(false);
  const run = useRef(0);
  const now = useNow(step.at === "code");
  const id = "id" in step ? step.id : null;

  const end = (offer: string) => void api.decline(offer).catch(() => undefined);
  /** Ends what the person is leaving, but for a phone already allowed. */
  const leave = useStable(() => {
    run.current += 1;
    if ("id" in step && step.at !== "finishing") end(step.id);
  });
  useEffect(() => leave, [leave]);

  const look = useStable((offer: string) => api.offerState(offer));
  useEffect(() => {
    if (!id) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      timer = setTimeout(() => void ask(), LOOK_MS);
    };
    const ask = async () => {
      const state = await look(id).catch((e: unknown): OfferState | null => (codeOf(e) === "no_offer" ? { state: "ended" } : null));
      if (gone) return;
      setUnheard(state === null);
      if (state) setStep((s) => after(s, state));
      next();
    };
    next();
    return () => {
      gone = true;
      clearTimeout(timer);
      setUnheard(false);
    };
  }, [id, look]);

  useEffect(() => {
    if (step.at === "code" && now >= step.until) setStep({ at: "spent", id: step.id });
  }, [step, now]);

  const told = useStable(changed);
  useEffect(() => {
    if (step.at === "paired") told();
  }, [step.at, told]);

  const start = async (startAgain: boolean) => {
    leave();
    const mine = run.current;
    setStep({ at: "making" });
    try {
      const offer = await api.offer(startAgain);
      if (run.current === mine) setStep(shown(offer, Date.now()));
      else end(offer.id);
    } catch (e) {
      if (run.current === mine) setStep(refused(e));
    }
    // It removes the phones first, whatever came of the code.
    if (startAgain) told();
  };

  const allow = async (mayRun: boolean) => {
    if (step.at !== "waiting") return null;
    const { id, name } = step;
    try {
      await api.allow(id, mayRun);
      setStep((s) => (s.at === "waiting" && s.id === id ? { at: "finishing", id, name } : s));
    } catch (e) {
      if (!movedOn(e)) return refused(e);
    }
    return null;
  };

  const decline = async () => {
    if (step.at !== "waiting") return;
    const { id, name } = step;
    const mine = (run.current += 1);
    setStep(over("declined"));
    try {
      await api.decline(id);
    } catch (e) {
      // A yes whose answer never came may have connected it after all.
      const state = movedOn(e) ? await api.offerState(id).catch(() => null) : null;
      if (run.current === mine && (state?.state === "paired" || state?.state === "allowed")) setStep(after({ at: "finishing", id, name }, state));
    }
  };

  return {
    step,
    left: step.at === "code" ? Math.max(0, Math.min(CODE_MS / 1000, Math.ceil((step.until - now) / 1000))) : 0,
    unheard,
    start: (startAgain = false) => void start(startAgain),
    stop: () => {
      leave();
      setStep({ at: "idle" });
    },
    allow,
    decline: () => void decline(),
  };
}
