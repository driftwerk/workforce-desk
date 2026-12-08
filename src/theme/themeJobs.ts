import { useDeskJobs } from "../hub/deskJobs";
import { answerJob } from "./proposals";

const JOBS = "/api/me/desk-theme-jobs";

/** Keeps every workspace Desk is signed in to handing it the person's
 *  agents' `theme.*` calls. A proposal is saved here, by Desk, as a proposal
 *  only. */
export const useThemeJobs = (): void => useDeskJobs(JOBS, answerJob);
