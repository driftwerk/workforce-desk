import { describe, expect, it } from "vitest";
import { BUILT_IN, knownAgentAlarms, knownAlarm, ringing, settle, snoozesLeft, soundsUntil, spoken, type DeskAlarm, type Ringing } from "./alarm";

const firing = (agentKey: string, alarm: DeskAlarm = { name: "stand-up" }, kind: "reminder" | "job" | "update" = "reminder") => ({
  id: `${agentKey}/m1`,
  kind,
  agent: agentKey.split("/")[1]!,
  agentKey,
  text: "\u{1f514} Reminder: stand-up",
  alarm,
});

describe("how an alarm rings", () => {
  it("rings Desk's own way where neither its agent nor it says", () => {
    expect(settle()).toEqual(BUILT_IN);
  });

  it("rings each agent's own way: two agents' reminders fire differently", () => {
    const agents = {
      "dw/ada": { position: "center", sound: "tone_then_voice", tone: "bell", repeatMinutes: 5, snoozes: 1 },
      "dw/bob": { position: "bottom_left", sound: "voice", snoozeMinutes: 10 },
    } as const;
    const ada = ringing(agents, firing("dw/ada"), 1_000)!;
    const bob = ringing(agents, firing("dw/bob"), 1_000)!;
    expect(ada).toMatchObject({ position: "center", sound: "tone_then_voice", tone: "bell", repeatMinutes: 5, snoozeMinutes: 5, snoozes: 1 });
    expect(bob).toMatchObject({ position: "bottom_left", sound: "voice", tone: "chime", repeatMinutes: 1, snoozeMinutes: 10, snoozes: 3 });
  });

  it("rings a reminder's own way over its agent's, and what the reminder leaves out as the agent's", () => {
    const agents = { "dw/ada": { position: "center", repeatMinutes: 5 } } as const;
    const r = ringing(agents, firing("dw/ada", { name: "stand-up", position: "top", snoozes: 0, say: "Stand-up now" }), 0)!;
    expect(r).toMatchObject({ position: "top", repeatMinutes: 5, snoozes: 0, say: "Stand-up now", name: "stand-up" });
  });

  it("rings neither for an agent turned off nor for a job that says not to, unless the job says to", () => {
    const off = { "dw/ada": { ring: false } };
    expect(ringing(off, firing("dw/ada"), 0)).toBeNull();
    expect(ringing(off, firing("dw/ada", { name: "j", ring: true }, "job"), 0)).not.toBeNull();
    expect(ringing({}, firing("dw/bob", { name: "j", ring: false }, "job"), 0)).toBeNull();
  });

  it("rings only a reminder's or a job's firing", () => {
    expect(ringing({}, firing("dw/ada", { name: "x" }, "update"), 0)).toBeNull();
  });

  it("rings a job's setting this Desk doesn't know as its agent's", () => {
    const r = ringing({ "dw/ada": { tone: "pulse" } }, firing("dw/ada", { name: "x", tone: "siren", repeat_minutes: 600, position: "middle" }), 0)!;
    expect(r).toMatchObject({ tone: "pulse", repeatMinutes: 1, position: "top_right" });
  });
});

describe("an agent's own way, as kept", () => {
  it("keeps what it can ring and leaves out the rest", () => {
    expect(knownAlarm({ ring: "yes", position: "top", sound: "loud", tone: "bell", repeatMinutes: 2.5, snoozeMinutes: 0, snoozes: 4 })).toEqual({
      position: "top",
      tone: "bell",
      snoozes: 4,
    });
  });

  it("forgets an agent that keeps nothing it can ring", () => {
    expect(knownAgentAlarms({ "dw/ada": { sound: "voice" }, "dw/bob": { sound: "loud" } })).toEqual({ "dw/ada": { sound: "voice" } });
    expect(knownAgentAlarms(undefined)).toEqual({});
  });
});

describe("what the voice says", () => {
  it("is the message's first line, or the job's own words, by voice mode's rules", () => {
    expect(spoken("**Stand-up** in [the room](https://x.example)\nmore")).toBe("Stand-up in the room");
    expect(spoken("anything", "Run `npm test` at https://ci.example/run now")).not.toMatch(/`|https?:/);
  });
});

describe("snoozing and sounding", () => {
  const r = { ...ringing({}, firing("dw/ada"), 1_000)!, snoozes: 2 } satisfies Ringing;
  it("counts the snoozes left, never below none", () => {
    expect([snoozesLeft(r), snoozesLeft({ ...r, snoozed: 2 }), snoozesLeft({ ...r, snoozed: 5 })]).toEqual([2, 0, 0]);
  });

  it("sounds for its minutes from when it rang", () => {
    expect(soundsUntil(r)).toBe(1_000 + 60_000);
    expect(soundsUntil({ ...r, repeatMinutes: 0 })).toBe(1_000);
  });
});
