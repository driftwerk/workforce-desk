import { useEffect, useLayoutEffect, useReducer, useRef, type ReactNode, type RefObject } from "react";
import { create } from "zustand";
import { since } from "../../../src/floor/time";
import { groupsOf, type Group, type GroupId } from "../../../src/needs/page";
import { backAt } from "../../../src/needs/words";
import { mayRunOn, paired, useComputers } from "../computers";
import { Icon } from "../icons";
import { ANSWERED_THERE, ItemAnswers, TakesComputer, Wake, type Giving } from "../ItemAnswers";
import { putBack, refreshNeeds, STALE, useLive } from "../live";
import { push } from "../nav";
import { PlaceLine, PlaceTrouble } from "../Place";
import { isReached, isWorkspace, useNameOf, usePlaces, type Place } from "../places";
import { Pull } from "../Pull";
import { Still } from "../Still";
import { Button, Empty, goOnFrom, IconButton, Mark, NoComputer, Title } from "../ui";
import { asideIn, askedBy, askedOf, asSeen, cameFrom, kindOf, putOffBy, repliesTo, shownIn, titleOf, toneOf, waitingFor, wordsOf, type Waiting } from "../waiting";
import { FloorAnswers, NotNeeded, shownWhole, useSawAsking } from "./Need";

/** What every place said, as the person sees it. */
const useSeen = (): ReturnType<typeof asSeen> => {
  const places = usePlaces();
  const desks = useLive((s) => s.desks);
  const answers = useLive((s) => s.answers);
  return asSeen(Object.fromEntries(places.map(({ id }) => [id, desks[id]])), answers);
};

/** How many things are known to wait now, not when last heard. */
export const useCount = (): number => {
  const needs = shownIn(useSeen());
  const fresh = useLive((s) => s.fresh);
  return needs.filter((s) => !s.snoozed && fresh[s.hubId]?.needs === "read").length;
};

/** Which of the folded groups the person opened, while the app runs. */
const useOpened = create<Partial<Record<GroupId, boolean>>>(() => ({}));

const MINUTE_MS = 60_000;

/** Shows the page again each minute, as what it shows ages. */
const useMinutes = (): void => {
  const [, passed] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const timer = setInterval(passed, MINUTE_MS);
    return () => clearInterval(timer);
  }, []);
};

export function Needs() {
  const places = usePlaces();
  const hasComputers = paired(useComputers((s) => s.list)).length > 0;
  const seen = useSeen();
  const needs = shownIn(seen);
  const count = useCount();
  const fresh = useLive((s) => s.fresh);
  useMinutes();
  useEffect(() => void refreshNeeds(), []);
  const waits = needs.map((s) => `${s.hubId}/${waitingFor(s, undefined).key}`).join("\n");
  useEffect(() => {
    const still = new Set(waits.split("\n"));
    useSawAsking.setState((saw) => Object.fromEntries(Object.entries(saw).filter(([at]) => still.has(at))), true);
  }, [waits]);
  const isKnown = places.every((p) => fresh[p.id]?.needs === "read");
  const isNothing = needs.every((s) => s.snoozed);
  return (
    <main className="screen">
      <Pull refresh={refreshNeeds} />
      <Title
        note={count > 0 ? `${count} waiting` : undefined}
        action={<IconButton icon="settings" label="Settings" onPress={() => push({ page: "settings" })} />}
      >
        Needs you
      </Title>
      {places.map((p) => (
        <Unknown key={p.id} place={p} isNone={!needs.some((s) => s.hubId === p.id)} />
      ))}
      {isNothing && !hasComputers && <NoComputer title="What needs you shows here" />}
      {isNothing && hasComputers && isKnown && <Empty title="Nothing needs you">When a session or your boss needs an answer, it shows here.</Empty>}
      {groupsOf(needs, Date.now(), asideIn(seen)).map((g) => (
        <OfOneKind key={g.id} group={g} places={places} seen={seen} />
      ))}
    </main>
  );
}

/** Things of one kind, or the older, put off or set aside ones, which open
 *  when pressed. */
function OfOneKind({ group: { id, label, rows, folded }, places, seen }: { group: Group; places: readonly Place[]; seen: ReturnType<typeof asSeen> }) {
  const isOpen = useOpened((s) => s[id]) ?? !folded;
  const fresh = useLive((s) => s.fresh);
  const title = (
    <>
      {label} <span className="how-many">{rows.length}</span>
    </>
  );
  return (
    <section className="group">
      {folded ? (
        <h2>
          <button type="button" className="heading fold" aria-expanded={isOpen} onClick={() => useOpened.setState({ [id]: !isOpen })}>
            <span>{title}</span>
            <Icon name="next" size={18} />
          </button>
        </h2>
      ) : (
        <h2 className="heading">{title}</h2>
      )}
      {isOpen &&
        rows.map((s) => {
          const Shows = id === "aside" ? AsideCard : Card;
          return (
            <Shows
              key={s.key}
              waiting={waitingFor(s, seen[s.hubId]?.sessions)}
              computer={places.find((p) => p.id === s.hubId)!}
              now={fresh[s.hubId]?.needs === "read"}
            />
          );
        })}
    </section>
  );
}

/** Why what waits on the person in a place may not be all of it. */
function Unknown({ place, isNone }: { place: Place; isNone: boolean }) {
  const wasRead = useLive((s) => !!s.desks[place.id]?.floor);
  const { needs } = useLive((s) => s.fresh[place.id]) ?? STALE;
  const name = useNameOf(place);
  if (!isReached(place))
    return (
      <section className="group">
        <PlaceLine place={place} />
        <PlaceTrouble place={place} />
        {isNone && <p className="muted note">{wasRead ? "Nothing waited on you there when it was last seen." : "This phone hasn’t read what waits on you there yet."}</p>}
      </section>
    );
  if (needs === "read") return null;
  if (needs === "unread") return isNone ? <p className="muted note">Getting what waits on you on {name}…</p> : null;
  return (
    <section className="card trouble" role="status">
      <p>What waits on you on {name} couldn’t be read.</p>
      <Button onPress={() => void refreshNeeds()}>Try again</Button>
    </section>
  );
}

/** Has VoiceOver go on from the card beside `card` as that goes, when it was
 *  on it or the person `answered` it there: not from whichever button is
 *  next, which answers something else. */
const useGoesOn = (card: RefObject<HTMLElement | null>, answered: RefObject<boolean>): void =>
  useLayoutEffect(() => {
    const own = card.current!;
    const page = own.closest("main");
    return () => {
      const [isOn, cards] = [own.contains(document.activeElement), [...(page?.querySelectorAll<HTMLElement>(".need") ?? [])]];
      const at = cards.indexOf(own);
      queueMicrotask(() => {
        if (!page?.isConnected || !(isOn || (answered.current && document.activeElement === document.body))) return;
        const beside = [...cards.slice(at + 1), ...cards.slice(0, at).reverse()].find((c) => c.isConnected);
        goOnFrom(beside ?? page.querySelector("h1"));
      });
    };
  }, [card, answered]);

/** What `waiting` is, in short: its kind and since when, its title and what
 *  else is said of it, and, unless `asker` is off, who asks, where. */
function About({ waiting, place, when, asker = true, children }: { waiting: Waiting; place: Place; when: string; asker?: boolean; children?: ReactNode }) {
  const name = useNameOf(place);
  return (
    <>
      <span className="need-top">
        <span className="tag" data-tone={toneOf(waiting)}>
          {kindOf(waiting)}
        </span>
        <time>{when}</time>
      </span>
      <b>{titleOf(waiting)}</b>
      {children}
      {asker && (
        <span className="who">
          <Mark name={askedBy(waiting)} engine={waiting.from === "floor" ? waiting.need.who.engine : null} small />
          <span className="muted">
            {askedBy(waiting)} · {name}
          </span>
        </span>
      )}
    </>
  );
}

interface CardProps {
  waiting: Waiting;
  computer: Place;
  /** Whether it is so now, not when last heard. */
  now: boolean;
}

const Problem = ({ why }: { why: string }) => (
  <p className="problem" role="alert">
    {why}
  </p>
);

/** What the person set aside as not needed, on any device: listed again
 *  from here. */
function AsideCard({ waiting, computer: place, now }: CardProps) {
  const id = waiting.shown.need!.id;
  const at = `aside/${id}`;
  const how = useLive((s) => s.answers[`${place.id}/${at}`]);
  const card = useRef<HTMLElement>(null);
  const answered = useRef(false);
  useGoesOn(card, answered);
  const undo = () => {
    answered.current = true;
    void putBack(place.id, at, id);
  };
  return (
    <section ref={card} className={now ? "card need" : "card need past"} aria-label={titleOf(waiting)}>
      <div className="need-open">
        <About waiting={waiting} place={place} when={since(waiting.since)} />
      </div>
      {how?.state === "failed" && <Problem why={how.why} />}
      <Still className="need-answers" asks={askedOf(waiting)}>
        {isWorkspace(place) ? (
          <TakesComputer inline>Undo this in Desk on your computer.</TakesComputer>
        ) : (
          <Button busy={how?.state === "sending"} disabled={!isReached(place)} onPress={undo}>
            Undo
          </Button>
        )}
      </Still>
    </section>
  );
}

/** One thing waiting on the person: its body opens it on its own page, and
 *  under it its answers, each given in one tap. What a card can't show
 *  whole is read there first. `alone`, no heading says that it was put
 *  off; `inSession`, it stands over the conversation it was asked in. */
export function Card({ waiting, computer: place, now, alone = false, inSession = false }: CardProps & { alone?: boolean; inSession?: boolean }) {
  const key = waiting.key;
  const how = useLive((s) => s.answers[`${place.id}/${key}`]);
  const card = useRef<HTMLElement>(null);
  const answered = useRef(false);
  useGoesOn(card, answered);
  const asks = askedOf(waiting);
  const at = `${place.id}/${key}`;
  const saw = useSawAsking((s) => s[at]);
  useEffect(() => {
    if (saw === undefined) useSawAsking.setState({ [at]: asks });
  }, [saw, at, asks]);
  const open = () => push({ page: "need", computer: waiting.computer, key });
  const giving: Giving = { busy: how?.state === "sending", away: !isReached(place), settle: () => void (answered.current = true) };
  const from = waiting.from === "floor" ? cameFrom(waiting.need) : null;
  const whole = waiting.from === "list" || shownWhole(waiting.need, waiting.command);
  const putOff = putOffBy(waiting);
  const replies = waiting.from === "floor" ? repliesTo(waiting.need) : null;
  const isAskedHere = inSession && !!replies && !isWorkspace(place);
  const back = putOff?.snoozedUntil && backAt(putOff.snoozedUntil);
  const age = back ? `Back ${back}` : since(waiting.since);
  const words = wordsOf(waiting, waiting.from === "floor" && waiting.command ? [waiting.command] : []);
  return (
    <section ref={card} className={now ? "card need" : "card need past"} aria-label={titleOf(waiting)}>
      <button type="button" className="need-open" onClick={open}>
        <About waiting={waiting} place={place} asker={!inSession} when={putOff && alone ? ["Snoozed", back && `back ${back}`].filter(Boolean).join(" · ") : age}>
          {words && <span className="own-words">{words}</span>}
          {waiting.from === "floor" && waiting.command && <code className={whole ? "command short" : "command one-line"}>{waiting.command}</code>}
          {waiting.from === "floor" && waiting.need.request?.cwd && <span className="muted">In {waiting.need.request.cwd}</span>}
          {waiting.from === "floor" && waiting.need.why && <span className="muted">{waiting.need.why}</span>}
          {!isAskedHere && waiting.from === "floor" && !!waiting.need.options?.length && (
            <span className="muted">
              Its options: {waiting.need.options.join(" · ")}
            </span>
          )}
          {from && <span className="muted">From {from}</span>}
        </About>
      </button>
      {how?.state === "failed" && <Problem why={how.why} />}
      {saw !== undefined && saw !== asks && <p role="alert">This changed since you first saw it.</p>}
      <Still className="need-answers" asks={asks}>
        {isWorkspace(place) ? (
          <TakesComputer inline>{ANSWERED_THERE}</TakesComputer>
        ) : putOff ? (
          <Wake computer={place} item={putOff} at={key} giving={giving} />
        ) : waiting.from === "list" ? (
          <ItemAnswers computer={place} item={waiting.item} at={key} how={how} brief giving={giving} />
        ) : replies && !inSession ? (
          <>
            <Button kind="main" onPress={open}>
              Answer it
            </Button>
            <NotNeeded computer={place} waiting={waiting} at={key} giving={giving} inline />
          </>
        ) : whole ? (
          <>
            <FloorAnswers computer={place} need={waiting.need} command={waiting.command} at={key} how={how} giving={giving} inline />
            <NotNeeded computer={place} waiting={waiting} at={key} giving={giving} inline />
          </>
        ) : (
          <Button onPress={open}>Read it first</Button>
        )}
        {isAskedHere && "ask" in replies && mayRunOn(place) && <Button onPress={open}>Answer in your own words</Button>}
      </Still>
    </section>
  );
}
