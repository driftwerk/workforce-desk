import { useEffect, useState } from "react";
import { create } from "zustand";
import type { Need } from "../../src/hub/types";
import { keyOf } from "./keys";
import { readNeeds, useLive } from "./live";
import type { TalkView } from "./native";
import { isWorkspace, placeOf } from "./places";
import { waitingOn, type Waiting } from "./waiting";

interface Approvals {
  /** What the person can answer here. */
  cards: Waiting[];
  /** Nothing is left to answer, though the agent hasn't gone on yet: nobody
   *  tells the spoken conversation of an answer. */
  isAnswered: boolean;
  /** What waits on the list of the computer, but was put off there. */
  putOff: Need[];
  /** It is known whether there is a card. */
  isRead: boolean;
}

/** The approvals that were on the list, for whoever shows them next. */
const useListed = create<{ asked: string | null }>(() => ({ asked: null }));

/** How the approvals stand that `view` says its agent waits for. */
export const useApprovals = (view: TalkView | null): Approvals => {
  const words = view?.asks.filter((a) => a.what === "approval").map((a) => a.words) ?? [];
  const asked = view && words.length > 0 ? JSON.stringify([keyOf(view.place, view.agent), ...words]) : null;
  const desk = useLive((s) => (view ? s.desks[view.place] : undefined));
  const place = view && placeOf(view.place);
  const isHere = !!asked && !!place && !isWorkspace(place);
  const needs = isHere ? (desk?.floor?.needs ?? []).filter(({ kind, who }) => kind === "approval" && who.kind === "agent" && who.id === view.agent) : [];
  const cards = isHere ? waitingOn(place.id, desk).filter((w) => w.from === "floor" && needs.some((n) => n.id === w.need.id)) : [];
  const putOff = needs.filter((n) => !cards.some((w) => w.from === "floor" && w.need.id === n.id));
  const isListed = needs.length > 0;
  const listed = useListed((s) => s.asked);
  const [read, setRead] = useState<string | null>(null);
  const at = isHere ? place.id : null;
  useEffect(() => {
    if (!asked || isListed) useListed.setState({ asked });
  }, [asked, isListed]);
  useEffect(() => {
    if (!at) return;
    let isOver = false;
    void readNeeds(at).finally(() => {
      if (!isOver) setRead(asked);
    });
    return () => {
      isOver = true;
      setRead(null);
    };
  }, [at, asked]);
  return { cards, isAnswered: isHere && listed === asked && !isListed, putOff, isRead: !isHere || read === asked };
};
