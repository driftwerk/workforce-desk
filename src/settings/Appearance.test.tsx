import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { open } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { writeTheme } from "../platform";
import { NIGHT } from "../theme/builtin";
import { useThemeStore } from "../theme/store";
import { parseTheme } from "../theme/toml";
import { derive, TOKENS } from "../theme/tokens";
import { Appearance } from "./Appearance";
import { applyEdit, DERIVED, isBuiltin, uniqueId } from "./editing";

vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  proposalFiles: vi.fn(() => Promise.resolve([])),
  writeTheme: vi.fn(() => Promise.resolve()),
  revealThemes: vi.fn(() => Promise.resolve()),
  systemFonts: vi.fn(() => Promise.resolve(["Georgia", "Menlo"])),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ readTextFile: vi.fn(), writeTextFile: vi.fn() }));

const written = () => vi.mocked(writeTheme).mock.calls;

beforeEach(() => {
  useThemeStore.setState({ choice: "night", custom: [], systemDark: true });
  vi.mocked(writeTheme).mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Appearance", () => {
  it("offers every colour a theme derives", () => {
    const set = ["bg", "text", "signal"];
    expect(DERIVED.map(([t]) => t).sort()).toEqual(TOKENS.filter((t) => !set.includes(t)).sort());
  });

  it("editing a built-in theme saves an editable copy", () => {
    vi.useFakeTimers();
    render(<Appearance />);
    fireEvent.click(screen.getByRole("button", { name: "Plum" }));

    const { choice, custom } = useThemeStore.getState();
    expect(custom.map((t) => t.id)).toEqual(["night-copy"]);
    expect(choice).toBe("night-copy");
    expect(writeTheme).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(300));
    expect(written()).toHaveLength(1);
    const [id, source] = written()[0]!;
    expect(isBuiltin(id)).toBe(false);
    const saved = parseTheme(id, source);
    expect([saved.name, saved.background, saved.signal]).toEqual(["Night copy", "#1A1423", NIGHT.signal]);
    expect(derive(saved).colors.surface).not.toBe(derive(NIGHT).colors.surface);
    expect(screen.getByLabelText("Theme file").textContent).toBe(source);
  });

  it("edits in quick succession are one write to the same file", () => {
    vi.useFakeTimers();
    render(<Appearance />);
    fireEvent.click(screen.getByRole("radio", { name: "Compact" }));
    fireEvent.click(screen.getByRole("radio", { name: "Round" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Moss" } });
    act(() => vi.advanceTimersByTime(300));

    expect(written()).toHaveLength(1);
    const [id, source] = written()[0]!;
    const saved = parseTheme(id, source);
    expect([id, saved.name, saved.density, saved.corners]).toEqual(["night-copy", "Moss", "compact", "round"]);
    expect(derive(saved).colors.surface).toBe(derive(NIGHT).colors.surface);
  });

  it("a token override can be set and cleared", () => {
    vi.useFakeTimers();
    render(<Appearance />);
    fireEvent.click(screen.getByRole("button", { name: "Plum" }));
    fireEvent.click(screen.getByRole("button", { name: "needs you" }));
    fireEvent.change(screen.getByLabelText("blocked colour"), { target: { value: "#ff0000" } });
    expect(useThemeStore.getState().custom[0]?.overrides.blocked).toBe("#FF0000");
    fireEvent.click(screen.getByRole("button", { name: "Clear override" }));
    expect(useThemeStore.getState().custom[0]?.overrides.blocked).toBeUndefined();
  });

  it("a shadow, lift or edge takes a colour with alpha, and a picked one shows", () => {
    render(<Appearance />);
    fireEvent.click(screen.getByRole("button", { name: "shadow" }));
    fireEvent.change(screen.getByLabelText("shadow colour"), { target: { value: "#3C341E38" } });
    expect(useThemeStore.getState().custom[0]?.overrides.shadow).toBe("#3C341E38");
    // The picker sets the colour and keeps the alpha.
    fireEvent.change(screen.getByLabelText("shadow colour picker"), { target: { value: "#102030" } });
    expect(useThemeStore.getState().custom[0]?.overrides.shadow).toBe("#10203038");
    // Night's lift is transparent: one picked for it is opaque.
    fireEvent.click(screen.getByRole("button", { name: "lift" }));
    fireEvent.change(screen.getByLabelText("lift colour picker"), { target: { value: "#102030" } });
    expect(useThemeStore.getState().custom[0]?.overrides.lift).toBe("#102030FF");
    // Text never takes alpha.
    fireEvent.click(screen.getByRole("button", { name: "muted" }));
    fireEvent.change(screen.getByLabelText("muted colour"), { target: { value: "#10203040" } });
    expect(useThemeStore.getState().custom[0]?.overrides.muted).toBe(NIGHT.overrides.muted);
  });

  it("offers signals that read on the background: brights on a dark one, deep ones on a light one", () => {
    render(<Appearance />);
    expect(screen.getByRole("button", { name: "Signal" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Paper" }));
    expect(screen.queryByRole("button", { name: "Signal" })).toBeNull();
    for (const name of ["Olive", "Sky", "Ember", "Lavender", "Rose"]) expect(screen.getByRole("button", { name })).toBeTruthy();
  });

  it("offers the text that reads where a pair falls short, and sets it", () => {
    const pink = { ...NIGHT, id: "pink", name: "Pink", signal: "#FF6B9A", overrides: {} };
    useThemeStore.setState({ choice: "pink", custom: [pink] });
    render(<Appearance />);
    // White on the pink signal is 3.0:1 by Desk's fixed rule.
    fireEvent.click(screen.getByRole("button", { name: "Use readable text: Button text on signal" }));
    expect(useThemeStore.getState().custom.find((t) => t.id === "pink")?.overrides.onSignal).toBe("#161714");
    expect(screen.queryByRole("button", { name: /^Use readable text/ })).toBeNull();
  });

  it("closing the screen saves a pending edit", () => {
    vi.useFakeTimers();
    const view = render(<Appearance />);
    fireEvent.click(screen.getByRole("button", { name: "Mist" }));
    view.unmount();
    expect(written().map(([id]) => id)).toEqual(["night-copy"]);
  });

  it("imports a theme under a name no built-in uses", async () => {
    vi.mocked(open).mockResolvedValue("/Users/k/Downloads/Night");
    vi.mocked(readTextFile).mockResolvedValue("background = 1e1e2e\nforeground = cdd6f4\npalette = 4=#89b4fa\n");
    render(<Appearance />);
    fireEvent.click(screen.getByRole("button", { name: "Import…" }));

    await waitFor(() => expect(writeTheme).toHaveBeenCalled());
    const [id, source] = written()[0]!;
    expect(id).toBe("night-2");
    expect(useThemeStore.getState().choice).toBe("night-2");
    expect(parseTheme(id, source)).toMatchObject({ name: "Night", background: "#1E1E2E", signal: "#89B4FA" });
  });
});

describe("theme edits", () => {
  it("never reuses a built-in id or the system choice", () => {
    expect(uniqueId("Night", ["night", "day", "harbour"])).toBe("night-2");
    expect(uniqueId("System", [])).toBe("system-2");
  });

  it("clearing a built-in's text drops its pinned text colour", () => {
    const next = applyEdit(NIGHT, { text: undefined }, ["night"]);
    expect(next.overrides.text).toBeUndefined();
    expect(next.id).toBe("night-copy");
  });
});
