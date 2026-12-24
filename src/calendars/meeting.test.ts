import { describe, expect, it } from "vitest";
import { meetingOf } from "./meeting";

const FENCE = "-::~:~::~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~::~:~::-";

const meet = [
  "Go through the launch plan.",
  "",
  FENCE,
  "Join with Google Meet: https://meet.google.com/abc-defg-hij",
  "Or dial: (GB) +44 20 0000 0000 PIN: 123456789#",
  "More phone numbers: https://tel.meet/abc-defg-hij?pin=123456789",
  "",
  "Learn more about Meet at: https://support.google.com/a/users/answer/9282720",
  "",
  "Please do not edit this section.",
  FENCE,
].join("\n");

const zoom = [
  "Agenda: the quarter's numbers.",
  "",
  "Sam Example is inviting you to a scheduled Zoom meeting.",
  "",
  "Join Zoom Meeting",
  "https://example.zoom.us/j/81234567890?pwd=abcDEF123",
  "",
  "Meeting ID: 812 3456 7890",
  "Passcode: 424242",
  "",
  "---",
  "",
  "One tap mobile",
  "+441000000000,,81234567890#,,,,*424242# United Kingdom",
  "",
  "Dial by your location",
  "• +44 100 000 0000 United Kingdom",
  "",
  "Find your local number: https://example.zoom.us/u/abcdef",
  "",
  "Bring the draft.",
].join("\n");

describe("an event's call", () => {
  it("folds Google Meet's section into Join and its dial-in lines", () => {
    expect(meetingOf({ notes: meet })).toEqual({
      join: { on: "Google Meet", url: "https://meet.google.com/abc-defg-hij" },
      dialIn: ["(GB) +44 20 0000 0000 PIN: 123456789#", "More phone numbers: https://tel.meet/abc-defg-hij?pin=123456789"],
      notes: "Go through the launch plan.",
    });
  });

  it("folds a Zoom invitation, keeping the notes either side of it", () => {
    expect(meetingOf({ notes: zoom })).toEqual({
      join: { on: "Zoom", url: "https://example.zoom.us/j/81234567890?pwd=abcDEF123" },
      dialIn: [
        "Meeting ID: 812 3456 7890",
        "Passcode: 424242",
        "One tap mobile",
        "+441000000000,,81234567890#,,,,*424242# United Kingdom",
        "Dial by your location",
        "• +44 100 000 0000 United Kingdom",
        "Find your local number: https://example.zoom.us/u/abcdef",
      ],
      notes: "Agenda: the quarter's numbers.\n\nBring the draft.",
    });
  });

  it("joins from the event's link or place when its notes don't say", () => {
    expect(meetingOf({ notes: "Bring snacks.", location: "https://zoom.us/j/123" }).join).toEqual({ on: "Zoom", url: "https://zoom.us/j/123" });
    expect(meetingOf({ link: "https://meet.google.com/xyz-abcd-efg" }).join).toEqual({ on: "Google Meet", url: "https://meet.google.com/xyz-abcd-efg" });
  });

  it("joins only on Google Meet's and Zoom's own sites", () => {
    expect(meetingOf({ notes: "Join: https://zoom.us.example.org/j/1 or https://example.org/zoom.us/j/2" }).join).toBeNull();
    expect(meetingOf({ location: "http://meet.google.com/abc-defg-hij" }).join).toBeNull();
    expect(meetingOf({ location: "https://meet.google.com.example.org/abc-defg-hij" }).join).toBeNull();
    expect(meetingOf({ location: "http://zoom.us/j/123" }).join).toBeNull();
    expect(meetingOf({ link: "https://example.org/go?to=https%3A%2F%2Fzoom.us%2Fj%2F1" }).join).toBeNull();
    expect(meetingOf({ link: "https://example.org/go?to=https://meet.google.com/abc-defg-hij" }).join).toEqual({
      on: "Google Meet",
      url: "https://meet.google.com/abc-defg-hij",
    });
  });

  it("leaves notes with no call as they are", () => {
    expect(meetingOf({ notes: "  Room 4, second floor.\n" })).toEqual({ join: null, dialIn: [], notes: "Room 4, second floor." });
    expect(meetingOf({})).toEqual({ join: null, dialIn: [], notes: "" });
  });
});
