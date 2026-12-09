import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CopiedHint } from "./CopiedHint";
import { COPIED_FOR_MS, useCopyOnSelect } from "./copyOnSelect";

function Conversation() {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const copied = useCopyOnSelect(el);
  return (
    <>
      <CopiedHint at={copied} />
      <div ref={setEl} data-testid="convo">
        <p>The deploy finished at 07:40.</p>
        <textarea aria-label="Message" defaultValue="draft reply" />
      </div>
      <p>Outside the chat</p>
    </>
  );
}

const select = (from: Node, to: Node = from) => {
  const range = document.createRange();
  range.setStart(from, 0);
  range.setEnd(to, to.textContent?.length ?? 0);
  const s = window.getSelection()!;
  s.removeAllRanges();
  s.addRange(range);
};

const writeText = vi.fn(async () => undefined);
beforeEach(() => {
  writeText.mockClear();
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});
afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
});

describe("copy on select", () => {
  it("copies what the mouse selects in the conversation as the button is let go", async () => {
    render(<Conversation />);
    const line = screen.getByText(/The deploy finished/).firstChild!;
    select(line);
    fireEvent.mouseUp(screen.getByTestId("convo"), { button: 0 });
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("The deploy finished at 07:40."));
    // Said beside the pointer, for a moment.
    expect((await screen.findByRole("status")).textContent).toBe("Copied");
    await vi.waitFor(() => expect(screen.queryByRole("status")).toBeNull(), { timeout: COPIED_FOR_MS + 500 });
  });

  it("leaves a click, a drag out of the conversation, a field and the right button alone", async () => {
    render(<Conversation />);
    const convo = screen.getByTestId("convo");
    fireEvent.mouseUp(convo, { button: 0 });
    select(screen.getByText(/The deploy finished/).firstChild!, screen.getByText("Outside the chat").firstChild!);
    fireEvent.mouseUp(convo, { button: 0 });
    select(screen.getByText(/The deploy finished/).firstChild!);
    fireEvent.mouseUp(convo, { button: 2 });
    fireEvent.mouseUp(screen.getByRole("textbox", { name: "Message" }), { button: 0 });
    await Promise.resolve();
    expect(writeText).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
  });
});
