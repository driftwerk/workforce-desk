import { create } from "zustand";

/** The usual face's key, beside agents' own faces' (their agent keys). */
export const USUAL = "";

/** What's known of a face's model: each choice made (choosing the same file
 *  again still counts), who made it, and why it couldn't be shown, if it
 *  couldn't. */
export interface Known {
  chosen: number;
  terms: string | null;
  failure: string | null;
}

const UNKNOWN: Known = { chosen: 0, terms: null, failure: null };

/** What's known of each face's model, by face. */
export const useFaceStore = create<{ faces: Readonly<Record<string, Known>> }>(() => ({ faces: {} }));

export const knownOf = (faces: Readonly<Record<string, Known>>, face: string): Known => faces[face] ?? UNKNOWN;

/** This run of the page, so a face's choices are told apart from those of
 *  a run before a reload. */
const RUN = Date.now().toString(36);

/** Which choice of `face`'s model `chosen` is, across reloads. */
export const choiceId = (chosen: number): string => `${RUN}.${chosen}`;

/** How a face's model went on screen, for a choice of it. */
export type Report = { face: string; id: string } & ({ terms: string } | { failure: string });

const known = (face: string, next: (k: Known) => Partial<Known>): void =>
  useFaceStore.setState((s) => {
    const was = knownOf(s.faces, face);
    return { faces: { ...s.faces, [face]: { ...was, ...next(was) } } };
  });

/** `face` was chosen: what was known of its last model goes. */
export const faceChosen = (face: string): void => known(face, (k) => ({ chosen: k.chosen + 1, terms: null, failure: null }));

/** How `face`'s model went on screen; a report on an earlier choice is
 *  old news. */
export const faceShown = (r: Report): void => {
  if (r.id !== choiceId(knownOf(useFaceStore.getState().faces, r.face).chosen)) return;
  known(r.face, () => ("terms" in r ? { terms: r.terms, failure: null } : { failure: r.failure }));
};

/** Models that couldn't be shown are tried again. */
export const retryFaces = (): void =>
  useFaceStore.setState((s) => ({ faces: Object.fromEntries(Object.entries(s.faces).map(([face, k]) => [face, { ...k, failure: null }])) }));
