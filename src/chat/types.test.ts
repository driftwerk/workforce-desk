import { describe, expect, it } from "vitest";
import { hubShown, sender, type HubAccount } from "./types";

describe("who sent something, as a pop-up names them", () => {
  const local = { id: "local", label: "This Mac", local: true } as HubAccount;
  const dw = { id: "dw", label: "DW", local: false } as HubAccount;

  it("names the hub only of an agent elsewhere, while you have more than one", () => {
    expect([hubShown([local, dw], "dw"), hubShown([local, dw], "local"), hubShown([dw], "dw"), hubShown([local, dw], "gone")]).toEqual(["DW", undefined, undefined, undefined]);
    expect([sender("Ada", "DW"), sender("Ada")]).toEqual(["Ada · DW", "Ada"]);
    const machine = { id: "m", label: "Studio", local: false, machine: "studio" } as HubAccount;
    expect([hubShown([dw, machine], "dw"), hubShown([dw, machine], "m")]).toEqual([undefined, undefined]);
  });
});
