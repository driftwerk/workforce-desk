import { describe, expect, it } from "vitest";
import { FEATURES } from "../chat/types";
import { endedOf } from "./oldChannels";

describe("which of a boss's ended work channels its hub lists", () => {
  it.each([
    ["one that still runs channels", [FEATURES.workChannels], "archived"],
    ["one that retired them", [FEATURES.workChannels, FEATURES.threadsAreHelpers], null],
    ["one that retired them and lists the retired ones", [FEATURES.workChannels, FEATURES.threadsAreHelpers, FEATURES.retiredChannels], "retired"],
  ])("from %s: %s", (_, features, ended) => expect(endedOf(new Set(features))).toBe(ended));
});
