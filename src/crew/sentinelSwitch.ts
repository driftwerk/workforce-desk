import { useCallback, useEffect, useRef, useState } from "react";
import type { HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import { actsOnItsOwn, type ActsOnItsOwn } from "../hub/asks";
import { plainError } from "../ui/plainError";

/** What the agent's hub said of its switch: its answer, 404 (`unshown`),
 *  or why it couldn't be read. */
export type SwitchRead = { state: "reading" } | { state: "read"; answer: ActsOnItsOwn } | { state: "unshown" } | { state: "failed"; problem: string };

/** Why reading from the hub failed: it answered 404, or why. */
export const unread = (e: unknown): { state: "unshown" } | { state: "failed"; problem: string } =>
  e instanceof HubError && e.status === 404 ? { state: "unshown" } : { state: "failed", problem: plainError(e) };

/** A refusal of a change in the person's words. */
const refused = (e: unknown): string => (e instanceof HubError && (e.status === 401 || e.status === 403) ? "Only its owner or an admin can change this." : plainError(e));

/** `agentId`'s switch on `hub` (`/sentinel-asks`), read while `on` and
 *  changed a part at a time: what was read, a way to read it again, whether
 *  a change is being saved, why the last one was refused, and `change`,
 *  which sends one and keeps `patch` once the hub took it. Answers that
 *  arrive after the agent or hub changed are dropped. */
export function useSentinelSwitch(hub: HubAccount, agentId: string, on = true) {
  const [read, setRead] = useState<SwitchRead>({ state: "reading" });
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const shownFor = useRef(0);

  const load = useCallback(async () => {
    const shown = shownFor.current;
    const next: SwitchRead = await actsOnItsOwn(hub, agentId).then((answer): SwitchRead => ({ state: "read", answer }), unread);
    if (shown === shownFor.current) setRead(next);
  }, [hub, agentId]);

  useEffect(() => {
    if (!on) return;
    setRead({ state: "reading" });
    setProblem(null);
    void load();
    return () => {
      shownFor.current++;
    };
  }, [load, on]);

  const change = async (patch: Partial<ActsOnItsOwn>, send: () => Promise<void>) => {
    if (read.state !== "read" || saving) return;
    const shown = shownFor.current;
    setSaving(true);
    setProblem(null);
    try {
      await send();
      if (shown === shownFor.current) setRead((was) => (was.state === "read" ? { state: "read", answer: { ...was.answer, ...patch } } : was));
    } catch (e) {
      if (shown === shownFor.current) setProblem(refused(e));
    }
    if (shown === shownFor.current) setSaving(false);
  };

  return { read, load, saving, problem, change };
}
