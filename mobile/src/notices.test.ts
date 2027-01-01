import { describe, expect, it } from "vitest";
import { NOTICES, noticesIn } from "./notices";

describe("the notices", () => {
  it("are read in stretches, whatever their lines, with the addresses in them", () => {
    expect(noticesIn("Models it has\n\n- One (https://example.com/a),\n  by Sam. See\n  https://example.com/b.\n\nThat is\nall.\n")).toEqual([
      { kind: "heading", pieces: [{ text: "Models it has", isLink: false }] },
      {
        kind: "item",
        pieces: [
          { text: "One (", isLink: false },
          { text: "https://example.com/a", isLink: true },
          { text: "), by Sam. See ", isLink: false },
          { text: "https://example.com/b", isLink: true },
          { text: ".", isLink: false },
        ],
      },
      { kind: "text", pieces: [{ text: "That is all.", isLink: false }] },
    ]);
  });

  it("name whose work the phone fetches and has in it", () => {
    const all = NOTICES.flatMap((n) => n.pieces.map((p) => p.text)).join("");
    for (const name of ["lexicon-en-us.txt", "Silero VAD", "Parakeet TDT-CTC 110M", "Parakeet TDT 0.6B v3", "Kokoro-82M", "sherpa-onnx", "ONNX Runtime"]) expect(all).toContain(name);
    expect(NOTICES.filter((n) => n.kind === "heading").map((n) => n.pieces[0]!.text)).toEqual(["Models Desk downloads", "The speech library in Desk"]);
  });
});
