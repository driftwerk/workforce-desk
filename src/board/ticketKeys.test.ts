import { describe, expect, it } from "vitest";
import { linkProse, linkTicketKeys } from "./ticketKeys";

const ID = "0f3c2a9e-1b2c-4d5e-8f90-123456789abc";
const known = (key: string) => (key === "PLT-2554" ? ID : undefined);
const link = `[PLT-2554](desk://ticket/${ID})`;

describe("ticket keys in a comment", () => {
  it("links a key of a ticket here, and leaves one that isn't", () => {
    expect(linkTicketKeys("Left: the admin page PLT-2554 and PLT-9999.", known)).toBe(`Left: the admin page ${link} and PLT-9999.`);
  });
  it("leaves keys in code, links, addresses and longer words alone", () => {
    const md = [
      "`PLT-2554` and [see PLT-2554](https://x.test/browse/PLT-2554) and <https://x.test/PLT-2554>",
      "https://site.test/browse/PLT-2554 xPLT-2554 PLT-25540 PLT-2554-b #PLT-2554",
      "```",
      "PLT-2554",
      "```",
      "    PLT-2554 in indented code",
    ].join("\n");
    expect(linkTicketKeys(md, known)).toBe(md);
  });
  it("leaves a GitHub key alone: owner/repo#12 is no project key, lowercase or not", () => {
    const md = "See acme/web#12 and ACME/web#12 and web-3#4 and acme/web-3#4.";
    expect(linkTicketKeys(md, (key) => (/#/.test(key) ? ID : undefined))).toBe(md);
  });
  it("links a key in a list item and around punctuation", () => {
    expect(linkTicketKeys("- PLT-2554, then (PLT-2554)", known)).toBe(`- ${link}, then (${link})`);
  });
  it("keeps going after a fence closes", () => {
    expect(linkTicketKeys("~~~\nPLT-2554\n~~~\nPLT-2554", known)).toBe(`~~~\nPLT-2554\n~~~\n${link}`);
  });

  it("leaves reference links whole", () => {
    const md = ["See [PLT-2554] for it.", "", `[PLT-2554]: https://x.test/browse/PLT-2554 "PLT-2554"`].join("\n");
    expect(linkTicketKeys(md, known)).toBe(md);
  });
  it("links a key in emphasis, and leaves HTML tags alone", () => {
    expect(linkTicketKeys("_PLT-2554_ and *PLT-2554*", known)).toBe(`_${link}_ and *${link}*`);
    expect(linkTicketKeys(`<abbr title="PLT-2554">x</abbr>`, known)).toBe(`<abbr title="PLT-2554">x</abbr>`);
  });
  it("links a key in brackets that are no reference link", () => {
    expect(linkTicketKeys("[PLT-2554] Fixed", known)).toBe(`[${link}] Fixed`);
  });
  it("leaves code alone in a quote, in a list's item and over two lines", () => {
    for (const md of [
      "> ```\n> PLT-2554\n> ```",
      "- ```sh\n  PLT-2554\n  ```",
      "1. Run it:\n      ```sh\n      PLT-2554\n  - PLT-2554\n      ```",
      "Run `git log\nPLT-2554 now` first",
      "~~~~\n~~~\nPLT-2554\n~~~~",
    ])
      expect(linkTicketKeys(md, known)).toBe(md);
    expect(linkTicketKeys("> ```\n> PLT-2554\n> ```\n> PLT-2554", known)).toBe(`> \`\`\`\n> PLT-2554\n> \`\`\`\n> ${link}`);
    expect(linkTicketKeys("```one line``` PLT-2554\n\nPLT-2554", known)).toBe(`\`\`\`one line\`\`\` ${link}\n\n${link}`);
  });
  it("leaves directives, HTML blocks, file names and links that hold brackets alone", () => {
    for (const md of [
      '::item{title="PLT-2554"}',
      ":status[PLT-2554]{tone=info}",
      "<details>\nPLT-2554\n</details>",
      "[[PLT-2554] the page](https://x.test/a_(PLT-2554))",
      "PLT-2554.md and me@PLT-2554",
    ])
      expect(linkTicketKeys(md, known)).toBe(md);
  });
  it("reads past a line that only starts with a tag, and to the end of a block of HTML", () => {
    expect(linkTicketKeys("<b>Steps</b>\n```sh\nPLT-2554\n\nPLT-2554\n```\n\nPLT-2554", known)).toBe(`<b>Steps</b>\n\`\`\`sh\nPLT-2554\n\nPLT-2554\n\`\`\`\n\n${link}`);
    expect(linkTicketKeys("Steps:\n<b>\n```\nPLT-2554\n\nPLT-2554\n```", known)).toBe("Steps:\n<b>\n```\nPLT-2554\n\nPLT-2554\n```");
    expect(linkTicketKeys("<b>Now</b> PLT-2554", known)).toBe(`<b>Now</b> ${link}`);
    expect(linkTicketKeys("<pre>\nPLT-2554\n\nPLT-2554\n</pre>\nPLT-2554", known)).toBe(`<pre>\nPLT-2554\n\nPLT-2554\n</pre>\n${link}`);
    expect(linkTicketKeys("<!-- PLT-2554\n\nPLT-2554 -->\nPLT-2554", known)).toBe(`<!-- PLT-2554\n\nPLT-2554 -->\n${link}`);
  });
  it("leaves a key its link would garble: after a backslash or an exclamation mark, or in a reference's title", () => {
    for (const md of ["C:\\work\\PLT-2554", "Done!PLT-2554 ok", "[ref]: https://x.test\n(PLT-2554)"]) expect(linkTicketKeys(md, known)).toBe(md);
  });
  it("leaves the unfinished end of words still arriving as it is", () => {
    const arriving = (md: string) => linkProse(md, (prose) => prose.replace(/PLT-\d+/g, "#"), () => 0);
    expect(arriving("PLT-1 then PLT-2")).toBe("# then PLT-2");
    expect(arriving("PLT-1 then PLT-2 ")).toBe("# then # ");
    expect(arriving("PLT-1 and `git log PLT-2 ")).toBe("# and `git log PLT-2 ");
    expect(arriving("PLT-1 and [see PLT-2 there](https://x")).toBe("# and [see PLT-2 there](https://x");
    expect(arriving("PLT-1 and `curl https://x.test PLT-2 ")).toBe("# and `curl https://x.test PLT-2 ");
    expect(arriving("PLT-1 and [the PLT-2 page]")).toBe("# and [the PLT-2 page]");
    expect(arriving("PLT-1 and [the PLT-2 page] ")).toBe("# and [the # page] ");
    expect(arriving("PLT-1\n\nPLT-2")).toBe("#\n\nPLT-2");
  });
  it("reads a long hostile line in linear time", () => {
    for (const run of ["[", "![", "[[", "[a", "<", "<a", "`", ":a", ":a[", "> ", "- ", "x", "[a](", "[]", "PLT-1 "]) {
      const line = run.repeat(Math.ceil(100_000 / run.length));
      const start = performance.now();
      linkTicketKeys(line, known);
      linkProse(`${line} `, (prose) => prose, () => 0);
      linkProse(`${line}]) `, (prose) => prose, () => 0);
      expect(performance.now() - start).toBeLessThan(500);
    }
  });
});
