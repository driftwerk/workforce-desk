import { describe, expect, it } from "vitest";
import { clip, CUT, graphemes } from "../ui/graphemes";
import { bare, firstSummary, namedSummary, SHORT_MAX, summaryOf } from "./summary";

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

  it("keeps words that only look like an opening", () => {
    expect(short("update the pricing page")).toBe("Update the pricing page");
    expect(short("status page is down")).toBe("Status page is down");
    expect(short("notes app crashes on start")).toBe("Notes app crashes on start");
    expect(short("Today's standup moved")).toBe("Today's standup moved");
    expect(short("today the cache is cold")).toBe("Today the cache is cold");
    expect(short("5 marketing emails bounced")).toBe("5 marketing emails bounced");
    expect(short("3 decks to review")).toBe("3 decks to review");
    expect(short("4.20 release is broken")).toBe("4.20 release is broken");
    expect(short("12:30 meeting moved")).toBe("12:30 meeting moved");
    expect(short("#720 needs a review")).toBe("#720 needs a review");
    expect(short("Well-known endpoint 404s")).toBe("Well-known endpoint 404s");
    expect(short("so many tests fail")).toBe("So many tests fail");
    expect(short("Hi Desk")).toBe("Hi Desk");
  });

  it("drops an opening's stamp where a mark ends it", () => {
    expect(short("Update: the deploy is done")).toBe("The deploy is done");
    expect(short("Status update 09:30 about the weekly digest")).toBe("The weekly digest");
    expect(short("26 Dec 14:02 — checked the build box disk")).toBe("Checked the build box disk");
    expect(short("14:02 - retried the restore")).toBe("Retried the restore");
    expect(short("fyi the build is red")).toBe("The build is red");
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
  it("keeps a given name whole, its short line cut at a word", () => {
    const long = "Ask the vendor about SSO and whether the SAML metadata can be rotated without downtime";
    expect(namedSummary(long)).toEqual({ short: "Ask the vendor about SSO and whether the SAML…", full: long });
    expect(namedSummary("Move the nightly export to the new storage bucket, and check it").short).toBe("Move the nightly export to the new storage…");
    expect(namedSummary("Ask the vendor about SSO and whether the SAMLs can rotate").short).toBe("Ask the vendor about SSO and whether the SAMLs…");
    expect(namedSummary("x".repeat(60)).short).toBe(`${"x".repeat(SHORT_MAX - 1)}…`);
    expect(namedSummary("Larkspur PRs")).toEqual({ short: "Larkspur PRs", full: "Larkspur PRs" });
  });

  it("cuts a name inside its words where a word's end would leave too little of it", () => {
    const url = "Fix https://example.com/very/long/path/to/the/report/that/fails";
    expect(namedSummary(url).short).toBe(`${url.slice(0, SHORT_MAX - 1)}${CUT}`);
    const cjk = `Deploy the ${"新しいストレージへの夜間エクスポート".repeat(3)}`;
    expect(namedSummary(cjk).short).toBe(`${Array.from(cjk).slice(0, SHORT_MAX - 1).join("")}${CUT}`);
    const rockets = `Ship it ${"🚀".repeat(60)}`;
    expect(namedSummary(rockets).short).toBe(`Ship it ${"🚀".repeat(SHORT_MAX - 9)}${CUT}`);
  });

  it("never splits a character it cuts at", () => {
    const coders = namedSummary(`Pairing ${"👩🏽‍💻".repeat(60)}`).short;
    expect(graphemes(coders)).toEqual(["P", "a", "i", "r", "i", "n", "g", " ", ...Array(SHORT_MAX - 9).fill("👩🏽‍💻"), CUT]);
    expect(clip("🇬🇧".repeat(10), 5, { fit: true })).toBe(`${"🇬🇧".repeat(4)}${CUT}`);
    expect(clip("🇬🇧".repeat(5), 5, { fit: true })).toBe("🇬🇧".repeat(5));
  });

  it("keeps a name of exactly the most characters whole, and cuts one past it", () => {
    const most = `${"word ".repeat(9)}abc`;
    expect(graphemes(most)).toHaveLength(SHORT_MAX);
    expect(namedSummary(most).short).toBe(most);
    expect(namedSummary(`${most}d`).short).toBe(`${"word ".repeat(9).trimEnd()}${CUT}`);
  });

  it("cuts at a word's end only where that keeps half the short line", () => {
    const token = "x".repeat(40);
    expect(namedSummary(`${"word ".repeat(4)}abc ${token}`).short).toBe(`${`${"word ".repeat(4)}abc ${token}`.slice(0, SHORT_MAX - 1)}${CUT}`);
    expect(namedSummary(`${"word ".repeat(4)}abcd ${token}`).short).toBe(`${"word ".repeat(4)}abcd${CUT}`);
  });

  it("names nothing by an empty or blank name", () => {
    expect(namedSummary("")).toEqual({ short: "", full: "" });
    expect(namedSummary(" \n\t ")).toEqual({ short: "", full: "" });
  });

  it("is said bare of the mark it was cut at", () => {
    expect(bare(namedSummary("Move the nightly export to the new storage bucket, and check it").short)).toBe("Move the nightly export to the new storage");
    expect(bare("Larkspur PRs")).toBe("Larkspur PRs");
  });

  it("reads the first words that say something", () => {
    expect(firstSummary([null, "#ok", "the retry posts twice"])?.short).toBe("The retry posts twice");
    expect(firstSummary([undefined, ""])).toBeNull();
  });
});
