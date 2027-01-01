/** The first words of what a hub answers itself, as its `parse_command` has
 *  them (crates/hub/src/commands.rs), which commands.test.ts holds these to. */
export const COMMANDS: ReadonlySet<string> = new Set(
  `new n reset r clear status s progress sitrep update wtf compact gc context ctx help h ? model m health wake w heartbeat hb
   select-agent sa tools t secret endpoint endpoints ep skill skills workflow wf playbook playbooks monitor monitors use mcp
   remote-mcp env asks`.split(/\s+/),
);

/** What the first word of one that saves the configuration begins with. */
export const CONFIGS = ["config", "save-config"];

/** Whether a hub answers `text` itself, where files go with it: a sentence
 *  that begins with a path goes to the agent, as does a misspelt command. */
export const isCommand = (text: string): boolean => {
  const [, word = "", rest = ""] = /^(?:\/|cmd:\s*)(\S+)\s*(.*)/is.exec(text.trim()) ?? [];
  const name = word.toLowerCase();
  if (CONFIGS.some((config) => name.startsWith(config))) return name === "save-config" || rest.startsWith("save");
  return COMMANDS.has(name);
};
