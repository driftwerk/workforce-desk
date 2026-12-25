import { describe, expect, it } from "vitest";
import { appearanceOf, themeOf } from "./appearance";

const look = (background: string, over = {}) => ({ background, signal: "#C6F24E", overrides: {}, ...over });
const given = (over = {}) => ({ chosen: null, night: look("#111210"), day: look("#F7F7F2"), ...over });

describe("how Desk looks", () => {
  it("follows the phone where Desk follows its system", () => {
    const a = appearanceOf(given())!;
    expect([themeOf(a, true).dark, themeOf(a, false).dark]).toEqual([true, false]);
  });

  it("is the theme chosen there, whatever the phone is", () => {
    const a = appearanceOf(given({ chosen: look("#102030", { text: "#FFFFFF", overrides: { muted: "#55584F", shadow: "#00000059" } }) }))!;
    const { colors } = themeOf(a, false);
    expect([colors.bg, colors.text, colors.muted, colors.shadow]).toEqual(["#102030", "#FFFFFF", "#55584F", "#00000059"]);
  });

  it("takes only colours, by names Desk knows", () => {
    const overrides = { muted: "url(https://example.com)", novel: "#112233", constructor: "#112233", faint: "#112233" };
    expect(appearanceOf(given({ chosen: look("#102030", { text: "red", overrides }) }))!.chosen).toEqual(look("#102030", { overrides: { faint: "#112233" } }));
  });

  it("is none when it can’t be used", () =>
    expect([null, {}, "night", given({ day: look("white") })].map(appearanceOf)).toEqual([null, null, null, null]));

  it("follows the system when only the chosen one can’t be used", () => expect(appearanceOf(given({ chosen: look("blue") }))!.chosen).toBeNull());
});
