import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HubMessage } from "../chat/history";
import { threadChannel } from "../chat/thread";
import { DESK_DM, type Agent } from "../chat/types";
import { bossTold, readAloud } from "../voice/useVoice";
import { readDelivered } from "./follow";
import type { Delivered } from "./link";

vi.mock("../voice/useVoice", () => ({ bossTold: vi.fn(() => false), readAloud: vi.fn() }));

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
  vi.mocked(readAloud).mockReset();
});

describe("reading a delivery aloud", () => {
  it("gives a boss's own words to you in its DM to what you said to it aloud", () => {
    vi.mocked(bossTold).mockReturnValue(true);
    readDelivered(allan, delivered({ spoken: true }), told);
    expect(bossTold).toHaveBeenCalledWith("hub-1/allan", "m1", "The export is merged.");
    expect(readAloud).not.toHaveBeenCalled();
  });

  it("reads what the hub says is to be heard when nothing said aloud waits on it", () => {
    readDelivered(allan, delivered({ spoken: true }), told);
    expect(readAloud).toHaveBeenCalledWith(allan, "The export is merged.");
    readDelivered(allan, delivered({ spoken: true }), update);
    expect(bossTold).toHaveBeenCalledTimes(1);
    expect(readAloud).toHaveBeenCalledTimes(2);
  });

  it("leaves a boss's words in a thread, and anything not to be heard or with no words, unread", () => {
    readDelivered(allan, delivered({ channel: threadChannel("p1") }), told);
    readDelivered(allan, delivered(), told);
    readDelivered(allan, delivered({ spoken: true }), undefined);
    readDelivered(allan, delivered({ spoken: true }), { ...told, text: "" });
    expect(bossTold).toHaveBeenCalledTimes(1);
    expect(readAloud).not.toHaveBeenCalled();
  });
});
