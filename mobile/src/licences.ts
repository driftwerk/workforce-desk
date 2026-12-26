/** A licence's words, and what is under it. */
export interface Licence {
  of: string[];
  /** Its short name, as its makers give it. */
  licence: string;
  text: string;
}

export type LicencesOf = "desk" | "speech" | "onnxruntime" | "crates" | "packages" | "models";

interface Kept {
  title: string;
  about: string;
  /** Fetched from the app itself when it's opened: they are long. */
  load: () => Promise<Licence[]>;
}

/** Written by scripts/licences.mjs, but for Desk's own. */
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
    about: "Microsoft’s notices for the parts of it",
    load: () => import("../licences/onnxruntime.json").then((m) => m.default),
  },
  crates: {
    title: "The app’s libraries",
    about: "Written in Rust, with Rust’s own",
    load: () => Promise.all([import("../licences/rust.json"), import("../licences/crates.json")]).then((all) => all.flatMap((m) => m.default)),
  },
  packages: {
    title: "The pages’ libraries and fonts",
    about: "What the screens are made with",
    load: () => import("../licences/packages.json").then((m) => m.default),
  },
  models: {
    title: "The speech models",
    about: "The full MIT and Apache 2.0 licences",
    load: () => import("../licences/models.json").then((m) => m.default),
  },
};
