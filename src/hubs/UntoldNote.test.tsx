import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { phonesUntold } from "../platform";
import { deskState } from "../restore/boot";
import { useUi } from "../shell/ui";
import { UntoldNote } from "./UntoldNote";

vi.mock("../platform", async (all) => ({ ...(await all<object>()), phonesUntold: vi.fn(async () => []) }));

const phone = (label: string) => ({ label, url: `https://${label.toLowerCase()}.example.com`, phones: ["Sam’s iPhone"] });

beforeEach(() => {
  deskState.remove("hubs.untold");
  useUi.setState({ settings: null });
});
afterEach(cleanup);

it("says each workspace that may still have a removed phone, until it is read", async () => {
  vi.mocked(phonesUntold).mockResolvedValueOnce([phone("Acme"), phone("Globex")]);
  render(<UntoldNote />);
  for (const label of ["Acme", "Globex"]) {
    expect((await screen.findByRole("alert")).textContent).toContain(`Sam’s iPhone may still be signed in to ${label}, which couldn’t be told.`);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  }
  expect(screen.queryByRole("alert")).toBeNull();
  expect(deskState.get("hubs.untold")).toEqual([]);
});

it("leaves it to Settings while that is open", async () => {
  deskState.set("hubs.untold", [{ ...phone("Acme"), phonesOnly: true }, phone("Globex")]);
  render(<UntoldNote />);
  expect((await screen.findByRole("alert")).textContent).toContain("Acme");
  act(() => useUi.setState({ settings: "hubs" as never }));
  expect(screen.queryByRole("alert")).toBeNull();
  deskState.set("hubs.untold", [phone("Globex")]);
  await act(async () => useUi.setState({ settings: null }));
  expect(screen.queryByRole("alert")).toBeNull();
});
