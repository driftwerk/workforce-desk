import { describe, expect, it } from "vitest";
import { FEATURES } from "../chat/types";
import { listsArchived } from "./oldChannels";

describe("whether a boss's hub lists its archived work channels", () => {
  it.each([
    ["one that still runs channels", [FEATURES.workChannels], true],
    ["one that retired them", [FEATURES.workChannels, FEATURES.threadsAreHelpers], false],
  ])("from %s: %s", (_, features, lists) => expect(listsArchived(new Set(features))).toBe(lists));
});
