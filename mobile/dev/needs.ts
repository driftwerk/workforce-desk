import type { Need } from "../../src/hub/types";
import { item, need, request, sam } from "./data";
import type { Person } from "./hub";
import type { RemoteHub } from "./remote";

const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
const DAY = 24 * 60;

const runs = (id: string, command: string, minutes: number): Need =>
  need(id, {
    ask: `Run ${command}?`,
    who: { kind: "session", id, name: id, engine: "claude" },
    request: request(command),
    since: ago(minutes),
    answer: { kind: "decide", at: { kind: "session", sessionId: id, approvalId: id } },
  });

/** Something of every kind, older and put off too. */
export const many = (): Person => {
  const was = sam();
  return {
    ...was,
    needs: [
      ...was.needs,
      runs("search-index", "gh pr merge 341 --squash --match-head-commit 4fbea12c", 12),
      runs("release-notes", "cd site && npm run build && rsync -a dist/ web-01:/srv/site/", 25),
      need("newsletter", { ask: "send the autumn newsletter to 1,204 people", since: ago(2 * DAY) }),
    ],
    setAside: [need("shops", { kind: "question", ask: "Which of the two shop lists should I start from?", who: { kind: "agent", id: "scout", name: "Scout", engine: null }, answer: { kind: "reply" }, since: ago(70) })],
    items: [
      ...was.items,
      item("auditors", { kind: "followup", title: "Reply to [the auditors](https://example.com/audit) about March", source: "Desk", since: ago(140), forYou: true }),
      item("notes", { kind: "promise", title: "Send Robin the notes from Monday", source: "Slack", since: ago(300), forYou: true }),
      item("invoice", { kind: "email", title: "Priya asks which invoice is the **final** one", source: "Email", since: ago(45), choices: [{ label: "The one from Friday", suggested: true }] }),
      item("standup", { kind: "invite", title: "Move the stand-up to 10:00?", source: "Calendar", since: ago(200), choices: [{ label: "Yes", suggested: true }, { label: "No", suggested: false }] }),
      item("domain", { kind: "ticket", title: "Renew the shop’s domain", source: "Tickets", since: ago(5 * DAY), forYou: true }),
      item("rename", { title: "Rename the billing service?", source: "Desk", state: "snoozed", snoozedUntil: ago(-DAY), since: ago(400) }),
    ],
  };
};

/** Has something wait on the person in a workspace. */
export const waitsAt = (hub: RemoteHub): RemoteHub =>
  Object.assign(hub, {
    needs: [
      runs("deploy", "git push --force origin staging", 8),
      need("brief", { kind: "question", ask: "Which of the three drafts goes to the printer?", who: { kind: "agent", id: "scout", name: "Scout", engine: null }, answer: { kind: "reply" }, since: ago(95) }),
    ],
  });
