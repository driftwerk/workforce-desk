import { describe, expect, it } from "vitest";
import {
  BUILT_IN,
  gainAt,
  keptRinging,
  knownAgentAlarms,
  knownAgentNotices,
  knownAlarm,
  knownNotice,
  minutesLabel,
  noteOf,
  notifying,
  openOf,
  ringing,
  settle,
  snoozeMs,
  snoozesLeft,
  soundsUntil,
  spoken,
  titleOf,
  webAddress,
  type DeskAlarm,
  type Ringing,
} from "./alarm";

const firing = (agentKey: string, alarm: DeskAlarm = { name: "stand-up" }, kind: "reminder" | "job" | "update" = "reminder") => ({
  id: `${agentKey}/m1`,
  kind,
  agent: agentKey.split("/")[1]!,
  agentKey,
  text: "\u{1f514} Reminder: stand-up\nBring the **numbers**",
  alarm,
});

describe("how an alarm rings", () => {
  it("rings Desk's own way where neither its agent nor it says", () => {
    expect(settle()).toEqual(BUILT_IN);
  });

  it("rings each agent's own way: two agents' reminders fire differently", () => {
    const agents = {
      "dw/ada": { position: "center", size: "large", screen: "every", overFullScreen: true, sound: "tone_then_voice", tone: "bell", louder: true, says: "title_and_note", repeatMinutes: 5, snoozes: 1 },
      "dw/bob": { position: "bottom_left", size: "compact", sound: "voice", snoozeMinutes: 10 },
    } as const;
    const ada = ringing(agents, firing("dw/ada"), 1_000)!;
    const bob = ringing(agents, firing("dw/bob"), 1_000)!;
    expect(ada).toMatchObject({
      position: "center",
      size: "large",
      screen: "every",
      overFullScreen: true,
      sound: "tone_then_voice",
      tone: "bell",
      louder: true,
      say: "stand-up. Bring the numbers",
      repeatMinutes: 5,
      snoozeMinutes: 5,
      snoozes: 1,
    });
    expect(bob).toMatchObject({
      position: "bottom_left",
      size: "compact",
      screen: "desk",
      overFullScreen: false,
      sound: "voice",
      tone: "chime",
      louder: false,
      say: "stand-up",
      repeatMinutes: 1,
      snoozeMinutes: 10,
      snoozes: 3,
    });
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
    const r = ringing({ "dw/ada": { tone: "pulse" } }, firing("dw/ada", { name: "x", tone: "siren", repeat_minutes: 600, position: "middle", size: "huge" }), 0)!;
    expect(r).toMatchObject({ tone: "pulse", repeatMinutes: 1, position: "top_right", size: "regular" });
  });

  it("rings a job's own size, screen and words in place of its agent's", () => {
    const agents = { "dw/ada": { size: "compact", screen: "active", says: "title" } } as const;
    const r = ringing(agents, firing("dw/ada", { name: "x", size: "large", screen: "every", over_full_screen: true, louder: true, says: "title_and_note" }), 0)!;
    expect(r).toMatchObject({ size: "large", screen: "every", overFullScreen: true, louder: true, say: "stand-up. Bring the numbers" });
  });

  it("rings a tone Desk no longer has as the nearest it does", () => {
    expect(knownAlarm({ tone: "beacon" })).toEqual({ tone: "klaxon" });
    expect(knownAlarm({ tone: "digital" })).toEqual({ tone: "pulse" });
  });
});

describe("an agent's own way, as kept", () => {
  it("keeps what it can ring and leaves out the rest", () => {
    expect(
      knownAlarm({ ring: "yes", position: "top", size: "tiny", screen: "every", overFullScreen: "no", sound: "loud", tone: "bell", says: "all", repeatMinutes: 2.5, snoozeMinutes: 0, snoozes: 4 }),
    ).toEqual({ position: "top", screen: "every", tone: "bell", snoozes: 4 });
  });

  it("forgets an agent that keeps nothing it can ring", () => {
    expect(knownAgentAlarms({ "dw/ada": { sound: "voice" }, "dw/bob": { sound: "loud" } })).toEqual({ "dw/ada": { sound: "voice" } });
    expect(knownAgentAlarms(undefined)).toEqual({});
  });
});

describe("what the voice says", () => {
  it("is the title, the title and the note's first line, or the reminder's own words, by voice mode's rules", () => {
    expect(spoken("title", "**Stand-up** in [the room](https://x.example)", "more")).toBe("Stand-up in the room");
    expect(spoken("title_and_note", "Stand-up", "Bring the *numbers*\nand more")).toBe("Stand-up. Bring the numbers");
    expect(spoken("title_and_note", "Stand-up", "")).toBe("Stand-up");
    expect(spoken("words", "Stand-up", "", "Run `npm test` at https://ci.example/run now")).not.toMatch(/`|https?:/);
    expect(spoken("words", "Stand-up", "", " ")).toBe("Stand-up");
  });

  it("speaks a job's own words unless it says otherwise", () => {
    expect(ringing({}, firing("dw/ada", { name: "x", say: "Time to stand up" }), 0)!.say).toBe("Time to stand up");
    expect(ringing({}, firing("dw/ada", { name: "x", say: "Time to stand up", says: "title" }), 0)!.say).toBe("stand-up");
  });
});

describe("what a popup says", () => {
  it("calls a reminder by its first line without its bell, and a job by its name", () => {
    const reminder = { kind: "reminder", name: "x", text: "\u{1f514} Reminder: Stand-up\nBring numbers\n" } as const;
    expect([titleOf(reminder), noteOf(reminder)]).toEqual(["Stand-up", "Bring numbers"]);
    const job = { kind: "job", name: "nightly build", text: " Build is green " } as const;
    expect([titleOf(job), noteOf(job)]).toEqual(["nightly build", "Build is green"]);
  });

  it("says minutes, and whole hours as hours", () => {
    expect([minutesLabel(5), minutesLabel(60), minutesLabel(90), minutesLabel(120)]).toEqual(["5 min", "1 hr", "90 min", "2 hr"]);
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

  it("snoozes for its minutes, or for seconds when it is a trial", () => {
    expect([snoozeMs(r), snoozeMs({ ...r, trial: true })]).toEqual([5 * 60_000, 4_000]);
  });

  it("starts soft and gets louder over its time when it says so, never past full", () => {
    const louder = { ...r, louder: true, repeatMinutes: 2 };
    expect([0, 60_000, 120_000, 600_000].map((ms) => gainAt(louder, ms))).toEqual([0.25, 0.625, 1, 1]);
    expect([gainAt(r, 0), gainAt({ ...louder, repeatMinutes: 0 }, 0)]).toEqual([1, 1]);
  });
});

describe("an alarm kept ringing", () => {
  const r = ringing({}, firing("dw/ada"), 1_000)!;
  it("comes back as it was, and one kept by a Desk before sizes and screens rings Desk's own way", () => {
    expect(keptRinging(r)).toEqual(r);
    const { size: _size, screen: _screen, overFullScreen: _over, louder: _louder, ...older } = r;
    expect(keptRinging({ ...older, tone: "beacon" })).toMatchObject({ size: "regular", screen: "desk", overFullScreen: false, louder: false, tone: "klaxon" });
  });

  it("is nothing when it is not one", () => {
    expect([keptRinging(null), keptRinging({ ...r, kind: "update" }), keptRinging({ ...r, at: "now" }), keptRinging({ ...r, position: "middle" })]).toEqual([null, null, null, null]);
  });
  it("keeps its hub's name and its row in History, and drops either when it is not one", () => {
    const kept = ringing({}, { ...firing("dw/ada"), hub: "PW", historyRow: { hubId: "pw", id: "r1" } }, 1_000)!;
    expect(kept).toMatchObject({ hub: "PW", historyRow: { hubId: "pw", id: "r1" } });
    expect(keptRinging(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
    const { hub: _hub, historyRow: _row, ...bare } = kept;
    expect(keptRinging({ ...kept, hub: 7, historyRow: { hubId: "pw" } })).toEqual(bare);
  });
});

describe("how a notification rings", () => {
  const sent = (over: Partial<Parameters<typeof notifying>[1]["notification"]> = {}) => ({
    id: "dw/ada/m9",
    hubId: "dw",
    agentId: "ada",
    agent: "Ada",
    agentKey: "dw/ada",
    messageId: "m9",
    notification: { id: "n-1", title: "All three PRs are merged", body: "#412, #413 and #415 landed.", ...over },
    sentAt: 900,
  });

  it("sounds once with no snooze, says its title, and keeps its own", () => {
    const r = notifying({ position: "bottom_left", sound: "voice", system: true }, sent({ importance: "important", open: { url: "https://github.com/acme/web/pull/415" } }), 1_000)!;
    expect(r).toMatchObject({ kind: "notification", position: "bottom_left", sound: "voice", repeatMinutes: 0, snoozes: 0, louder: false, say: "All three PRs are merged", at: 1_000 });
    expect(r).not.toHaveProperty("system");
    expect([titleOf(r), noteOf(r), soundsUntil(r)]).toEqual(["All three PRs are merged", "#412, #413 and #415 landed.", 1_000]);
    expect(r.notice).toEqual({ hubId: "dw", agentId: "ada", id: "n-1", messageId: "m9", open: { url: "https://github.com/acme/web/pull/415" }, important: true, sentAt: 900, late: false });
  });

  it("keeps only what this Desk can show of an agent's own way", () => {
    expect(knownAgentNotices({ "dw/ada": { sound: "tone_then_voice", position: "top", system: true, snoozes: 3 }, "dw/bob": { sound: "loud" } })).toEqual({ "dw/ada": { position: "top", system: true } });
    expect(knownNotice(undefined)).toEqual({});
  });

  it("is silent when it arrived late, and doesn't ring where its agent's don't", () => {
    expect(notifying({}, sent(), 1_000, true)).toMatchObject({ sound: "silent", notice: { late: true } });
    expect(notifying({ ring: false }, sent(), 1_000)).toBeNull();
  });

  it("opens only a web address, a session or a room", () => {
    expect([webAddress("https://x.dev/a"), webAddress("HTTP://x.dev"), webAddress("javascript:alert(1)"), webAddress("file:///etc"), webAddress("https://a b"), webAddress("https://github.com@evil.example/x"), webAddress("https://me:pw@x.dev")]).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(notifying({}, sent({ open: { url: "javascript:alert(1)" } }), 1)!.notice!.open).toBeUndefined();
    expect([openOf({ session: "s-1" }), openOf({ room: "r-1" }), openOf({ session: " " }), openOf("x")]).toEqual([{ session: "s-1" }, { room: "r-1" }, undefined, undefined]);
  });

  it("is kept and taken up again with its own, and one kept without it is none", () => {
    const r = notifying({}, sent({ open: { room: "r-1" } }), 1_000, true)!;
    expect(keptRinging(JSON.parse(JSON.stringify(r)))).toEqual(r);
    expect(keptRinging({ ...r, notice: undefined })).toBeNull();
    expect(keptRinging({ ...r, notice: { ...r.notice, sentAt: "then" } })).toBeNull();
    const reminder = ringing({}, firing("dw/ada"), 1)!;
    expect(keptRinging({ ...reminder, notice: r.notice })).toEqual(reminder);
  });
});
