import { describe, expect, it } from "vitest";
import type { BossUpdates } from "../hub/types";
import {
  BALANCED,
  cadenceOf,
  changed,
  channelsOn,
  comesNow,
  offeredBy,
  parallelOffered,
  presetOf,
  type PresetName,
  problemOf,
  readCadence,
  readUpdates,
  reportsOf,
  summaryOf,
  withCadence,
  withPreset,
  wireOf,
  workingNotesOf,
} from "./cadence";

describe("the boss's cadence in its config", () => {
  it("is Balanced unsaid, and reads what is written", () => {
    expect(cadenceOf("")).toEqual(BALANCED);
    expect(presetOf(BALANCED)).toBe("balanced");
    const c = cadenceOf('[oversight]\nenabled = true\nupdates = { roundup = "2h", quiet_hours = "", progress = "ask" }\n');
    expect(c.roundup).toBe("2h");
    expect(c.quiet).toBeNull();
    expect(c.progress).toBe("ask");
    expect(presetOf(c)).toBeNull();
  });

  it("writes only the cadence keys, keeping the rest", () => {
    const source = '[llm]\nprovider = "claude-code"\n\n[oversight]\nenabled = true\nlevel = "act"\n\n[oversight.updates]\nevery_minutes = 5\n';
    const out = withCadence(source, withPreset(BALANCED, "roundups_only"));
    const back = cadenceOf(out);
    expect(presetOf(back)).toBe("roundups_only");
    expect(out).toContain('provider = "claude-code"');
    expect(out).toContain('level = "act"');
    expect(out).toContain("every_minutes = 5");
    expect(out).toContain('quiet_hours = "22:00-07:00"');
  });

  it("refuses news held for a roundup that never comes, as the hub does", () => {
    expect(problemOf({ ...BALANCED, roundup: "never" })).toMatch(/finished work and progress would never be told/);
    expect(problemOf(withPreset(BALANCED, "as_it_happens"))).toBeNull();
  });

  it("says itself in the card's words", () => {
    const lines = summaryOf(BALANCED).map((l) => `${l.label} ${l.text}`.trim());
    expect(lines).toEqual([
      "Right away: anything that needs you and problems",
      "Every hour: finished work and progress",
      "Decided without you: the important ones, in the roundup",
      "Only if you ask: routine nudges and checks",
      "Quiet 22:00–07:00: held for the morning, except what needs you",
    ]);
  });

  it("reads it as the hub does: trimmed, an hour of one digit, kept on the next write", () => {
    const source = '[oversight]\nenabled = true\n\n[oversight.updates]\nquiet_hours = "22:00-7:00"\nfinished = " right_away "\nalso_to = ["desk", "slack"]\n';
    const c = cadenceOf(source);
    expect(c.quiet).toEqual({ from: "22:00", until: "07:00" });
    expect(c.finished).toBe("right_away");
    const out = withCadence(source, { ...c, decisions: "all" });
    expect(out).toContain('quiet_hours = "22:00-07:00"');
    expect(out).toMatch(/also_to = \[ "desk", "slack" \]/);
  });

  it("says what the hub would refuse, with Balanced as the base to write afresh", () => {
    const bad = readCadence('[oversight.updates]\nroundup = "5m"\nfinished = "right_away"\n');
    expect(bad.problem).toMatch(/How often the roundup comes must be/);
    expect(bad.cadence).toEqual(BALANCED);
    expect(readCadence('[oversight.updates]\nquiet_hours = "22-7"\n').problem).toMatch(/quiet hours must look like/);
    expect(readCadence('[oversight.updates]\nneeds_you = "later"\n').problem).toBe("When you hear of what needs you must be right away, in the roundup, or only if you ask.");
    expect(readCadence('[oversight.updates]\nworking_notes = "some"\n').problem).toMatch(/Which of its working notes you see must be none/);
    expect(readCadence('[oversight.updates]\nroundup = "never"\n').problem).toMatch(/finished work and progress would never be told/);
    expect(readCadence("").problem).toBeNull();
  });
});

describe("a conversation boss's settings", () => {
  const ALL = offeredBy(["needs_you_off", "stopped", "working_notes", "very_quiet"]);

  it("are read from the hub's answer, keyed as the config has them", () => {
    const { cadence, problem } = readUpdates({
      needs_you: "ask",
      problems: "roundup",
      finished: "roundup",
      progress: "ask",
      routine: "ask",
      stopped: "roundup",
      roundup: "2h",
      quiet_hours: "",
      quiet_needs_you: false,
      decisions: "important",
      also_to: ["desk"],
      working_notes: "off",
    });
    expect(problem).toBeNull();
    expect(cadence).toMatchObject({ needs_you: "ask", stopped: "roundup", workingNotes: "off", quiet: null, quietNeedsYou: false });
    expect(presetOf(cadence)).toBeNull();
    expect(presetOf({ ...cadence, needs_you: "roundup" })).toBe("very_quiet");
  });

  it("keep their preset when saved before the boss stopping and working notes were", () => {
    for (const p of ["as_it_happens", "balanced", "roundups_only"] as const) expect(presetOf(cadenceOf(withCadence("", withPreset(BALANCED, p))))).toBe(p);
  });

  it("are Very quiet as the hub has it: nothing interrupts, a roundup every 2 hours, no notes", () => {
    const quiet = withPreset({ ...BALANCED, quiet: null, decisions: "all" }, "very_quiet");
    expect(quiet).toMatchObject({ needs_you: "roundup", problems: "roundup", finished: "roundup", progress: "ask", routine: "ask", stopped: "roundup" });
    expect(quiet).toMatchObject({ roundup: "2h", workingNotes: "off", quiet: null, decisions: "all" });
    expect(presetOf(quiet)).toBe("very_quiet");
    expect(presetOf({ ...quiet, workingNotes: "important" })).toBeNull();
  });

  it("go to the hub as only what changed, or the preset", () => {
    expect(wireOf({ preset: "very_quiet" })).toEqual({ preset: "very_quiet" });
    expect(wireOf({ set: { needs_you: "ask" } })).toEqual({ needs_you: "ask" });
    expect(wireOf({ set: { quiet: { from: "22:00", until: "07:00" }, quietNeedsYou: false, workingNotes: "all" } })).toEqual({
      quiet_hours: "22:00-07:00",
      quiet_needs_you: false,
      working_notes: "all",
    });
    expect(wireOf({ set: { quiet: null } })).toEqual({ quiet_hours: "" });
    expect(changed(BALANCED, { set: { stopped: "ask" } }).stopped).toBe("ask");
  });

  it("read and write the morning roundup of what needs you as a time, or none", () => {
    expect(readUpdates({}).cadence.needsYouRoundup).toBe("08:30");
    expect(readUpdates({ needs_you_roundup: "9:05" }).cadence.needsYouRoundup).toBe("09:05");
    expect(readUpdates({ needs_you_roundup: "" }).cadence.needsYouRoundup).toBeNull();
    expect(readUpdates({ needs_you_roundup: "25:00" })).toEqual({
      cadence: BALANCED,
      problem: "The morning roundup of what needs you must be a time like 08:30, or empty for none.",
    });
    expect(wireOf({ set: { needsYouRoundup: "07:45" } })).toEqual({ needs_you_roundup: "07:45" });
    expect(wireOf({ set: { needsYouRoundup: null } })).toEqual({ needs_you_roundup: "" });
    expect(withCadence("", BALANCED)).not.toContain("needs_you_roundup");
    expect(summaryOf(BALANCED, offeredBy(["needs_you_roundup"]))).toContainEqual({ label: "Morning roundup of what needs you:", text: "08:30" });
    expect(summaryOf(BALANCED).some((l) => l.label.includes("morning roundup"))).toBe(false);
  });

  it("read the work channels' settings as the hub does, and refuse in its words what it would", () => {
    expect(readUpdates({ channels: "off", pointers: "needs", move: "auto", max_parallel: 8 })).toEqual({
      cadence: { ...BALANCED, channels: "off", pointers: "needs", moves: "auto", maxParallel: 8 },
      problem: null,
    });
    expect(readUpdates({}).cadence).toMatchObject({ channels: "on", pointers: null, moves: "propose", maxParallel: 3 });
    for (const [u, said] of [
      [{ channels: "maybe" }, "Work channels must be on or off."],
      [{ channels: true }, "Work channels must be on or off."],
      [{ max_parallel: 0 }, "How many channels work at once must be a whole number from 1 to 8."],
      [{ max_parallel: 9 }, "How many channels work at once must be a whole number from 1 to 8."],
      [{ max_parallel: "3" }, "How many channels work at once must be a whole number from 1 to 8."],
      [{ max_parallel: 2.5 }, "How many channels work at once must be a whole number from 1 to 8."],
      [{ pointers: "some" }, "What main shows of its channels must be a line for each update, only what needs you, or nothing."],
      [{ move: "ask" }, "What happens to your words in main about a channel's work must be an offer to move them, moving them, or never."],
    ] as const)
      expect(readUpdates(u).problem).toBe(said);
    expect(wireOf({ set: { channels: "off", pointers: "off", moves: "never", maxParallel: 5 } })).toEqual({
      channels: "off",
      pointers: "off",
      move: "never",
      max_parallel: 5,
    });
  });

  it("set the pointers where they're said, as the hub's presets do, and are named without them, as the hub names them", () => {
    const said = { ...BALANCED, pointers: "line" as const };
    expect(withPreset(said, "very_quiet").pointers).toBe("needs");
    expect(withPreset(withPreset(said, "very_quiet"), "balanced").pointers).toBe("line");
    expect(presetOf(withPreset(said, "very_quiet"))).toBe("very_quiet");
    expect(presetOf({ ...withPreset(said, "very_quiet"), pointers: "line" })).toBe("very_quiet");
    expect(presetOf({ ...said, pointers: "off" })).toBe("balanced");
    expect(withPreset(BALANCED, "very_quiet").pointers).toBeNull();
    expect(presetOf(withPreset(BALANCED, "very_quiet"))).toBe("very_quiet");
    expect(wireOf({ set: withPreset(BALANCED, "very_quiet") })).not.toHaveProperty("pointers");
  });

  it("never write the work channels' settings into a classic boss's config", () => {
    const out = withCadence("", { ...BALANCED, channels: "off", pointers: "off", maxParallel: 5 });
    expect(out).not.toMatch(/channels|pointers|max_parallel|move/);
  });

  it("offer how many channels work at once with the one kept among them", () => {
    expect(parallelOffered(3)).toEqual([1, 2, 3, 5, 8]);
    expect(parallelOffered(4)).toEqual([1, 2, 3, 4, 5, 8]);
  });

  it("offer only what the hub understands", () => {
    const none = offeredBy([]);
    expect(none.rows.map((r) => r.key)).not.toContain("stopped");
    expect(none.presets.map((p) => p.key)).toEqual(["as_it_happens", "balanced", "roundups_only"]);
    expect([none.needsYouOff, none.workingNotes, none.channels]).toEqual([false, false, false]);
    expect(offeredBy(["channels"]).channels).toBe(true);
    expect(ALL.rows.map((r) => r.key)).toContain("stopped");
    expect(ALL.presets.map((p) => p.key)).toContain("very_quiet");
    expect(offeredBy(["stopped"]).workingNotes).toBe(false);
  });

  it("say themselves with the boss stopping and the working notes, where offered", () => {
    const lines = summaryOf(withPreset(BALANCED, "very_quiet"), ALL).map((l) => `${l.label} ${l.text}`.trim());
    expect(lines).toContain("Every 2 hours: anything that needs you, problems, finished work and the boss stopping");
    expect(lines).toContain("Working notes: off");
    expect(reportsOf(withPreset(BALANCED, "very_quiet"), ALL)).toBe("Roundups every 2 h · working notes: off");
    expect(reportsOf(BALANCED, offeredBy([]))).toBe("Roundups every hour");
    expect(problemOf({ ...BALANCED, roundup: "never", finished: "ask", progress: "ask", stopped: "roundup" })).toMatch(/the boss stopping would never be told/);
  });
});

describe("what a conversation boss's hub answers of its updates", () => {
  const updates = (settings: Record<string, unknown>, over: Partial<BossUpdates> = {}): BossUpdates => ({
    settings,
    preset: null,
    options: ["needs_you_off", "stopped", "working_notes", "very_quiet"],
    nextRoundup: null,
    held: { roundup: 0, kept: 0, needsYou: 0 },
    quietNow: false,
    store: "config",
    ...over,
  });

  it("says which working notes show, and none hidden where the hub doesn't offer the choice or isn't known", () => {
    expect(workingNotesOf(updates({ working_notes: "off" }))).toBe("off");
    expect(workingNotesOf(updates({ working_notes: "all" }))).toBe("all");
    expect(workingNotesOf(updates({}))).toBe("important");
    expect(workingNotesOf(updates({ working_notes: "off" }, { options: [] }))).toBeNull();
    expect(workingNotesOf(null)).toBeNull();
    expect(workingNotesOf(undefined)).toBeNull();
  });

  it("says channels are on only where the hub offers the switch, says it on, and has work channels", () => {
    const channels = new Set(["boss.work_channels"]);
    const offered = { options: ["working_notes", "channels"] };
    expect(channelsOn(updates({ channels: "on" }, offered), channels)).toBe(true);
    expect(channelsOn(updates({ channels: " on " }, offered), channels)).toBe(true);
    expect(channelsOn(updates({ channels: "off" }, offered), channels)).toBe(false);
    expect(channelsOn(updates({}, offered), channels)).toBe(false);
    expect(channelsOn(updates({ channels: true }, offered), channels)).toBe(false);
    expect(channelsOn(updates({ channels: "on" }), channels)).toBe(false);
    expect(channelsOn(updates({ channels: "on" }, offered), new Set())).toBe(false);
    expect(channelsOn(updates({ channels: "on" }, offered), undefined)).toBe(false);
    expect(channelsOn(null, channels)).toBe(false);
    expect(channelsOn(undefined, channels)).toBe(false);
  });

  it("reads the switch as the hub serves it: every option it understands, and every key written out", () => {
    const channels = new Set(["boss.work_channels"]);
    const served = (on: "on" | "off") =>
      updates(
        {
          needs_you: "right_away",
          problems: "right_away",
          finished: "roundup",
          progress: "roundup",
          routine: "roundup",
          stopped: "right_away",
          roundup: "hourly",
          working_notes: "important",
          pointers: "line",
          quiet_hours: "",
          quiet_needs_you: true,
          decisions: "roundup",
          also_to: ["desk"],
          move: "offer",
          channels: on,
          max_parallel: 3,
        },
        { options: ["needs_you_off", "stopped", "working_notes", "very_quiet", "channels"], store: "person" },
      );
    expect(offeredBy(served("on").options).channels).toBe(true);
    expect(channelsOn(served("on"), channels)).toBe(true);
    expect(channelsOn(served("off"), channels)).toBe(false);
  });

  it("lets what needs you through only as the hub's gate would: right away, to Desk, and in the quiet hours only when they let it", () => {
    expect(comesNow(updates({ needs_you: "right_away" }), "needs_you")).toBe(true);
    expect(comesNow(updates({ needs_you: "roundup" }), "needs_you")).toBe(false);
    expect(comesNow(updates({ needs_you: "ask" }), "needs_you")).toBe(false);
    expect(comesNow(updates({ needs_you: "right_away", quiet_needs_you: false }, { quietNow: true }), "needs_you")).toBe(false);
    expect(comesNow(updates({ needs_you: "right_away", quiet_needs_you: true }, { quietNow: true }), "needs_you")).toBe(true);
    expect(comesNow(updates({ needs_you: "roundup", roundup: "never" }), "needs_you")).toBe(true);
    expect(comesNow(updates({ needs_you: "roundup", roundup: "never", quiet_needs_you: true }, { quietNow: true }), "needs_you")).toBe(true);
    expect(comesNow(updates({ needs_you: "roundup", roundup: "never", quiet_needs_you: false }, { quietNow: true }), "needs_you")).toBe(false);
    expect(comesNow(updates({ needs_you: "ask", roundup: "never" }), "needs_you")).toBe(false);
    expect(comesNow(updates({ needs_you: "right_away", also_to: ["slack"] }), "needs_you")).toBe(false);
    expect(comesNow(updates({ needs_you: "right_away", also_to: ["desk", "slack"] }), "needs_you")).toBe(true);
  });

  it("lets finished work through by its own row, never through the quiet hours, whatever lets what needs you through", () => {
    const preset = (name: PresetName) => updates(wireOf({ set: withPreset(BALANCED, name) }));
    expect(comesNow(preset("as_it_happens"), "finished")).toBe(true);
    expect(comesNow(preset("balanced"), "finished")).toBe(false);
    expect(comesNow(preset("roundups_only"), "finished")).toBe(false);
    expect(comesNow(preset("very_quiet"), "finished")).toBe(false);
    expect(comesNow(preset("very_quiet"), "needs_you")).toBe(false);
    expect(comesNow(updates({ finished: "right_away", quiet_needs_you: true }, { quietNow: true }), "finished")).toBe(false);
    expect(comesNow(updates({ finished: "roundup", roundup: "never" }), "finished")).toBe(true);
  });
});
