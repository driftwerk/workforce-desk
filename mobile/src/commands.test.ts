import { describe, expect, it } from "vitest";
import { COMMANDS, CONFIGS, isCommand } from "./commands";

/** The hub's own reading of commands. */
const ofHub = async (): Promise<string> => {
  const fsName = "node:fs";
  const { readFileSync } = (await import(/* @vite-ignore */ fsName)) as { readFileSync(p: string, encoding: string): string };
  return readFileSync("../workforce-public-desk/crates/hub/src/commands.rs", "utf8");
};

describe("a command", () => {
  it.each(["/new", " /status", "/new is broken", "/MODEL gpt/5", "cmd: status", "CMD:help", "/?", "/config save", "/config/a save", "/save-config agent"])("is: %s", (text) => {
    expect(isCommand(text)).toBe(true);
  });

  it.each(["/tmp is full", "/etc/hosts looks wrong", "/config/app.toml looks wrong", "/config", "/ is full", "/ new", "/tmp/", "/stauts", "cmd: what is this?", "What does cmd: do?", "and/or", ""])("isn’t: %s", (text) => {
    expect(isCommand(text)).toBe(false);
  });

  // Only there is the hub sure to be beside this repository, and at hub.ref.
  it.runIf(import.meta.env.CI)("begins as the hub at hub.ref reads them, no more and no fewer", async () => {
    const read = /^pub fn parse_command\(.*?^}/ms.exec(await ofHub())![0];
    const arms = [...read.matchAll(/^ {8}(?:"\/|cmd if ).*?=>/gm)].map(([arm]) => arm);
    const named = (which: (arm: string) => boolean) => new Set(arms.filter(which).flatMap((arm) => [...arm.matchAll(/"\/([^"]+)"/g)].map((m) => m[1]!)));
    const isConfig = (arm: string) => arm.includes("cmd if ");
    expect(named((arm) => !isConfig(arm))).toEqual(COMMANDS);
    expect([...named(isConfig)]).toEqual(CONFIGS);
  });
});
