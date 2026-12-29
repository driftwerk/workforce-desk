import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HubMessage } from "../chat/history";
import { DESK_DM, threadChannel, type Agent } from "../chat/types";
import { announceElsewhere, bossTold, quickTold, readAloud, readUpdate } from "../voice/useVoice";
import { useDesk } from "../hub/store";
import { drainer } from "../rooms/engine";
import { deliveryNotice, handled, readDelivered } from "./follow";
import type { Delivered } from "./link";

vi.mock("../voice/useVoice", () => ({
  announceElsewhere: vi.fn(() => false),
  bossTold: vi.fn(() => false),
  quickTold: vi.fn(() => false),
  readAloud: vi.fn(),
  readUpdate: vi.fn(),
}));

const hub = { id: "hub-1", url: "http://hub" };
const allan: Agent = { hubId: "hub-1", id: "allan", name: "Allan", model: null, provider: null, isDefault: false };

const delivered = (over: Partial<Delivered> = {}): Delivered => ({
  agentId: "allan",
  channel: DESK_DM,
  sessionId: "s1",
  messageId: "m1",
  kind: "update",
  place: { kind: "dm" },
  spoken: false,
  ...over,
});

const told: HubMessage = { id: "m1", from: "agent", text: "The export is merged.", mark: { delivery: "update", told: true } };
const update: HubMessage = { id: "m1", from: "agent", text: "The export is merged.", mark: { delivery: "update" } };

beforeEach(() => {
  vi.mocked(bossTold).mockReset().mockReturnValue(false);
  vi.mocked(quickTold).mockReset().mockReturnValue(false);
  vi.mocked(readAloud).mockReset();
  vi.mocked(readUpdate).mockReset();
  vi.mocked(announceElsewhere).mockReset().mockReturnValue(false);
});

describe("reading a delivery aloud", () => {
  it("gives a boss's own words to you in its DM to what you said to it aloud", () => {
    vi.mocked(bossTold).mockReturnValue(true);
    readDelivered(hub, allan, delivered({ spoken: true }), told);
    expect(bossTold).toHaveBeenCalledWith("hub-1/allan", "m1", "The export is merged.");
    expect(readAloud).not.toHaveBeenCalled();
  });

  it("gives the closing words a boss's turn kept to what you said aloud once the hub told them you, and never its working note", () => {
    readDelivered(hub, allan, delivered({ messageId: "kept-1" }), { id: "kept-1", from: "agent", text: "Both wait on review.", mark: { told: true, turn: "c:2" } });
    expect(bossTold).toHaveBeenCalledWith("hub-1/allan", "kept-1", "Both wait on review.");
    vi.mocked(bossTold).mockClear();
    readDelivered(hub, allan, delivered({ messageId: "kept-2" }), { id: "kept-2", from: "agent", text: "Both wait on review.", mark: { turn: "c:3" } });
    expect(bossTold).not.toHaveBeenCalled();
  });

  it("gives a quick reply to what was said aloud in the DM or a thread of it, and reads it no other way once taken", () => {
    const quick: HubMessage = { id: "q1", from: "agent", text: "Prod is checked; staging is next.", mark: { delivery: "quick_reply", notify: true } };
    vi.mocked(quickTold).mockReturnValue(true);
    readDelivered(hub, allan, delivered({ kind: "quick_reply", messageId: "q1", spoken: true }), quick);
    readDelivered(hub, allan, delivered({ kind: "quick_reply", messageId: "q1", channel: threadChannel("p1") }), quick);
    expect(vi.mocked(quickTold).mock.calls).toEqual([
      ["hub-1/allan", "q1", "Prod is checked; staging is next."],
      ["hub-1/allan#p1", "q1", "Prod is checked; staging is next."],
    ]);
    expect(announceElsewhere).not.toHaveBeenCalled();
    expect(readAloud).not.toHaveBeenCalled();
    expect(readUpdate).not.toHaveBeenCalled();
  });

  it("reads a quick reply nothing said aloud waits on as it did before", () => {
    const quick: HubMessage = { id: "q1", from: "agent", text: "Prod is checked.", mark: { delivery: "quick_reply" } };
    readDelivered(hub, allan, delivered({ kind: "quick_reply", messageId: "q1", spoken: true }), quick);
    expect(readAloud).toHaveBeenCalledWith(allan, "Prod is checked.");
    readDelivered(hub, allan, delivered({ kind: "update" }), update);
    expect(quickTold).toHaveBeenCalledTimes(1);
  });

  it("reads what the hub says is to be heard when nothing said aloud waits on it", () => {
    readDelivered(hub, allan, delivered({ spoken: true }), told);
    expect(readAloud).toHaveBeenCalledWith(allan, "The export is merged.");
    readDelivered(hub, allan, delivered({ spoken: true }), update);
    expect(bossTold).toHaveBeenCalledTimes(1);
    expect(readAloud).toHaveBeenCalledTimes(2);
  });

  it("gives a boss's words in a thread, a work channel's among them, to what was said aloud there alone", () => {
    readDelivered(hub, allan, delivered({ channel: threadChannel("p1") }), told);
    expect(vi.mocked(bossTold).mock.calls).toEqual([["hub-1/allan#p1", "m1", "The export is merged."]]);
    expect(announceElsewhere).toHaveBeenCalledWith(allan, "hub-1/allan#p1", "update", told, "The export is merged.");
    expect(readAloud).not.toHaveBeenCalled();
  });

  it("leaves anything not to be heard or with no words unread", () => {
    readDelivered(hub, allan, delivered(), told);
    readDelivered(hub, allan, delivered({ spoken: true }), undefined);
    readDelivered(hub, allan, delivered({ spoken: true }), { ...told, text: "" });
    expect(bossTold).toHaveBeenCalledTimes(1);
    expect(readAloud).not.toHaveBeenCalled();
  });

  it("only announces what comes while you talk with its boss in another of its conversations", () => {
    vi.mocked(announceElsewhere).mockReturnValueOnce(true);
    readDelivered(hub, allan, delivered({ spoken: true, channel: threadChannel("p1") }), update);
    expect(readAloud).not.toHaveBeenCalled();
    expect(readUpdate).not.toHaveBeenCalled();
    readDelivered(hub, allan, delivered({ channel: "slack:C1" }), update);
    expect(announceElsewhere).toHaveBeenCalledTimes(1);
    expect(readUpdate).toHaveBeenCalledTimes(1);
  });

  it("offers what isn't to be heard, and isn't what was said aloud waits on, as an update", () => {
    readDelivered(hub, allan, delivered({ kind: "question" }), update);
    expect(readUpdate).toHaveBeenCalledWith(hub, allan, "question", update, "The export is merged.");
    vi.mocked(bossTold).mockReturnValue(true);
    readDelivered(hub, allan, delivered(), told);
    readDelivered(hub, allan, delivered({ spoken: true }), update);
    readDelivered(hub, allan, delivered(), { ...update, text: "" });
    expect(readUpdate).toHaveBeenCalledTimes(1);
  });
});

describe("taking in a delivery", () => {
  it("logs what went wrong in it and shows it as Desk's problem, never leaving it unhandled", async () => {
    vi.spyOn(drainer, "drain").mockResolvedValue(true);
    vi.spyOn(drainer, "said").mockImplementation(() => {
      throw new Error("The archive couldn’t be read.");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    useDesk.setState({ error: null });
    try {
      await expect(handled({ ...hub, label: "Driftwerk", local: false, revision: "t" }, delivered())).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith("couldn't take in what allan sent on Driftwerk:", expect.any(Error));
      expect(useDesk.getState().error).toMatchObject({ what: "taking in a new message" });
    } finally {
      vi.restoreAllMocks();
      useDesk.setState({ error: null });
    }
  });
});

describe("telling you of a quick reply", () => {
  const quick: HubMessage = { id: "m1", from: "agent", text: "Prod is checked; staging is next.", mark: { delivery: "quick_reply", notify: true } };

  it("names it a quick reply, for you, in the DM and in a thread of it", () => {
    for (const channel of [DESK_DM, threadChannel("p1")]) {
      expect(deliveryNotice(hub, delivered({ kind: "quick_reply", channel }), quick, "Allan")).toMatchObject({
        title: "Allan · Quick reply",
        urgency: "forYou",
        quiet: false,
        body: "Prod is checked; staging is next.",
      });
    }
  });
});

describe("a boss's working note", () => {
  const note: HubMessage = { id: "m1", from: "agent", text: "| PR | Checks |\n| --- | --- |\n| #4 | 9/12 |", mark: { note: true } };
  const card: HubMessage = { id: "m1", from: "agent", text: "Which branch?\n\n```wf-form\n{}\n```", mark: { note: true } };
  const yours: HubMessage = { id: "m1", from: "user", text: "ship it", mark: { note: true } };

  it("never tells you of it, in its DM or a thread of it, whatever its hub says of notifying", () => {
    for (const channel of [DESK_DM, threadChannel("p1")])
      for (const n of [note, { ...note, mark: { note: true, notify: true } }]) expect(deliveryNotice(hub, delivered({ kind: "notice", channel }), n, "Allan")).toBeNull();
  });

  it("tells you of its words to you, a card it carries, and your own words, as before", () => {
    expect(deliveryNotice(hub, delivered(), told, "Allan")).toMatchObject({ title: "Allan · Message", body: "The export is merged." });
    expect(deliveryNotice(hub, delivered({ kind: "question" }), card, "Allan")).toMatchObject({ body: "Which branch?" });
    expect(deliveryNotice(hub, delivered(), yours, "Allan")).not.toBeNull();
  });

  it("is never read aloud, said aloud or as an update", () => {
    readDelivered(hub, allan, delivered({ spoken: true }), note);
    readDelivered(hub, allan, delivered({ kind: "notice" }), note);
    readDelivered(hub, allan, delivered({ spoken: true, channel: threadChannel("p1") }), note);
    expect([bossTold, quickTold, announceElsewhere, readAloud, readUpdate].map((f) => vi.mocked(f).mock.calls.length)).toEqual([0, 0, 0, 0, 0]);
    readDelivered(hub, allan, delivered({ spoken: true }), card);
    expect(readAloud).toHaveBeenCalledWith(allan, card.text);
  });
});
