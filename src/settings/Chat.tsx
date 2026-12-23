import { useShallow } from "zustand/react/shallow";
import { useChat } from "../chat/store";
import { agentKey } from "../chat/types";
import { WORKING_NOTES, workingNotesOf } from "../crew/cadence";
import { Choices } from "../crew/Updates";
import { setUpdatesShown } from "../crew/updatesShown";
import { useOverview } from "../overview/store";
import { openAgent } from "../rooms/AgentPanel";
import { useBossUpdates } from "../rooms/bossState";
import { useUi } from "../shell/ui";
import { SwitchRow } from "../ui/SwitchRow";
import { ACTIVITY_CHOICES } from "./chatActivity";
import { stopShowingImagesFrom, useSettings } from "./store";

const CHOICES = ACTIVITY_CHOICES.map((c) => (c.key === "normal" ? { ...c, title: `${c.title} (default)` } : c));

export function Chat() {
  const { emoticons, imageSites, chatActivity, set } = useSettings(
    useShallow((s) => ({ emoticons: s.emoticons, imageSites: s.imageSites, chatActivity: s.chatActivity, set: s.set })),
  );
  return (
    <section className="settings-pane" aria-label="Chat">
      <h1 className="display-lg">Chat</h1>
      <section className="prov-section" aria-label="Activity while agents work">
        <h2 className="field-label">Activity while agents work</h2>
        <span className="muted small">What you see while an agent thinks, reads and runs things. In every choice the chat and the message box stay still.</span>
        <Choices
          label="Activity while agents work"
          choices={CHOICES}
          chosen={chatActivity}
          onPick={(chatActivity) => set({ chatActivity })}
          className="upd-presets upd-presets-wide"
        />
        <span className="small faint">Details are always one click away: click the activity line, or a “Thought for…” chip, to open the steps beside the chat.</span>
        <BossNotes />
      </section>
      <SwitchRow
        label="Turn emoticons into emoji as you type"
        sub={
          "<3 becomes ❤️ and :) becomes 🙂 once you type a space or punctuation after them, or send. Never in code or a link; Backspace straight after puts back what you typed. :shortcodes like :tada: and the emoji button work either way."
        }
        on={emoticons}
        onChange={(on) => set({ emoticons: on })}
      />
      <section className="prov-section" aria-label="Pictures from the web">
        <h2 className="field-label">Pictures from the web</h2>
        <span className="muted small">
          A picture an agent links to waits for you to click Show image, and Desk fetches it then. Showing one tells its
          site your IP address. Pictures from these sites show straight away (up to ten a message):
        </span>
        {imageSites.length ? (
          <ul className="image-sites" aria-label="Sites whose pictures always show">
            {imageSites.map((site) => (
              <li key={site} className="image-site">
                <span>{site}</span>
                <button
                  type="button"
                  className="btn att-btn"
                  aria-label={`Stop always showing pictures from ${site}`}
                  onClick={() => stopShowingImagesFrom(site)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <span className="small faint">None yet. Choose “Always show from this site” under a picture to add one.</span>
        )}
        <span className="small faint">
          Best left off: sites where anyone can post a picture (image hosts, forums, chat apps), since then anyone can
          choose what Desk fetches.
        </span>
      </section>
    </section>
  );
}

/** Where a boss's working notes in its chat are chosen: its Updates, beside
 *  its chat, with what it is set to now. */
function BossNotes() {
  const agentId = useOverview((s) => s.manager?.agentId ?? null);
  const { hub, boss } = useChat(
    useShallow((s) => {
      const hub = s.hubs.find((h) => h.local);
      return { hub, boss: hub && agentId ? s.roster.find((a) => a.hubId === hub.id && a.id === agentId) : undefined };
    }),
  );
  const key = boss ? agentKey(boss) : null;
  const notes = workingNotesOf(useBossUpdates(key, hub, boss?.id, !!boss));
  if (!boss || !key) return null;
  const chosen = WORKING_NOTES.find((n) => n.key === notes);
  const open = () => {
    setUpdatesShown(key, true);
    useUi.getState().setAgentTab(key, "chat");
    useUi.getState().closeSettings();
    openAgent(key);
  };
  return (
    <p className="small muted">
      <span className="strong">Boss chats.</span> Which of a boss’s working notes appear in its chat is set on that boss’s Updates
      page{chosen ? `. ${boss.name}: ${chosen.title}` : ""}.{" "}
      <button type="button" className="link small" onClick={open}>
        Open {boss.name}’s Updates ›
      </button>
    </p>
  );
}
