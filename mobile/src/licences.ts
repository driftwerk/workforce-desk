/** A licence's words, and what is under it. */
export interface Licence {
  of: string[];
  /** Its short name, as its makers give it. */
  licence: string;
  /** What is true of it that its words don't say. */
  note?: string;
  text: string;
}

export type LicencesOf = "desk" | "speech" | "onnxruntime" | "crates" | "rust" | "packages" | "models";

interface Kept {
  title: string;
  about: string;
  /** Fetched from the app itself when it's opened: they are long. */
  load: () => Promise<Licence[]>;
}

/** The build puts the packages' beside the page (scripts/licence-plugin.mjs);
 *  the others, but for Desk's own, are written by scripts/licences.mjs. */
export const LICENCES: Record<LicencesOf, Kept> = {
  desk: {
    title: "Desk",
    about: "Its own licence",
    load: () => import("../../LICENSE?raw").then(({ default: text }) => [{ of: ["Desk"], licence: "PolyForm Shield 1.0.0", text }]),
  },
  speech: {
    title: "The speech library",
    about: "sherpa-onnx, and what it is built with",
    load: () => import("../licences/speech.json").then((m) => m.default),
  },
  onnxruntime: {
    title: "In ONNX Runtime",
    about: "The notices of all its parts",
    load: () => import("../licences/onnxruntime.json").then((m) => m.default),
  },
  crates: {
    title: "The app’s libraries",
    about: "Written in Rust",
    load: () => import("../licences/crates.json").then((m) => m.default),
  },
  rust: {
    title: "Rust",
    about: "Its standard library, and what is in it",
    load: () => import("../licences/rust.json").then((m) => m.default),
  },
  packages: {
    title: "The pages’ libraries and fonts",
    about: "What the screens are made with",
    load: async () => {
      const res = await fetch("licences/packages.json");
      if (!res.ok) throw new Error(`licences/packages.json: ${res.status}`);
      return (await res.json()) as Licence[];
    },
  },
  models: {
    title: "The speech models",
    about: "The MIT and Apache 2.0 licences; the notices link to CC BY 4.0",
    load: () => import("../licences/models.json").then((m) => m.default),
  },
};
