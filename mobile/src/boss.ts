import type { BossView } from "../../src/hub/types";

/** Who the person talks to in Chat. */
export type Boss = Pick<BossView, "agent" | "name"> & Partial<Pick<BossView, "state" | "paused">>;

/** The boss over everything in no group with a boss of its own. */
export const mainBoss = (bosses: readonly BossView[] | undefined): Boss | null => bosses?.find((b) => b.scope.kind === "ungrouped") ?? null;

/** Who answers the person: the main boss, else their `own` agent where it
 *  is a boss. */
export const bossOf = (bosses: readonly BossView[] | undefined, own: string | null | undefined): Boss | null =>
  mainBoss(bosses) ?? bosses?.find((b) => b.agent === own) ?? null;
