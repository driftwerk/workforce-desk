import { hubCall } from "./client";
import type { HubRef } from "./net";

// The helpers you let read your bank (DW-1084), as the hub keeps them:
// each with the accounts you ticked for it, to revoke. A hub that keeps
// them says `desk.bank_skills` on its link.

export const BANK_SKILLS_FEATURE = "desk.bank_skills";

/** One account a helper may read, as its card named it. */
export interface TickedAccount {
  connection: string;
  account: string;
  label: string;
}

/** A helper you let read your bank. */
export interface BankSkill {
  skill: string;
  accounts: TickedAccount[];
  granted_at: string;
  last_read_at: string | null;
}

const PATH = "/api/desk/bank/skills";

/** The helpers that read your bank on `hub`. */
export const bankSkillsOf = (hub: HubRef) => ({
  list: async (): Promise<BankSkill[]> => (await hubCall<{ skills: BankSkill[] }>(hub, "GET", PATH)).skills,
  revoke: async (skill: string): Promise<void> => {
    await hubCall(hub, "DELETE", `${PATH}/${encodeURIComponent(skill)}`);
  },
});
