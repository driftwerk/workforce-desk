import { openAgentSettings } from "../rooms/AgentPanel";
import { useUi } from "../shell/ui";
import { openSettingsAt } from "../ui/problem";
import { ProblemNote } from "../ui/ProblemNote";
import { cloudVoiceProblem } from "./cloudVoice";
import { useVoiceStore } from "./store";
import { useAgentName } from "./TalkPill";

/** Opens agent `key`'s How they sound, or Settings → Voice when whose voice
 *  failed isn't known. */
export const pickVoiceFor = (key: string | null): void => {
  if (!key) return openSettingsAt("voices");
  useUi.getState().closeSettings();
  openAgentSettings(key);
  // The section is there once the agent's Settings tab has drawn.
  requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById("sound")?.scrollIntoView({ block: "start" })));
};

const dismiss = () => useVoiceStore.setState({ cloudVoice: null });

/** A cloud voice that couldn't speak, said once in plain words — whose it
 *  was and why — with the fix, instead of Kokoro taking over unsaid. */
export function CloudVoiceNote() {
  const failed = useVoiceStore((s) => s.cloudVoice);
  const name = useAgentName(failed?.agent ?? null);
  if (!failed) return null;
  const problem = cloudVoiceProblem(failed, name, {
    pickVoice: () => pickVoiceFor(failed.agent),
    addKey: () => openSettingsAt("voices"),
  });
  return (
    <div className="toast toast-error toast-problem" role="alert">
      <ProblemNote problem={problem} onDone={dismiss} />
    </div>
  );
}
