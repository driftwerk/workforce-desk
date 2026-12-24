import { useEffect, useRef, useState } from "react";
import { HubError, noRoute } from "../hub/client";
import type { OfferState, PhoneOffer, PhonesApi } from "../hub/phones";
import { plainError } from "../ui/plainError";
import { useNow } from "../ui/useNow";
import { useStable } from "../ui/useStable";
import { plural } from "../unread/rows";

/** How long a code is shown at most. */
export const CODE_MS = 120_000;
/** How often Desk asks how far a code has come. */
export const LOOK_MS = 1_000;

/** How long one answer is waited for. */
export const ANSWER_MS = 5_000;
/** How many words a phone and this computer both show. */
const WORDS = 3;

/** Why there is no code, or no phone came of one. */
const WHY = {
  expired: "That code ran out before a phone used it.",
  replaced: "That code was replaced by a newer one.",
  started_again: "This computer’s phones were all removed to start again, and that code went with them.",
  declined: "You didn’t allow that phone, so it can’t see or do anything here.",
  changed: "That phone’s name or words changed while Desk was asking you about it, so Desk turned it down.",
  wordless: "Desk couldn’t show you that phone’s three words, so it turned it down.",
  unsure: "Desk can’t tell whether that phone was connected. If it’s listed below and you don’t want it, remove it.",
  unanswered: "That phone waited too long to be allowed. Scan a new code to try again.",
  left: "The phone went away before you allowed it. Keep Desk open on it and scan a new code.",
  lost: "The phone went away before it finished connecting. Keep Desk open on it and scan a new code.",
  cut_off: "That code was used but the phone didn’t connect. Make a new one.",
  update_phone: "The app on that phone is too old for this computer. Update it, then make a new code.",
  update_computer: "Desk on this computer is too old for that phone. Update Desk, then make a new code.",
  computer_busy: "Too many phones were connecting to this computer at once. Make a new code in a minute.",
  computer_unavailable: "This computer couldn’t answer the phone just then. Make a new code.",
  relay_changed: "This computer’s relay was changed. Make a new code.",
  unknown: "That code can’t be used any more.",
  desk_only: "Only Desk itself, on this computer, can connect a phone or change the relay.",
  no_relay: "Phones can’t connect to this computer yet: the relay they come through isn’t set up.",
  relay_off: "Phones can’t connect to this computer: the relay they come through is off, below.",
  relay_unread: "Phones can’t connect to this computer: Desk couldn’t read which relay was chosen for them. Choose one again, below.",
  bad_relay: "The address of the relay phones come through isn’t one Desk can use. It has to look like https://relay.example.com.",
  too_many_codes: "You’ve made as many codes as you can for now.",
  too_many_phones: "You have as many phones as you can connect. Remove one below, then try again.",
  computer_full: "This computer has as many phones as it can have, counting everyone who uses it. If one is removed, its place is free once that phone has been online and told.",
  keys_lost: "The keys this computer knows its phones by are missing or can’t be read, so none of them can connect.",
  keys_unavailable: "Desk couldn’t read the keys it knows your phones by just now. Nothing is lost.",
  relay_unreachable: "Desk couldn’t reach the relay phones connect through. Check that this computer is online, then try again.",
  relay_not_accepted: "The relay phones connect through didn’t accept this computer. Its address may be wrong.",
  relay_too_many: "This computer has tried to reach the relay phones connect through too often.",
  relay_too_many_new: "The relay phones connect through has let in as many new computers from your network as it does for now.",
  relay_full: "The relay phones connect through has no room for another code just now. Try again later.",
  unavailable: "Desk couldn’t read or save what it needs just now. Try again in a moment.",
  slow: "Desk didn’t answer in time. Try again.",
} as const;
export type Why = keyof typeof WHY;

const NEW_CODE: ReadonlySet<Why> = new Set<Why>([
  "expired",
  "replaced",
  "started_again",
  "declined",
  "changed",
  "wordless",
  "unsure",
  "unanswered",
  "left",
  "lost",
  "cut_off",
  "update_phone",
  "update_computer",
  "computer_busy",
  "computer_unavailable",
  "relay_changed",
  "unknown",
]);

/** When to try again, for what passes by itself and the hub gave no time for. */
const PASSES: Partial<Record<Why, string>> = {
  too_many_codes: "in an hour",
  keys_unavailable: "in a moment",
  relay_too_many: "in a minute",
  relay_too_many_new: "in an hour. It may take until tomorrow",
};

/** The hub's names for why an offer ended, or the relay didn't take it. */
const ENDED: Readonly<Record<string, Why>> = {
  anotherCode: "replaced",
  startedAgain: "started_again",
  updatePhone: "update_phone",
  updateComputer: "update_computer",
  computerBusy: "computer_busy",
  computerUnavailable: "computer_unavailable",
  relayFull: "relay_full",
  relayRefused: "unknown",
  relayChanged: "relay_changed",
};

/** The hub's names for what is wrong with its connection to the relay. */
const LINK: Readonly<Record<string, Why>> = {
  badAddress: "bad_relay",
  keysLost: "keys_lost",
  keysUnavailable: "keys_unavailable",
  notAccepted: "relay_not_accepted",
  tooMany: "relay_too_many",
  tooManyNew: "relay_too_many_new",
};

const named = (names: Readonly<Record<string, Why>>, name: string | null | undefined): Why | null => (name && Object.hasOwn(names, name) ? names[name]! : null);

/** What is wrong with the connection to the relay, when Desk has words for it. */
export const linkTrouble = (problem: string | null): string | null => {
  const why = named(LINK, problem);
  return why && WHY[why];
};

const waitText = (seconds: number): string => {
  const minutes = Math.ceil(seconds / 60);
  if (minutes <= 1) return "in a minute";
  return minutes < 60 ? `in ${minutes} minutes` : `in about ${plural(Math.round(minutes / 60), "hour")}`;
};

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
  /** The hub hasn't said yet that it turned the phone down. */
  | { at: "declining"; id: string; name: string; why: "declined" | "changed" | "wordless" }
  | { at: "finishing"; id: string; name: string }
  /** `unwanted` when it was to be turned down, too late. */
  | { at: "paired"; name: string; phone: string; unwanted: boolean }
  | Over;

/** Over for `why`; `wait` is how many seconds the hub said to wait. */
export const over = (why: Why, wait?: number): Over => {
  const passes = PASSES[why];
  return { at: "over", why, said: passes ? `${WHY[why]} Try again ${wait ? waitText(wait) : passes}.` : WHY[why], again: NEW_CODE.has(why) ? "New code" : "Try again" };
};

const codeOf = (e: unknown): string => (e instanceof HubError ? (e.code ?? "") : "");

/** The hub couldn't read what it was asked for. */
export const unavailable = (e: unknown): boolean => codeOf(e) === "unavailable";

/** A refusal in the person's words, by the hub's own name for it; one Desk
 *  doesn't know, in the hub's. */
export const refused = (e: unknown): Over => {
  const code = codeOf(e);
  if (code === "no_offer") return over("unknown");
  if (e instanceof HubError && Object.hasOwn(WHY, code)) return over(code as Why, e.retryIn);
  return { at: "over", why: null, said: code && e instanceof HubError ? e.message : plainError(e), again: "Try again" };
};

/** The offer has moved on, or is gone: how far it came says what happened. */
const movedOn = (e: unknown): boolean => ["not_waiting", "no_offer"].includes(codeOf(e));

/** `asked`, or a refusal when no answer comes in time. */
const soon = async <T>(asked: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new HubError(504, WHY.slow, "slow")), ANSWER_MS);
  });
  try {
    return await Promise.race([asked, late]);
  } finally {
    clearTimeout(timer);
  }
};

/** `offer` as it is shown from `now`, by this page's clock. */
export const shown = (offer: PhoneOffer, now: number): Step => {
  const { computer } = offer.code;
  return {
    at: "code",
    id: offer.id,
    code: JSON.stringify(offer.code),
    until: now + Math.min(offer.secondsLeft * 1000, CODE_MS),
    computer: typeof computer === "string" && computer ? computer : null,
  };
};

/** What the hub says of an offer, or that it doesn't know it. */
export type Heard = OfferState | { state: "gone" };

/** Where a phone being turned down stands. */
const turnedDown = (step: Extract<Step, { at: "declining" }>, state: Heard): Step => {
  switch (state.state) {
    case "opening":
    case "ready":
    case "waiting":
    case "allowed":
      return step;
    case "paired":
      return { at: "paired", name: step.name, phone: state.phone, unwanted: true };
    case "gone":
      return over("unsure");
    default:
      return over(step.why);
  }
};

/** The question about the phone that came by `id`, or its refusal when it
 *  isn't the one the person was asked about, or can't be told by its words. */
const asks = (step: Step, id: string, name: string, said: string): Step => {
  const words = said.split(/\s+/).filter(Boolean);
  if (words.length !== WORDS) return { at: "declining", id, name, why: "wordless" };
  if (step.at !== "waiting") return { at: "waiting", id, name, words };
  return step.name === name && step.words.join(" ") === words.join(" ") ? step : { at: "declining", id, name: step.name, why: "changed" };
};

/** Where `step` goes once the hub says its offer is as `state`. */
export const after = (step: Step, state: Heard): Step => {
  if (!("id" in step)) return step;
  if (step.at === "declining") return turnedDown(step, state);
  const met = step.at === "waiting" || step.at === "finishing";
  switch (state.state) {
    case "opening":
    case "ready":
      return step;
    case "waiting":
      // Once finishing, an answer from before the person's yes.
      return step.at === "finishing" ? step : asks(step, step.id, state.name, state.words);
    case "allowed":
      return { at: "finishing", id: step.id, name: state.name };
    case "paired":
      return { at: "paired", name: met ? step.name : "Your phone", phone: state.phone, unwanted: false };
    case "declined":
    case "lost":
      return over(state.state);
    case "expired":
      return over(met ? "unanswered" : "expired");
    case "gone":
      return over(step.at === "finishing" ? "unsure" : "unknown");
    default: {
      const why = state.reason === "phoneLeft" ? (met ? "left" : "cut_off") : named(ENDED, state.reason);
      return why || !state.error ? over(why ?? "unknown") : { at: "over", why: null, said: state.error, again: "New code" };
    }
  }
};

/** Refusals of a yes that leave the phone waiting. */
const STILL_WAITS: readonly (Why | null)[] = ["too_many_phones", "computer_full"];

export interface Pairing {
  step: Step;
  /** Seconds the code is still shown for. */
  left: number;
  /** The hub didn't answer when last asked. */
  unheard: boolean;
  /** Shows a new code in place of any other. */
  start: (startAgain?: boolean) => void;
  /** Takes the code down and ends it, or waits no longer for a phone. */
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
  /** The offer Allow was pressed for: the hub may have it, answer or not. */
  const yes = useRef<string | null>(null);
  const now = useNow(step.at === "code");
  const id = "id" in step ? step.id : null;
  const declining = step.at === "declining";

  const end = useStable((offer: string) => void api.decline(offer).catch(() => undefined));
  /** Ends what the person is leaving, but for a phone they allowed. */
  const leave = useStable(() => {
    run.current += 1;
    if ("id" in step && step.at !== "finishing" && (declining || yes.current !== step.id)) end(step.id);
  });
  useEffect(() => leave, [leave]);

  // After a reload: a phone that waits is asked about again, and a code that
  // can't be shown any more is ended. Asked until the hub answers, or a new
  // code takes their place.
  const openOffers = useStable(() => soon(api.openOffers()));
  useEffect(() => {
    const mine = run.current;
    let timer: ReturnType<typeof setTimeout>;
    const resume = async () => {
      const open = await openOffers().catch((e: unknown) => (noRoute(e) || codeOf(e) === "desk_only" ? { offers: [] } : null));
      if (run.current !== mine) return;
      if (!open) {
        timer = setTimeout(() => run.current === mine && void resume(), LOOK_MS);
        return;
      }
      const met = open.offers.find((o) => o.state === "waiting" || o.state === "allowed");
      open.offers.filter((o) => o !== met).forEach((o) => end(o.id));
      if (met) setStep(after({ at: "spent", id: met.id }, met));
    };
    void resume();
    return () => clearTimeout(timer);
  }, [openOffers, end]);

  const look = useStable((offer: string) =>
    soon(api.offerState(offer)).catch((e: unknown): Heard | null => (codeOf(e) === "no_offer" ? { state: "gone" } : null)),
  );
  const turnDown = useStable((offer: string) => soon(api.decline(offer)).then((): Heard => ({ state: "declined" }), () => look(offer)));
  useEffect(() => {
    if (!id) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      timer = setTimeout(() => void ask(), LOOK_MS);
    };
    const ask = async () => {
      const state = await (declining ? turnDown(id) : look(id));
      if (gone) return;
      setUnheard(state === null);
      if (state) setStep((s) => after(s, state));
      next();
    };
    if (declining) void ask();
    else next();
    return () => {
      gone = true;
      clearTimeout(timer);
      setUnheard(false);
    };
  }, [id, declining, look, turnDown]);

  useEffect(() => {
    if (step.at === "code" && now >= step.until) setStep({ at: "spent", id: step.id });
  }, [step, now]);

  const told = useStable(changed);
  useEffect(() => {
    if (step.at === "paired" || step.at === "over") told();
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
    yes.current = id;
    try {
      await soon(api.allow(id, mayRun));
      setStep((s) => (s.at === "waiting" && s.id === id ? { at: "finishing", id, name } : s));
    } catch (e) {
      if (movedOn(e)) return null;
      const no = refused(e);
      if (STILL_WAITS.includes(no.why)) yes.current = null;
      return no;
    }
    return null;
  };

  return {
    step,
    left: step.at === "code" ? Math.max(0, Math.min(CODE_MS / 1000, Math.ceil((step.until - now) / 1000))) : 0,
    unheard,
    start: (startAgain = false) => void start(startAgain),
    stop: () => {
      leave();
      setStep({ at: "idle" });
      told();
    },
    allow,
    decline: () => setStep((s) => (s.at === "waiting" ? { at: "declining", id: s.id, name: s.name, why: "declined" } : s)),
  };
}
