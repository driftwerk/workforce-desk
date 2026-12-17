import { describe, expect, it } from "vitest";
import { ringing, type AgentAlarm, type Ringing } from "./alarm";
import { chooseScreens, fitsOf, isAlarmWindow, plan, type Screens } from "./window";

const screens: Screens = { screens: ["s0", "s1", "s2"], desk: "s1", active: "s2" };
const alarm = (id: string, own: AgentAlarm, agentKey = "dw/ada"): Ringing =>
  ringing({ [agentKey]: own }, { id, kind: "reminder", agent: "Ada", agentKey, text: "\u{1f514} Reminder: x", alarm: { name: "x" } }, 0)!;

describe("the alarm windows", () => {
  it("shows two agents' alarms set differently in their own spots at once", () => {
    const items = [alarm("a", { position: "top_left", size: "large" }, "dw/ada"), alarm("b", { position: "bottom", size: "compact" }, "dw/bob")];
    const { shown, told } = plan(items, screens, new Map());
    expect(shown).toEqual([
      { label: "alarm-top_left-1", position: "top_left", screen: "s1", width: 480, height: 12 * 2 + 272, overFullScreen: false },
      { label: "alarm-bottom-1", position: "bottom", screen: "s1", width: 360, height: 12 * 2 + 64, overFullScreen: false },
    ]);
    expect([...told.keys()]).toEqual(["alarm-top_left-1", "alarm-bottom-1"]);
  });

  it("stacks what shares a spot in one window, sized for all of it, over full screen when any says so", () => {
    const alarms = [alarm("a", {}), alarm("b", { size: "large", overFullScreen: true })];
    const { shown, told } = plan(alarms, screens, new Map());
    expect(shown).toEqual([{ label: "alarm-top_right-1", position: "top_right", screen: "s1", width: 480, height: 12 * 2 + 240 + 8 + 272, overFullScreen: true }]);
    expect(told.get("alarm-top_right-1")).toEqual(alarms);
  });

  it("shows on every screen, or on the one in use when it first showed and keeps to it, choosing afresh when it rings again after a snooze", () => {
    const every = alarm("a", { screen: "every" });
    const active = alarm("b", { screen: "active", position: "center" });
    const chosen = chooseScreens([every, active], screens, new Map());
    expect(chosen).toEqual(new Map([["b", "s2"]]));
    const moved = chooseScreens([every, active], { ...screens, active: "s0" }, chosen);
    expect(moved).toEqual(chosen);
    expect(chooseScreens([every], screens, chosen)).toEqual(new Map());
    expect(chooseScreens([every, active], { ...screens, active: "s0" }, new Map())).toEqual(new Map([["b", "s0"]]));
    expect(plan([every, active], screens, chosen).shown.map((s) => s.label)).toEqual(["alarm-top_right-0", "alarm-top_right-1", "alarm-top_right-2", "alarm-center-2"]);
  });

  it("shows on Desk's screen when the one it chose is gone, and nowhere with no screens", () => {
    const active = alarm("b", { screen: "active" });
    expect(plan([active], { ...screens, screens: ["s0", "s1"] }, new Map([["b", "s2"]])).shown.map((s) => s.screen)).toEqual(["s1"]);
    expect(plan([active], { screens: [], desk: null, active: null }, new Map()).shown).toEqual([]);
  });

  it("is as tall as its window measured what it shows, and no longer once what it shows has changed", () => {
    const one = [alarm("a", {})];
    const measured = new Map([["alarm-top_right-1", { label: "alarm-top_right-1", fits: fitsOf(one), height: 301 }]]);
    expect(plan(one, screens, new Map(), measured).shown[0]!.height).toBe(301);
    expect(plan([...one, alarm("b", {})], screens, new Map(), measured).shown[0]!.height).toBe(12 * 2 + 240 * 2 + 8);
  });

  it("knows an alarm window by its label", () => {
    expect([isAlarmWindow("alarm-top-0"), isAlarmWindow("main"), isAlarmWindow("grid-x")]).toEqual([true, false, false]);
  });
});
