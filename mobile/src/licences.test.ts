import { describe, expect, it } from "vitest";
import { LICENCES, type LicencesOf } from "./licences";

const all = async (of: LicencesOf) => {
  const licences = await LICENCES[of].load();
  return { names: licences.flatMap((l) => l.of.map((name) => name.split(" ")[0])), texts: licences.map((l) => l.text).join("\n") };
};

describe("the licences in the app", () => {
  it("each have their words", async () => {
    for (const { load } of Object.values(LICENCES)) {
      const licences = await load();
      expect(licences.length).toBeGreaterThan(0);
      expect(licences.filter((l) => l.text.trim() === "")).toEqual([]);
    }
  });

  it("say whose they are where a template was left unfilled", async () => {
    const texts = (await Promise.all(Object.values(LICENCES).map(({ load }) => load()))).flat().map((l) => l.text);
    expect(texts.filter((text) => /<(year|owner|copyright holders?)>/i.test(text) && !/copyright \(c\) \d{4}/i.test(text))).toEqual([]);
  });

  it("are of all that the app has in it", async () => {
    const speech = ["ONNX", "eigen", "hclust-cpp", "json", "kaldi-decoder", "kaldi-native-fbank", "kaldifst", "kissfft", "openfst", "sherpa-onnx", "simple-sentencepiece", "utf8proc"];
    expect((await all("speech")).names.sort()).toEqual(speech);
    expect((await all("onnxruntime")).texts).toContain("protocolbuffers/protobuf");
    expect((await all("crates")).names).toEqual(expect.arrayContaining(["The", "tauri", "ureq", "rustls", "tokio"]));
    expect((await all("packages")).names).toEqual(expect.arrayContaining(["react", "echarts", "@workforce/rich", "@fontsource-variable/figtree"]));
    const models = (await all("models")).texts;
    expect(models).toContain("Permission is hereby granted, free of charge");
    expect(models).toContain("TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION");
    expect((await all("desk")).texts).toContain("PolyForm Shield License");
  });
});
