import { describe, expect, it } from "vitest";
import { trusted, trustWords } from "./batch";

const robin = { id: "robin", name: "Robin" };

describe("trusting an agent for the day", () => {
  it("names the agent and its action, uncounted, in the tick box that trusts it", () => {
    expect(trustWords({ agent: robin, action: { one: "explain a bank transaction", many: "explain {n} bank transactions", service: "FreeAgent" } })).toBe(
      "Don’t ask again today when Robin wants to explain bank transactions in FreeAgent",
    );
    expect(trustWords({ agent: robin, action: { one: "move a card", many: "move {n} cards to Done", service: "" } })).toBe("Don’t ask again today when Robin wants to move cards to Done");
    expect(trustWords({ agent: robin, action: { one: "change an explanation", many: "change {n} bank transactions’ explanations", service: "FreeAgent" } })).toBe(
      "Don’t ask again today when Robin wants to change bank transactions’ explanations in FreeAgent",
    );
  });

  it("is trusted only until the trust lapses", () => {
    const now = Date.parse("2026-12-22T12:00:00Z");
    expect(trusted({ trusted_until: "2026-12-23T00:00:00Z" }, now)).toBe(true);
    expect(trusted({ trusted_until: "2026-12-22T12:00:00Z" }, now)).toBe(false);
    expect(trusted({ trusted_until: null }, now)).toBe(false);
  });
});
