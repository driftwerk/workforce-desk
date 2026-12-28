import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useUi } from "../shell/ui";
import { StartedChip, ThreadChip } from "./DmThread";

afterEach(cleanup);

describe("a DM message's thread chip", () => {
  it("shows who replied, how many, and when last", () => {
    const { container } = render(
      <ThreadChip agent="dw/desk" hub="dw" name="Desk" mine thread={{ parent: "k4", replies: 4, lastAt: "2026-11-12T16:38:00Z", authors: ["agent", "user"], working: false }} />,
    );
    expect(container.querySelectorAll(".thread-marks .mark")).toHaveLength(2);
    expect(screen.getByRole("button").textContent).toMatch(/4 replies last /);
  });

  it("shows no faces when the hub names no authors", () => {
    const { container } = render(
      <ThreadChip agent="dw/desk" hub="dw" name="Desk" mine thread={{ parent: "k4", replies: 1, lastAt: "", authors: [], working: true }} />,
    );
    expect(container.querySelector(".thread-marks")).toBeNull();
    expect(screen.getByRole("button").textContent).toBe("1 reply · working");
  });

  it("shows nothing for a thread with no reply in it", () => {
    const { container } = render(
      <ThreadChip agent="dw/desk" hub="dw" name="Desk" mine thread={{ parent: "k4", replies: 0, lastAt: "2026-11-12T16:38:00Z", authors: ["agent"], working: false }} />,
    );
    expect(container.textContent).toBe("");
  });

  it("shows only that the agent is replying under your message while no reply is in it", () => {
    render(<ThreadChip agent="dw/desk" hub="dw" name="Desk" mine thread={{ parent: "k4", replies: 0, lastAt: "", authors: ["agent"], working: true }} />);
    expect(screen.getByRole("button").textContent).toBe("Desk is replying");
    expect(screen.queryByText(/repl(y|ies) ·|Reply in thread/)).toBeNull();
  });

  it("shows nothing under the agent's own message while it works there with no reply", () => {
    const { container } = render(
      <ThreadChip agent="dw/desk" hub="dw" name="Desk" mine={false} thread={{ parent: "k4", replies: 0, lastAt: "", authors: [], working: true }} />,
    );
    expect(container.textContent).toBe("");
  });

  it("says it is the open thread", () => {
    useUi.getState().setDmThread("dw/desk", "k4");
    render(<ThreadChip agent="dw/desk" hub="dw" name="Desk" mine thread={{ parent: "k4", replies: 2, lastAt: "", authors: [], working: false }} />);
    expect(screen.getByRole("button").getAttribute("aria-current")).toBe("true");
    useUi.getState().setDmThread("dw/desk", null);
  });
});

describe("the chip under a message that started its own thread", () => {
  it("shows nothing while the thread has no reply and no one replies", () => {
    const { container } = render(<StartedChip agent="dw/desk" hub="dw" name="Desk" parent="k5" thread={{ parent: "k5", replies: 0, lastAt: "", authors: [], working: false }} />);
    expect(container.textContent).toBe("");
  });

  it("says only that the agent is replying while it works there with no reply", () => {
    render(<StartedChip agent="dw/desk" hub="dw" name="Desk" parent="k5" thread={{ parent: "k5", replies: 0, lastAt: "", authors: ["agent"], working: true }} />);
    expect(screen.getByRole("button").textContent).toBe("Desk is replying");
  });

  it("counts the thread's replies once it has one", () => {
    render(<StartedChip agent="dw/desk" hub="dw" name="Desk" parent="k5" thread={{ parent: "k5", replies: 1, lastAt: "", authors: ["agent"], working: false }} />);
    expect(screen.getByRole("button").textContent).toContain("1 reply");
  });
});
