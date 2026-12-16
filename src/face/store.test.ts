import { beforeEach, expect, it } from "vitest";
import { choiceId, faceChosen, faceShown, knownOf, retryFaces, useFaceStore } from "./store";

const known = (face: string) => knownOf(useFaceStore.getState().faces, face);

beforeEach(() => useFaceStore.setState({ faces: {} }));

it("keeps what's known of each face apart, and forgets it when it's chosen again", () => {
  faceChosen("hub/kai");
  faceShown({ face: "hub/kai", id: choiceId(1), terms: "Kai · by Someone" });
  faceShown({ face: "hub/ada", id: choiceId(0), failure: "That file isn't a VRM model." });
  expect(known("hub/kai")).toEqual({ chosen: 1, terms: "Kai · by Someone", failure: null });
  expect(known("hub/ada")).toEqual({ chosen: 0, terms: null, failure: "That file isn't a VRM model." });
  faceChosen("hub/kai");
  expect(known("hub/kai")).toEqual({ chosen: 2, terms: null, failure: null });
});

it("takes no news of a choice since made again", () => {
  faceChosen("hub/kai");
  faceShown({ face: "hub/kai", id: choiceId(0), failure: "The model can't be read: gone" });
  expect(known("hub/kai").failure).toBeNull();
});

it("tries every model that couldn't be shown again", () => {
  faceShown({ face: "hub/kai", id: choiceId(0), failure: "busy" });
  faceShown({ face: "", id: choiceId(0), failure: "busy" });
  retryFaces();
  expect([known("hub/kai").failure, known("").failure]).toEqual([null, null]);
});
