import { describe, expect, it } from "vitest";
import { done, trusted, trustWords } from "./batch";

describe("an action as the agent does it", () => {
  it("is said in the third person, uncounted, in its service", () => {
    expect(done({ one: "explain a bank transaction", many: "explain {n} bank transactions", service: "FreeAgent" })).toBe("explains bank transactions in FreeAgent");
    expect(done({ one: "copy a page", many: "copy {n} pages", service: "" })).toBe("copies pages");
    expect(done({ one: "fetch a report", many: "fetch {n} reports", service: "Ledger" })).toBe("fetches reports in Ledger");
    expect(done({ one: "add a contact", many: "add {n} contacts", service: "HubSpot" })).toBe("adds contacts in HubSpot");
    expect(done({ one: "change an explanation", many: "change {n} bank transactions’ explanations", service: "FreeAgent" })).toBe(
      "changes bank transactions’ explanations in FreeAgent",
    );
  });

  it("names the agent in the tick box that trusts it for the day", () => {
    expect(trustWords({ agent: { id: "kat", name: "Kat" }, action: { one: "explain a bank transaction", many: "explain {n} bank transactions", service: "FreeAgent" } })).toBe(
      "Don’t ask again today when Kat explains bank transactions in FreeAgent",
    );
  });

  it("is trusted only until the trust lapses", () => {
    const now = Date.parse("2026-12-22T12:00:00Z");
    expect(trusted({ trusted_until: "2026-12-23T00:00:00Z" }, now)).toBe(true);
    expect(trusted({ trusted_until: "2026-12-22T12:00:00Z" }, now)).toBe(false);
    expect(trusted({ trusted_until: null }, now)).toBe(false);
  });
});
