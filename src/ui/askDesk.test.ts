import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HubAccount } from "../chat/types";

const kept = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../restore/boot", () => ({
  deskState: { get: (k: string) => kept.get(k), set: (k: string, v: unknown) => void kept.set(k, v), remove: (k: string) => void kept.delete(k) },
}));
const opened = vi.hoisted(() => [] as string[]);
vi.mock("../overview/people", async (original) => ({
  ...(await original<typeof import("../overview/people")>()),
  openLocalDm: (id: string) => void opened.push(id),
}));

const { useChat } = await import("../chat/store");
const { useOverview } = await import("../overview/store");
const { agentKey } = await import("../chat/types");
const { draftKey } = await import("../restore/drafts");
const { writeToDesk } = await import("./askDesk");

const local = { id: "me", url: "http://me", label: "This computer", local: true } as HubAccount;
const box = draftKey.dm(agentKey({ hubId: "me", id: "desk" }));

beforeEach(() => {
  kept.clear();
  opened.length = 0;
  useChat.setState({ hubs: [local] });
  useOverview.setState({ manager: { agentId: "desk", level: "suggest" } } as never);
});

describe("writing to Desk", () => {
  it("puts the text in the box of Desk's chat, after what is there, and opens it", () => {
    expect(writeToDesk("About “Dentist”: ")).toBe(true);
    expect(kept.get(box)).toBe("About “Dentist”: ");
    kept.set(box, "Half a thought\n");
    writeToDesk("About “Launch”: ");
    expect(kept.get(box)).toBe("Half a thought\n\nAbout “Launch”: ");
    expect(opened).toEqual(["desk", "desk"]);
  });

  it("says when there's no Desk agent to write to", () => {
    useOverview.setState({ manager: null } as never);
    expect(writeToDesk("About “Dentist”: ")).toBe(false);
    expect(opened).toEqual([]);
  });
});
