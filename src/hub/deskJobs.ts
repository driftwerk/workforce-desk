import { useEffect } from "react";
import { useChat } from "../chat/store";
import { workspaces, type HubAccount } from "../chat/types";
import { deskCall, HubError } from "./client";

/** A call an agent made that Desk does, as a hub hands it. */
export interface DeskJob<Kind extends string = string> {
  id: string;
  kind: Kind;
  agent: string;
  session?: string | null;
  input: unknown;
  at: string;
}

/** Desk's answer to a call: what the agent's tool returns, or why not. */
export interface DeskAnswer {
  ok: boolean;
  body: unknown;
}

/** Answers `job`, handed by hub `hub` (its id). */
export type AnswerJob<J extends DeskJob> = (hub: string, job: J) => Promise<DeskAnswer>;

/** How long a hub holds Desk's ask open for an agent's call. */
const HOLD_S = 25;
/** How long after a failed ask Desk asks again, at most. */
const MOST_BACKOFF_MS = 60_000;
/** A hub from before these calls is asked again this seldom. */
const OLD_HUB_MS = 10 * 60_000;
/** An empty answer sooner than this wasn't held open. */
const QUICK_MS = 1000;

/** Takes the calls hub `hub` hands Desk at `path` and answers each, until
 *  `stopped`. */
export const takeDeskJobs = <J extends DeskJob>(hub: HubAccount, path: string, answer: AnswerJob<J>, stopped: () => boolean): void => {
  let backoff = 1000;
  const loop = async () => {
    while (!stopped()) {
      try {
        const asked = Date.now();
        const { jobs } = await deskCall<{ jobs?: J[] }>(hub, "GET", `${path}?wait=${HOLD_S}`);
        backoff = 1000;
        // A hub (or something before it) that answers at once with nothing
        // isn't asked again at once.
        if (!jobs?.length && Date.now() - asked < QUICK_MS) await new Promise((r) => setTimeout(r, QUICK_MS * 2));
        // Answered even when stopped meanwhile: the hub handed them here.
        for (const job of jobs ?? []) {
          const answered = await answer(hub.id, job);
          // The agent may have stopped waiting: nothing more to do.
          await deskCall(hub, "POST", `${path}/${encodeURIComponent(job.id)}`, answered).catch(() => undefined);
        }
      } catch (e) {
        const wait = e instanceof HubError && e.status === 404 ? OLD_HUB_MS : backoff;
        backoff = Math.min(backoff * 2, MOST_BACKOFF_MS);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  };
  void loop();
};

/** Keeps every workspace Desk is signed in to (this computer's hub and the
 *  paired ones) handing it the calls at `path` of the person's agents there. */
export function useDeskJobs<J extends DeskJob>(path: string, answer: AnswerJob<J>): void {
  const key = useChat((s) =>
    workspaces(s.hubs)
      .map((h) => `${h.id}@${h.revision}`)
      .sort()
      .join(" "),
  );
  useEffect(() => {
    let stopped = false;
    for (const hub of workspaces(useChat.getState().hubs)) takeDeskJobs(hub, path, answer, () => stopped);
    return () => {
      stopped = true;
    };
  }, [key, path, answer]);
}
