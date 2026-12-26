import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const emitTo = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@tauri-apps/api/event", () => ({ emitTo, listen: vi.fn(async () => () => {}) }));
vi.mock("../platform", async (real) => ({ ...(await real<object>()), inApp: true }));

const { useChat } = await import("../chat/store");
const { ELSEWHERE_EVENT } = await import("../grids/elsewhere");
const { useDesk } = await import("../hub/store");
const { useNeedsYou } = await import("../needs/store");
const { Answers } = await import("./Answers");

it("opens a request to talk in the main window from a grid's own window, which draws no Needs you", () => {
  useDesk.setState({ detached: true });
  useChat.setState({ hubs: [{ id: "home", label: "This computer", url: "http://home", local: true } as never] });
  render(<Answers id="t1" label="May they talk?" options={["Allow once", "Allow for this pair", "No"]} />);
  fireEvent.click(screen.getByRole("button", { name: "Open the request to allow it" }));
  expect(emitTo).toHaveBeenCalledWith("main", ELSEWHERE_EVENT, { kind: "need", hubId: "home", id: "t1" });
  expect(useNeedsYou.getState().picked).toBeNull();
});
