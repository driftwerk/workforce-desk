import type { BossView } from "../../src/hub/types";

/** Who the person talks to in Chat. */
export type Boss = Pick<BossView, "agent" | "name"> & Partial<Pick<BossView, "state" | "paused">>;

/** The boss over everything in no group with a boss of its own. */
export const mainBoss = (bosses: readonly BossView[] | undefined): Boss | null => bosses?.find((b) => b.scope.kind === "ungrouped") ?? null;
