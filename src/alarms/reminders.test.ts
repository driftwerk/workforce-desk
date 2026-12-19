import { describe, expect, it, vi } from "vitest";

vi.mock("../hub/client", () => ({ hubCall: vi.fn() }));

import { hubCall } from "../hub/client";
import { settle } from "./alarm";
import { blankDraft, bodyOf, draftOf, hubAlarm, listReminders, problemOf, ROWS, valueLabel, whenLabel, type Draft, type ReminderWire } from "./reminders";

const now = new Date(2026, 11, 16, 9, 20);

const draft = (patch: Partial<Draft> = {}): Draft => ({ ...blankDraft(now), title: "Render the video", ...patch });

const saved: ReminderWire = {
  id: "r1",
  name: "Render the video",
  message: "Render the video\nIn 4K, before the upload.",
  enabled: true,
  next_run: "2026-12-16T17:25:00Z",
  reminder: { starts: "2026-12-16T17:30:00", timezone: "Europe/London", early_minutes: 5, repeat: { kind: "weekdays" } },
  alarm: { position: "center", snoozes: 1, say: "Time to render.", says: "words", repeat_minutes: 0 },
  deliver_to: { surface: "desk" },
};

describe("a reminder's form", () => {
  it("starts a new reminder at the top of the next hour, once, on time, as its agent rings", () => {
    expect(blankDraft(now)).toMatchObject({ date: "2026-12-16", time: "10:00", early: 0, repeat: "once", own: {}, words: "" });
  });

  it("opens a saved reminder as it was saved: title, note, terms, its own settings and words", () => {
    expect(draftOf(saved, now)).toEqual({
      title: "Render the video",
      note: "In 4K, before the upload.",
      date: "2026-12-16",
      time: "17:30",
      early: 5,
      repeat: "weekdays",
      job: "",
      own: { position: "center", snoozes: 1, repeatMinutes: 0 },
      words: "Time to render.",
    });
  });

  it("opens one made in conversation at when it next goes off", () => {
    const made = { ...saved, reminder: null, alarm: null, message: "Call Sam", next_run: new Date(2026, 11, 18, 8, 5).toISOString() };
    expect(draftOf(made, now)).toMatchObject({ title: "Call Sam", note: "", date: "2026-12-18", time: "08:05", repeat: "once", own: {}, words: "" });
  });

  it("opens one that follows a job on that job", () => {
    const follows = { ...saved, reminder: { ...saved.reminder!, repeat: { kind: "after_job" as const, job: "nightly" } } };
    expect(draftOf(follows, now)).toMatchObject({ repeat: "after_job", job: "nightly" });
  });

  it("sends the hub its terms on this computer's clock, and only what it changes of its agent's", () => {
    const d = draft({ note: " In 4K. ", date: "2026-12-17", time: "07:45", early: 15, repeat: "weekly", own: { position: "bottom_left", repeatMinutes: 0 } });
    expect(bodyOf(d, "Europe/London")).toEqual({
      title: "Render the video",
      note: "In 4K.",
      starts: "2026-12-17T07:45:00",
      timezone: "Europe/London",
      early_minutes: 15,
      repeat: { kind: "weekly" },
      alarm: { position: "bottom_left", repeat_minutes: 0 },
    });
  });

  it("sends a follower the job it follows, going off as it finishes", () => {
    const body = bodyOf(draft({ repeat: "after_job", job: "nightly", early: 5 }), "UTC");
    expect(body.repeat).toEqual({ kind: "after_job", job: "nightly" });
    expect(body.early_minutes).toBe(0);
  });

  it("says its own words in place of the reminder, and nothing of them once cleared", () => {
    expect(hubAlarm({}, " Time to render. ")).toEqual({ says: "words", say: "Time to render." });
    expect(hubAlarm({}, " ")).toEqual({});
    expect(hubAlarm({ says: "title" }, "")).toEqual({ says: "title" });
  });

  it("refuses what the hub would", () => {
    expect(problemOf(draft({ title: " " }), now)).toBe("Give it a title.");
    expect(problemOf(draft({ date: "2026-12-16", time: "09:00" }), now)).toMatch(/passed/);
    // Five minutes early takes 09:24 to before now.
    expect(problemOf(draft({ date: "2026-12-16", time: "09:24", early: 5 }), now)).toMatch(/passed/);
    // A repeat may start in the past: its next time is still to come.
    expect(problemOf(draft({ date: "2026-12-01", time: "09:00", repeat: "daily" }), now)).toBeNull();
    expect(problemOf(draft({ repeat: "after_job" }), now)).toMatch(/scheduled job/);
    expect(problemOf(draft(), now)).toBeNull();
  });

  it("words each of the agent's settings as the form shows them", () => {
    const theirs = settle({ position: "bottom_left", sound: "tone_then_voice", repeatMinutes: 0, snoozes: 3 });
    const shown = Object.fromEntries(ROWS.map((r) => [r.label, valueLabel(r, theirs[r.key], "Ada")]));
    expect(shown).toEqual({
      "Pops up": "Bottom left",
      Size: "Regular",
      "You hear": "Alarm, then Ada says it",
      "Alarm sound": "Chime",
      "Keeps ringing": "Once",
      "Snooze for": "5 min",
      "Snoozes allowed": "3",
    });
  });

  it("says when each reminder goes off, or what it waits on", () => {
    expect(whenLabel(saved, [])).toMatch(/Weekdays$/);
    expect(whenLabel({ ...saved, enabled: false }, [])).toBe("Done");
    const follows = { ...saved, next_run: null, reminder: { ...saved.reminder!, repeat: { kind: "after_job" as const, job: "j" } } };
    expect(whenLabel(follows, [{ id: "j", name: "Nightly backup" }])).toBe("When Nightly backup finishes");
  });

  it("lists only the reminders that go off on Desk, never one that goes off on Slack", async () => {
    const onDesk = { ...saved, id: "desk", deliver_to: { surface: "desk" } };
    const told = { ...saved, id: "told", reminder: null, deliver_to: { surface: "desk" } };
    const onSlack = { ...saved, id: "slack", reminder: null, deliver_to: null };
    const { deliver_to: _none, ...unsaid } = { ...saved, id: "unsaid" };
    const spoken = { ...saved, id: "voice", deliver_to: { surface: "voice" } };
    vi.mocked(hubCall).mockResolvedValueOnce({ reminders: [onSlack, onDesk, unsaid, told, spoken] });
    const hub = { id: "dw", url: "https://hub.example" };
    expect((await listReminders(hub, "ada")).map((r) => r.id)).toEqual(["desk", "told"]);
    expect(hubCall).toHaveBeenCalledWith(hub, "GET", "/api/agents/ada/reminders");
  });
});
