import { describe, expect, it } from "vitest";
import { firstSummary, namedSummary, SHORT_MAX, summaryOf } from "./summary";

const short = (text: string) => summaryOf(text)?.short;

describe("summaryOf", () => {
  it("drops a working note's date and time opening", () => {
    expect(short("Working note, 27 December, about 09:40: the nightly build is slow because the cache key moved")).toBe("The nightly build is slow because the cache…");
    expect(short("Working note, 27 December, about the invoice export rounding")).toBe("The invoice export rounding");
    expect(short("Working note 2026-12-27 14:02 — retry wraps the send")).toBe("Retry wraps the send");
  });

  it("drops tags, greetings and polite openings", () => {
    expect(short("#ok I looked at the flaky checkout test and it is the clock")).toBe("I looked at the flaky checkout test…");
    expect(short("#ok so rotate the signing key tonight?")).toBe("Rotate the signing key tonight?");
    expect(short("well, so the backup restore is slow")).toBe("The backup restore is slow");
    expect(short("hey desk, can you rotate the signing key tonight?")).toBe("Rotate the signing key tonight?");
    expect(short("Hi! please check the larkspur PRs")).toBe("Check the larkspur PRs");
    expect(short("ok so why is the nightly so slow")).toBe("Why is the nightly so slow");
  });

  it("leaves out quotes, code and markdown", () => {
    expect(short("> earlier words\n```\ncode\n```\n**Deploy** the [docs preview](https://x)")).toBe("Deploy the docs preview");
    expect(short("“Invoice export” came out US format")).toBe("Invoice export came out US format");
  });

  it("keeps the gist of the first sentence in a few words, cut where it carries meaning", () => {
    const s = summaryOf("The migration locks the orders table for about forty seconds. OK to run it at 18:00?")!;
    expect(s.short).toBe("The migration locks the orders table…");
    expect(s.full).toBe("The migration locks the orders table for about forty seconds. OK to run it at 18:00?");
    expect(short("Check the Larkspur PRs and merge whatever is green")).toBe("Check the Larkspur PRs and merge whatever…");
  });

  it("is never longer than its limit, even for one long word", () => {
    expect(short("a".repeat(200))!.length).toBeLessThanOrEqual(SHORT_MAX);
    expect(short("Ask the vendor about SSO and whether the SAML metadata can be rotated")!.length).toBeLessThanOrEqual(SHORT_MAX);
  });

  it("has nothing to say of words that aren't there", () => {
    expect(summaryOf("")).toBeNull();
    expect(summaryOf(null)).toBeNull();
    expect(summaryOf("#ok")).toBeNull();
    expect(summaryOf("> only a quote")).toBeNull();
    expect(summaryOf("Working note, 27 December, about 09:40:")).toBeNull();
  });

  it("gives the same line for the same words", () => {
    const text = "hey, the date column came out US format again";
    expect(summaryOf(text)).toBe(summaryOf(text));
    expect(summaryOf(text)!.short).toBe("The date column came out US format again");
  });
});

describe("namedSummary and firstSummary", () => {
  it("keeps a given name whole, its short line cut", () => {
    const long = "Ask the vendor about SSO and whether the SAML metadata can be rotated without downtime";
    expect(namedSummary(long).full).toBe(long);
    expect(namedSummary(long).short.length).toBe(SHORT_MAX);
    expect(namedSummary("Larkspur PRs")).toEqual({ short: "Larkspur PRs", full: "Larkspur PRs" });
  });

  it("reads the first words that say something", () => {
    expect(firstSummary([null, "#ok", "the retry posts twice"])?.short).toBe("The retry posts twice");
    expect(firstSummary([undefined, ""])).toBeNull();
  });
});
