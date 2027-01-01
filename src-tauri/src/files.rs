//! Desk's own files: `settings.json` and the themes folder (watched, so a
//! theme saved in any editor applies at once).

use std::path::Path;

use desk_core::Paths;
use eyre::Result;
use notify::{RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

/// A voice from any provider Desk speaks with.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VoiceSpec {
    pub provider: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice: Option<String>,
}

/// A voice someone added by its id (a cloned or community voice), named
/// as its provider calls it or as they chose.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CustomVoice {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// How new agents think: a provider, and optionally one of its models and
/// efforts (its defaults when unset).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BrainChoice {
    pub provider: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
}

/// A sidebar group: Desk's own, holding agents and sessions by key
/// (`agent:<hub>/<agent>`, `session:<id>`), kept as text the UI reads.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DeskGroup {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub collapsed: bool,
    #[serde(default)]
    pub items: Vec<String>,
}

/// Ungrouped: everything in no group, in this order first.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Ungrouped {
    #[serde(default)]
    pub collapsed: bool,
    #[serde(default)]
    pub items: Vec<String>,
}

fn default_voice() -> VoiceSpec {
    VoiceSpec {
        provider: "fish_audio".into(),
        model: None,
        voice: Some("802e3bc2b27e49c2995d23ef70e6ac89".into()),
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default = "default_theme")]
    pub theme: String,
    /// The sidebar chooser's theme, kept while Auto, Night or Day is on.
    /// Older Desks saved none, which the UI reads as Harbour.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theme_pick: Option<String>,
    /// Agents can be asked from Tuple calls.
    #[serde(default)]
    pub tuple: bool,
    /// How new agents on this computer think; unset means whichever plan is
    /// connected.
    #[serde(default)]
    pub new_agent: Option<BrainChoice>,
    /// Older Desks' plan (`claude` or `chatgpt`), read once into
    /// `new_agent` and never written again.
    #[serde(default, skip_serializing)]
    pub plan: Option<String>,
    /// The voice agents speak with unless they have their own.
    #[serde(default = "default_voice")]
    pub default_voice: VoiceSpec,
    /// Agents' own voices, by agent key (`hub/agent`).
    #[serde(default)]
    pub agent_voices: std::collections::BTreeMap<String, VoiceSpec>,
    /// Voices added by id, by provider (`fish_audio`, `elevenlabs`).
    #[serde(default)]
    pub custom_voices: std::collections::BTreeMap<String, Vec<CustomVoice>>,
    /// Wake-by-name and push-to-talk.
    #[serde(default)]
    pub voice: bool,
    /// Agents, by agent key, who answer in writing when talked to in their
    /// DM; the rest answer aloud.
    #[serde(default)]
    pub written_replies: Vec<String>,
    /// Agents, by agent key, whose DM starts a thread on each new message
    /// sent there, the agent answering in it.
    #[serde(default)]
    pub thread_replies: Vec<String>,
    /// Agents, by agent key, who are heard in more than English when
    /// talked to on this computer (Portuguese, Spanish, French…); the rest
    /// are heard in English.
    #[serde(default)]
    pub multilingual: Vec<String>,
    /// Agents, by agent key, talked to by someone learning a language (its
    /// code, "pt-BR"): what's said to them is heard by OpenAI, told so.
    #[serde(default)]
    pub learning: std::collections::BTreeMap<String, String>,
    /// How fast agents, by agent key, speak their replies, as a multiple of
    /// their voice's own pace; the rest speak at it.
    #[serde(default)]
    pub voice_speeds: std::collections::BTreeMap<String, f32>,
    /// How each agent's updates, by agent key, are read aloud, as Desk's
    /// window chooses and reads it; an agent with none has none read.
    #[serde(default)]
    pub spoken_updates: std::collections::BTreeMap<String, serde_json::Value>,
    /// Which voice engine: "cascade" (on-device), "gpt-live" or
    /// "gemini-live". Kept as text so a newer Desk's choice survives.
    #[serde(default = "default_voice_engine")]
    pub voice_engine: String,
    /// The microphone and speaker voice uses, echo cancelling, how readily
    /// speech is heard, and push to talk only. Older files have none: the
    /// system's devices, echo cancelled, as Desk always listened.
    #[serde(default)]
    pub audio: desk_voice::audio::AudioPrefs,
    /// When `audio` last changed (RFC 3339), so a window whose store is
    /// older never puts back a microphone the person moved away from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_at: Option<String>,
    /// The keyboard shortcuts chosen in place of their defaults, by id
    /// (`ask`, `newSession`), as the global-shortcut plugin reads them
    /// (`Control+Shift+Space`). Kept as text so a newer Desk's survive; the
    /// UI checks them and falls back to the defaults, which it owns.
    #[serde(default)]
    pub shortcuts: std::collections::BTreeMap<String, String>,
    /// The sidebar's groups, in order.
    #[serde(default)]
    pub groups: Vec<DeskGroup>,
    #[serde(default)]
    pub ungrouped: Ungrouped,
    /// Names given to sessions in Desk, by Desk session id.
    #[serde(default)]
    pub session_names: std::collections::BTreeMap<String, String>,
    /// The names agents had before a rename, by agent key (`hub/agent`): an
    /// `@` by one of them still reaches the agent.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub former_names: std::collections::BTreeMap<String, Vec<String>>,
    /// The groups and names above were handed to the local hub, which
    /// keeps them from then on; they stay here for a hub that can't.
    #[serde(default)]
    pub layout_on_hub: bool,
    /// The hubs, by id, whose agents' `agent_voices` and `voice_speeds` were
    /// moved to the local hub, which keeps them from then on; its own id
    /// stands for `default_voice` and `custom_voices` too. They stay here, as
    /// they were, for an older Desk.
    #[serde(default, deserialize_with = "ids_or_none")]
    pub voices_on_hub: std::collections::BTreeSet<String>,
    /// Emoticons typed in a message (`<3`, `:)`) become emoji. On unless
    /// turned off, older files included.
    #[serde(default = "default_true")]
    pub emoticons: bool,
    /// What a chat shows while its agent works: `quiet`, `normal` or
    /// `everything`. Kept as text so a newer Desk's choice survives; the UI
    /// reads anything else as `normal`.
    #[serde(default = "default_chat_activity")]
    pub chat_activity: String,
    /// Sites (host names, lowercased) whose pictures in agent markdown are
    /// shown without a click; the rest wait for "Show image".
    #[serde(default)]
    pub image_sites: Vec<String>,
    /// A face that talks and listens while voice is on. Off unless
    /// turned on.
    #[serde(default)]
    pub talking_head: bool,
    /// The name of the talking head's model, a `.vrm` file Desk keeps its
    /// own copy of; Desk's own drawing when none is chosen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub talking_head_model: Option<String>,
    /// Agents' own talking head models, by agent key: the name of each
    /// `.vrm` file Desk keeps its own copy of.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub talking_head_models: std::collections::BTreeMap<String, String>,
    /// Older Desks' hold-to-talk and Ask anyone keys, read once into
    /// `shortcuts` and never written again.
    #[serde(default, skip_serializing)]
    pub push_to_talk_shortcut: Option<String>,
    #[serde(default, skip_serializing)]
    pub ask_shortcut: Option<String>,
    /// Where the first-run setup stands: whether it has been offered, closed,
    /// and the steps skipped. Older files have none (never offered).
    #[serde(default)]
    pub setup: Setup,
    /// Which builds Desk updates to: `stable`, or `nightly` for a build of
    /// each day's changes too (`updates::Channel`). Kept as text; anything
    /// but `nightly` is Stable.
    #[serde(default = "default_update_channel")]
    pub update_channel: String,
    /// How each agent's reminders and scheduled jobs ring, by agent key;
    /// what one leaves out rings as Desk's own, and a reminder or job may
    /// say otherwise.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub agent_alarms: std::collections::BTreeMap<String, AgentAlarm>,
    /// How each agent's notifications show on this computer, by agent key;
    /// what one leaves out shows as Desk's own.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub agent_notices: std::collections::BTreeMap<String, AgentNotice>,
}

/// How one agent's notifications show on this computer, and whether a
/// system notification goes with them: each setting left out is Desk's
/// own. Kept as text, as an [`AgentAlarm`]'s are.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentNotice {
    /// Whether they pop up in Desk at all.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ring: Option<bool>,
    /// Whether a system notification goes with them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screen: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub over_full_screen: Option<bool>,
    /// `tone`, `voice` or `silent`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sound: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone: Option<String>,
}

/// How one agent's alarms ring: each setting left out is Desk's own. Its
/// choices are kept as text so a newer Desk's survive; the UI checks them.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentAlarm {
    /// Whether its reminders and jobs ring at all.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ring: Option<bool>,
    /// Where on the screen it shows (`top_right`, `center`, …).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position: Option<String>,
    /// `compact`, `regular` or `large`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<String>,
    /// Which screen: `active`, `desk` or `every`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screen: Option<String>,
    /// Whether it shows over an app in full screen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub over_full_screen: Option<bool>,
    /// `tone`, `voice`, `tone_then_voice` or `silent`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sound: Option<String>,
    /// Which tone (`bell`, `chime`, …).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone: Option<String>,
    /// Whether it starts soft and gets louder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub louder: Option<bool>,
    /// What the voice says: `title_and_note`, `title` or `words`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub says: Option<String>,
    /// How long it goes on sounding; 0 rings once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat_minutes: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snooze_minutes: Option<u32>,
    /// How many times it can be snoozed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snoozes: Option<u32>,
}

/// The first-run setup's progress, kept so it can be picked up again.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    /// It has been offered once; it isn't opened by itself again.
    #[serde(default)]
    pub started: bool,
    /// The person closed it; it shows again only when reopened.
    #[serde(default)]
    pub closed: bool,
    /// Steps skipped, by id (`plan`, `helper`, …). Kept as text so a newer
    /// Desk's steps survive.
    #[serde(default)]
    pub skipped: Vec<String>,
    /// When it last changed (RFC 3339): of two windows' writes, the later
    /// one's setup is kept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
}

/// A list of ids; anything else counts as none, never as a file that can't
/// be read.
fn ids_or_none<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<std::collections::BTreeSet<String>, D::Error> {
    let value = serde_json::Value::deserialize(d)?;
    Ok(serde_json::from_value(value).unwrap_or_default())
}

fn default_theme() -> String {
    "system".into()
}

fn default_voice_engine() -> String {
    "cascade".into()
}

fn default_update_channel() -> String {
    "stable".into()
}

fn default_chat_activity() -> String {
    "normal".into()
}

fn default_true() -> bool {
    true
}

/// Hold to talk's default, then and now.
const PUSH_TO_TALK_DEFAULT: &str = "Control+Shift+Space";
/// Ask anyone's old default, which launchers like Raycast and Alfred take.
const OLD_ASK_DEFAULT: &str = "Alt+Space";
/// Ask anyone's default now (the UI's `DEFAULT_SHORTCUTS.ask`).
const ASK_DEFAULT: &str = "Control+Shift+K";

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: default_theme(),
            theme_pick: None,
            tuple: false,
            new_agent: None,
            plan: None,
            default_voice: default_voice(),
            agent_voices: Default::default(),
            custom_voices: Default::default(),
            voice: false,
            written_replies: Vec::new(),
            thread_replies: Vec::new(),
            multilingual: Vec::new(),
            learning: Default::default(),
            voice_speeds: Default::default(),
            spoken_updates: Default::default(),
            voice_engine: default_voice_engine(),
            audio: Default::default(),
            audio_at: None,
            shortcuts: Default::default(),
            groups: Vec::new(),
            ungrouped: Ungrouped::default(),
            session_names: Default::default(),
            former_names: Default::default(),
            layout_on_hub: false,
            voices_on_hub: Default::default(),
            emoticons: true,
            chat_activity: default_chat_activity(),
            image_sites: Vec::new(),
            talking_head: false,
            talking_head_model: None,
            talking_head_models: Default::default(),
            push_to_talk_shortcut: None,
            ask_shortcut: None,
            setup: Setup::default(),
            update_channel: default_update_channel(),
            agent_alarms: std::collections::BTreeMap::new(),
            agent_notices: std::collections::BTreeMap::new(),
        }
    }
}

pub fn load_settings(paths: &Paths) -> Result<Settings> {
    match std::fs::read_to_string(paths.settings()) {
        Ok(s) => Ok(migrated(serde_json::from_str(&s)?)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Settings::default()),
        Err(e) => Err(e.into()),
    }
}

/// An older Desk's plan as the provider new agents start on, with that
/// provider's default model and effort.
fn migrated(mut settings: Settings) -> Settings {
    if let Some(plan) = settings.plan.take()
        && settings.new_agent.is_none()
    {
        let provider = match plan.as_str() {
            "claude" => Some("claude-code"),
            "chatgpt" => Some("chatgpt"),
            _ => None,
        };
        settings.new_agent = provider.map(|provider| BrainChoice {
            provider: provider.into(),
            model: None,
            effort: None,
        });
    }
    // An older Desk saved both shortcuts whether or not they were chosen, so
    // the old defaults mean untouched: hold to talk stays as it was, and Ask
    // anyone moves to the new default — unless hold to talk already has
    // those keys.
    if let Some(keys) = settings.push_to_talk_shortcut.take()
        && keys != PUSH_TO_TALK_DEFAULT
    {
        settings
            .shortcuts
            .entry("pushToTalk".into())
            .or_insert(keys);
    }
    if let Some(keys) = settings.ask_shortcut.take() {
        let hold = settings
            .shortcuts
            .get("pushToTalk")
            .map_or(PUSH_TO_TALK_DEFAULT, String::as_str);
        if keys != OLD_ASK_DEFAULT || hold == ASK_DEFAULT {
            settings.shortcuts.entry("ask".into()).or_insert(keys);
        }
    }
    settings
}

/// Writes `settings`, keeping the setup and the audio the file already
/// holds when they changed later than the ones written: a window whose
/// store is older (it read the file before another moved them on) never
/// rolls them back, nor says again that the voices are still to be moved to
/// the hub. The update channel is the file's always: only
/// [`save_update_channel`] changes it. Returns what was written.
pub fn save_settings(paths: &Paths, settings: &Settings) -> Result<Settings> {
    let mut settings = settings.clone();
    settings.update_channel = default_update_channel();
    if let Some(held) = std::fs::read_to_string(paths.settings())
        .ok()
        .and_then(|s| serde_json::from_str::<Settings>(&s).ok())
    {
        settings.update_channel = held.update_channel;
        settings.voices_on_hub.extend(held.voices_on_hub);
        settings.setup = later_setup(settings.setup, held.setup);
        if later(&settings.audio_at, &held.audio_at) {
            settings.audio = held.audio;
            settings.audio_at = held.audio_at;
        }
    }
    desk_core::write_private(&paths.settings(), &serde_json::to_string_pretty(&settings)?)?;
    Ok(settings)
}

/// `settings` with the talking head's faces, and what agents are heard in, as
/// the file has them: what a window other than the main one saves, which
/// never chooses them and may not have heard of a choice made since it read
/// the file.
pub fn with_main_choices_on_file(paths: &Paths, settings: Settings) -> Settings {
    match load_settings(paths) {
        Ok(held) => Settings {
            talking_head_model: held.talking_head_model,
            talking_head_models: held.talking_head_models,
            multilingual: held.multilingual,
            learning: held.learning,
            ..settings
        },
        Err(_) => settings,
    }
}

/// Sets which builds Desk updates to (`stable` or `nightly`), and nothing
/// else in the file.
pub fn save_update_channel(paths: &Paths, channel: &str) -> Result<()> {
    if !matches!(channel, "stable" | "nightly") {
        eyre::bail!("{channel:?} isn't an update channel: stable or nightly");
    }
    let mut settings = load_settings(paths)?;
    settings.update_channel = channel.into();
    desk_core::write_private(&paths.settings(), &serde_json::to_string_pretty(&settings)?)
}

/// Whether `held` changed later than `mine` (RFC 3339, so they compare as
/// text); a time said beats none.
fn later(mine: &Option<String>, held: &Option<String>) -> bool {
    match (mine, held) {
        (_, None) => false,
        (None, Some(_)) => true,
        (Some(a), Some(b)) => b > a,
    }
}

/// The later of two setups by when each last changed (RFC 3339, so they
/// compare as text); `mine` on a tie or when neither says.
fn later_setup(mine: Setup, held: Setup) -> Setup {
    match (&mine.at, &held.at) {
        (_, None) => mine,
        (None, Some(_)) => held,
        (Some(a), Some(b)) if b > a => held,
        _ => mine,
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ThemeFile {
    pub id: String,
    pub source: String,
}

pub fn valid_theme_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

pub fn list_themes(dir: &Path) -> Result<Vec<ThemeFile>> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Ok(vec![]);
    };
    let mut themes: Vec<ThemeFile> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "toml"))
        .filter_map(|p| {
            let id = p.file_stem()?.to_str()?.to_string();
            valid_theme_id(&id).then_some(())?;
            Some(ThemeFile {
                id,
                source: std::fs::read_to_string(&p).ok()?,
            })
        })
        .collect();
    themes.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(themes)
}

/// The ids no theme file may have: Desk's built-in themes' (`BUILTIN` in
/// `src/theme/builtin.ts`) and Auto's, which a file would shadow.
pub const RESERVED_THEME_IDS: [&str; 4] = ["night", "day", "harbour", "system"];

/// What a theme proposal's file ends with: `<id>.proposal.toml`, which the
/// chooser never lists (its stem isn't a theme's id).
const PROPOSAL_SUFFIX: &str = ".proposal.toml";

fn writable_theme_id(id: &str) -> Result<()> {
    if !valid_theme_id(id) {
        eyre::bail!("theme names are lowercase letters, digits and dashes");
    }
    if RESERVED_THEME_IDS.contains(&id) {
        eyre::bail!("\"{id}\" is one of Desk's own themes, which can't be changed");
    }
    Ok(())
}

pub fn write_theme(dir: &Path, id: &str, source: &str) -> Result<()> {
    writable_theme_id(id)?;
    std::fs::create_dir_all(dir)?;
    std::fs::write(dir.join(format!("{id}.toml")), source)?;
    Ok(())
}

/// The theme proposals agents made, by their ids: `<id>.proposal.toml`.
pub fn list_proposals(dir: &Path) -> Result<Vec<ThemeFile>> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Ok(vec![]);
    };
    let mut proposals: Vec<ThemeFile> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let id = name.strip_suffix(PROPOSAL_SUFFIX)?.to_string();
            valid_theme_id(&id).then_some(())?;
            e.file_type().ok()?.is_file().then_some(())?;
            Some(ThemeFile {
                source: std::fs::read_to_string(e.path()).ok()?,
                id,
            })
        })
        .collect();
    proposals.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(proposals)
}

/// Saves proposal `id`: only ever a proposal's file, in the themes folder.
pub fn write_proposal(dir: &Path, id: &str, source: &str) -> Result<()> {
    writable_theme_id(id)?;
    std::fs::create_dir_all(dir)?;
    std::fs::write(dir.join(format!("{id}{PROPOSAL_SUFFIX}")), source)?;
    Ok(())
}

/// Drops proposal `id`; one already gone is no error.
pub fn remove_proposal(dir: &Path, id: &str) -> Result<()> {
    if !valid_theme_id(id) {
        eyre::bail!("theme names are lowercase letters, digits and dashes");
    }
    match std::fs::remove_file(dir.join(format!("{id}{PROPOSAL_SUFFIX}"))) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// `path`, resolved, where it is an agent's documents folder in the hub's
/// data (`<hub data>/agents/<agent>/documents`): the only place the page may
/// have opened or shown in the file manager.
pub fn within_hub_data(paths: &Paths, path: &Path) -> Result<std::path::PathBuf> {
    use std::path::Component;
    let root = std::fs::canonicalize(paths.hub_data())?;
    let found = std::fs::canonicalize(path)
        .map_err(|_| eyre::eyre!("that folder isn't there on this computer"))?;
    let allowed = found.is_dir()
        && found
            .strip_prefix(root.join("agents"))
            .map(|rest| {
                let parts: Vec<_> = rest.components().collect();
                parts.len() == 2
                    && parts.iter().all(|c| matches!(c, Component::Normal(_)))
                    && parts[1].as_os_str() == "documents"
            })
            .unwrap_or(false);
    if !allowed {
        eyre::bail!("Desk opens only an agent's documents folder");
    }
    Ok(found)
}

/// Emits `themes-changed` whenever a file in the themes folder changes.
pub fn watch_themes(app: AppHandle, dir: &Path) -> Result<notify::RecommendedWatcher> {
    std::fs::create_dir_all(dir)?;
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if event.is_ok() {
            let _ = app.emit("themes-changed", ());
        }
    })?;
    watcher.watch(dir, RecursiveMode::NonRecursive)?;
    Ok(watcher)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_place_inside_the_hubs_data_is_opened() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        let documents = paths
            .hub_data()
            .join("agents")
            .join("robin")
            .join("documents");
        std::fs::create_dir_all(&documents).unwrap();
        let outside = dir.path().join("elsewhere");
        std::fs::create_dir_all(&outside).unwrap();
        assert_eq!(
            within_hub_data(&paths, &documents).unwrap(),
            std::fs::canonicalize(&documents).unwrap()
        );
        assert!(within_hub_data(&paths, &outside).is_err());
        let sneaky = documents
            .join("..")
            .join("..")
            .join("..")
            .join("..")
            .join("..")
            .join("elsewhere");
        assert!(within_hub_data(&paths, &sneaky).is_err());
        assert!(within_hub_data(&paths, &documents.join("missing")).is_err());
    }

    #[test]
    fn only_an_agents_documents_folder_is_opened() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        let agent = paths.hub_data().join("agents").join("robin");
        let documents = agent.join("documents");
        std::fs::create_dir_all(&documents).unwrap();
        let sibling = agent.join("memory");
        std::fs::create_dir_all(&sibling).unwrap();
        std::fs::write(documents.join("note.txt"), "x").unwrap();
        assert!(within_hub_data(&paths, &documents).is_ok());
        // A sibling folder in the same hub data, and the hub data itself.
        assert!(within_hub_data(&paths, &sibling).is_err());
        assert!(within_hub_data(&paths, &agent).is_err());
        assert!(within_hub_data(&paths, &paths.hub_data()).is_err());
        // A file inside the documents folder, not a directory.
        assert!(within_hub_data(&paths, &documents.join("note.txt")).is_err());
        // A `..` path that lands on a sibling.
        assert!(within_hub_data(&paths, &documents.join("..").join("memory")).is_err());
        // Deeper than one agent segment.
        let nested = documents.join("documents");
        std::fs::create_dir_all(&nested).unwrap();
        assert!(within_hub_data(&paths, &nested).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_out_of_the_documents_folder_is_not_followed() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        let agent = paths.hub_data().join("agents").join("robin");
        std::fs::create_dir_all(&agent).unwrap();
        let outside = dir.path().join("elsewhere");
        std::fs::create_dir_all(&outside).unwrap();
        std::os::unix::fs::symlink(&outside, agent.join("documents")).unwrap();
        assert!(within_hub_data(&paths, &agent.join("documents")).is_err());
    }

    #[test]
    fn settings_default_to_following_the_system_theme() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        assert_eq!(load_settings(&paths).unwrap().theme, "system");
        save_settings(
            &paths,
            &Settings {
                theme: "harbour".into(),
                tuple: true,
                ..Settings::default()
            },
        )
        .unwrap();
        assert!(load_settings(&paths).unwrap().tuple);
        assert_eq!(load_settings(&paths).unwrap().theme, "harbour");
    }

    #[test]
    fn the_update_channel_changes_only_on_its_own() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        // Older files have none: Stable.
        std::fs::write(paths.settings(), r#"{"theme":"harbour"}"#).unwrap();
        assert_eq!(load_settings(&paths).unwrap().update_channel, "stable");
        save_update_channel(&paths, "nightly").unwrap();
        let held = load_settings(&paths).unwrap();
        assert_eq!(held.update_channel, "nightly");
        assert_eq!(held.theme, "harbour");
        // A window saving the rest, with an older idea of the channel,
        // leaves it be.
        save_settings(
            &paths,
            &Settings {
                tuple: true,
                update_channel: "stable".into(),
                ..held
            },
        )
        .unwrap();
        let after = load_settings(&paths).unwrap();
        assert!(after.tuple);
        assert_eq!(after.update_channel, "nightly");
        save_update_channel(&paths, "stable").unwrap();
        assert_eq!(load_settings(&paths).unwrap().update_channel, "stable");
        assert!(save_update_channel(&paths, "beta").is_err());
        assert_eq!(load_settings(&paths).unwrap().update_channel, "stable");
        // A first save, with no file yet, is Stable whatever it says.
        let fresh = tempfile::tempdir().unwrap();
        let fresh = Paths::at(fresh.path());
        let written = save_settings(
            &fresh,
            &Settings {
                update_channel: "nightly".into(),
                ..Settings::default()
            },
        )
        .unwrap();
        assert_eq!(written.update_channel, "stable");
    }

    #[test]
    fn the_setup_is_kept_and_an_older_file_never_offered_it() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        std::fs::write(paths.settings(), r#"{"theme":"harbour"}"#).unwrap();
        assert_eq!(load_settings(&paths).unwrap().setup, Setup::default());
        let settings = Settings {
            setup: Setup {
                started: true,
                closed: false,
                skipped: vec!["machines".into(), "a-newer-step".into()],
                at: Some("2026-11-12T08:00:00.000Z".into()),
            },
            ..Settings::default()
        };
        save_settings(&paths, &settings).unwrap();
        assert_eq!(load_settings(&paths).unwrap().setup, settings.setup);
    }

    #[test]
    fn a_window_with_an_older_setup_never_rolls_back_a_later_one() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        let setup = |closed, at: &str| Setup {
            started: true,
            closed,
            skipped: Vec::new(),
            at: Some(at.into()),
        };
        let later = setup(true, "2026-11-12T09:00:00.000Z");
        save_settings(
            &paths,
            &Settings {
                setup: later.clone(),
                ..Settings::default()
            },
        )
        .unwrap();
        // Another window, read before that, writes its theme with the older setup.
        save_settings(
            &paths,
            &Settings {
                theme: "night".into(),
                setup: setup(false, "2026-11-12T08:00:00.000Z"),
                ..Settings::default()
            },
        )
        .unwrap();
        let read = load_settings(&paths).unwrap();
        assert_eq!(read.theme, "night", "the rest of the write is kept");
        assert_eq!(read.setup, later);
        // A newer setup is written as it is.
        let newest = setup(false, "2026-11-12T10:00:00.000Z");
        save_settings(
            &paths,
            &Settings {
                setup: newest.clone(),
                ..Settings::default()
            },
        )
        .unwrap();
        assert_eq!(load_settings(&paths).unwrap().setup, newest);
        // One that never said when (an older Desk's) doesn't undo a stamped one.
        save_settings(&paths, &Settings::default()).unwrap();
        assert_eq!(load_settings(&paths).unwrap().setup, newest);
    }

    #[test]
    fn voices_added_by_id_are_kept() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        std::fs::write(paths.settings(), r#"{"theme":"harbour"}"#).unwrap();
        assert!(load_settings(&paths).unwrap().custom_voices.is_empty());
        let mut settings = Settings::default();
        settings.custom_voices.insert(
            "elevenlabs".into(),
            vec![CustomVoice {
                id: "Xb7hH8MSUJpSbSDYk0k2".into(),
                name: "My clone".into(),
                description: None,
            }],
        );
        save_settings(&paths, &settings).unwrap();
        assert!(
            std::fs::read_to_string(paths.settings())
                .unwrap()
                .contains(r#""customVoices""#)
        );
        assert_eq!(load_settings(&paths).unwrap(), settings);
    }

    #[test]
    fn the_theme_choosers_pick_round_trips_and_older_files_have_none() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        std::fs::write(paths.settings(), r#"{"theme":"harbour"}"#).unwrap();
        let older = load_settings(&paths).unwrap();
        assert_eq!(older.theme, "harbour");
        assert_eq!(older.theme_pick, None);
        let chosen = Settings {
            theme: "night".into(),
            theme_pick: Some("acme-dusk".into()),
            ..Settings::default()
        };
        save_settings(&paths, &chosen).unwrap();
        assert!(
            std::fs::read_to_string(paths.settings())
                .unwrap()
                .contains(r#""themePick": "acme-dusk""#)
        );
        assert_eq!(load_settings(&paths).unwrap(), chosen);
    }

    #[test]
    fn voices_moved_to_the_hub_stay_moved_whatever_an_older_window_saves() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        std::fs::write(paths.settings(), r#"{"theme":"system"}"#).unwrap();
        let before = load_settings(&paths).unwrap();
        assert!(before.voices_on_hub.is_empty());
        std::fs::write(paths.settings(), r#"{"theme":"system","voicesOnHub":true}"#).unwrap();
        assert_eq!(load_settings(&paths).unwrap(), before);
        let moved = |hubs: &[&str]| Settings {
            voices_on_hub: hubs.iter().map(|h| h.to_string()).collect(),
            ..before.clone()
        };
        save_settings(&paths, &moved(&["local"])).unwrap();
        save_settings(&paths, &before).unwrap();
        assert_eq!(load_settings(&paths).unwrap(), moved(&["local"]));
        save_settings(&paths, &moved(&["hub-example-com"])).unwrap();
        assert_eq!(
            load_settings(&paths).unwrap(),
            moved(&["hub-example-com", "local"])
        );
    }

    #[test]
    fn groups_and_session_names_round_trip_and_older_files_have_none() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        std::fs::write(paths.settings(), r#"{"theme":"system"}"#).unwrap();
        let older = load_settings(&paths).unwrap();
        assert!(older.groups.is_empty());
        assert_eq!(older.ungrouped, Ungrouped::default());
        assert!(older.session_names.is_empty());
        assert!(older.former_names.is_empty());
        assert!(!older.layout_on_hub);
        let chosen = Settings {
            groups: vec![DeskGroup {
                id: "g1".into(),
                name: "Acme".into(),
                collapsed: true,
                items: vec!["agent:local/scout".into(), "session:s1".into()],
            }],
            ungrouped: Ungrouped {
                collapsed: false,
                items: vec!["session:s2".into()],
            },
            session_names: [("s1".into(), "release notes".into())].into(),
            former_names: [("local/scout".into(), vec!["Ranger".into()])].into(),
            layout_on_hub: true,
            ..Settings::default()
        };
        save_settings(&paths, &chosen).unwrap();
        let written = std::fs::read_to_string(paths.settings()).unwrap();
        assert!(written.contains(r#""sessionNames""#));
        assert!(written.contains(r#""formerNames""#));
        assert!(written.contains(r#""layoutOnHub": true"#));
        assert!(written.contains(r#""session:s1""#));
        assert_eq!(load_settings(&paths).unwrap(), chosen);
        // A group written without its optional fields still loads.
        std::fs::write(
            paths.settings(),
            r#"{"groups":[{"id":"g2","name":"Beta"}],"ungrouped":{}}"#,
        )
        .unwrap();
        let sparse = load_settings(&paths).unwrap();
        assert_eq!(sparse.groups[0].name, "Beta");
        assert!(!sparse.groups[0].collapsed && sparse.groups[0].items.is_empty());
    }

    #[test]
    fn sites_whose_pictures_show_round_trip_and_older_files_have_none() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        std::fs::write(paths.settings(), r#"{"theme":"system"}"#).unwrap();
        assert!(load_settings(&paths).unwrap().image_sites.is_empty());
        let chosen = Settings {
            image_sites: vec!["images.example".into()],
            ..Settings::default()
        };
        save_settings(&paths, &chosen).unwrap();
        assert!(
            std::fs::read_to_string(paths.settings())
                .unwrap()
                .contains(r#""imageSites": ["#)
        );
        assert_eq!(load_settings(&paths).unwrap(), chosen);
    }

    #[test]
    fn emoticons_are_on_unless_turned_off_and_the_choice_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        assert!(load_settings(&paths).unwrap().emoticons);
        std::fs::write(paths.settings(), r#"{"theme":"system"}"#).unwrap();
        assert!(load_settings(&paths).unwrap().emoticons);
        let chosen = Settings {
            emoticons: false,
            ..Settings::default()
        };
        save_settings(&paths, &chosen).unwrap();
        assert!(
            std::fs::read_to_string(paths.settings())
                .unwrap()
                .contains(r#""emoticons": false"#)
        );
        assert_eq!(load_settings(&paths).unwrap(), chosen);
    }

    #[test]
    fn chat_activity_is_normal_unless_chosen_and_the_choice_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        std::fs::write(paths.settings(), r#"{"theme":"system"}"#).unwrap();
        assert_eq!(load_settings(&paths).unwrap().chat_activity, "normal");
        let chosen = Settings {
            chat_activity: "quiet".into(),
            ..Settings::default()
        };
        save_settings(&paths, &chosen).unwrap();
        assert!(
            std::fs::read_to_string(paths.settings())
                .unwrap()
                .contains(r#""chatActivity": "quiet""#)
        );
        assert_eq!(load_settings(&paths).unwrap(), chosen);
    }

    #[test]
    fn the_talking_head_is_off_unless_turned_on_and_the_choice_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        std::fs::write(paths.settings(), r#"{"theme":"system"}"#).unwrap();
        let older = load_settings(&paths).unwrap();
        assert!(!older.talking_head);
        assert_eq!(older.talking_head_model, None);
        assert!(older.talking_head_models.is_empty());
        let chosen = Settings {
            talking_head: true,
            talking_head_model: Some("Atlas.vrm".into()),
            talking_head_models: std::collections::BTreeMap::from([(
                "hub/kai".into(),
                "Kai.vrm".into(),
            )]),
            ..Settings::default()
        };
        save_settings(&paths, &chosen).unwrap();
        assert!(
            std::fs::read_to_string(paths.settings())
                .unwrap()
                .contains(r#""talkingHead": true"#)
        );
        assert_eq!(load_settings(&paths).unwrap(), chosen);
    }

    #[test]
    fn a_window_that_never_chooses_faces_keeps_those_on_file() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        let chosen = Settings {
            talking_head_model: Some("Atlas.vrm".into()),
            talking_head_models: std::collections::BTreeMap::from([(
                "hub/kai".into(),
                "Kai.vrm".into(),
            )]),
            ..Settings::default()
        };
        save_settings(&paths, &chosen).unwrap();
        let stale = Settings {
            emoticons: false,
            ..Settings::default()
        };
        let kept = with_main_choices_on_file(&paths, stale);
        assert!(!kept.emoticons);
        assert_eq!(kept.talking_head_model, chosen.talking_head_model);
        assert_eq!(kept.talking_head_models, chosen.talking_head_models);
    }

    #[test]
    fn a_window_that_never_chooses_hearing_keeps_that_on_file() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        let chosen = Settings {
            multilingual: vec!["local/kai".into()],
            ..Settings::default()
        };
        save_settings(&paths, &chosen).unwrap();
        let stale = Settings {
            emoticons: false,
            multilingual: vec!["local/kai".into(), "local/sam".into()],
            learning: std::collections::BTreeMap::from([("local/kai".into(), "pt-BR".into())]),
            ..Settings::default()
        };
        let kept = with_main_choices_on_file(&paths, stale);
        assert!(!kept.emoticons);
        assert_eq!(kept.multilingual, chosen.multilingual);
        assert_eq!(kept.learning, chosen.learning);
    }

    #[test]
    fn agents_speeds_round_trip_and_older_files_have_none() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        std::fs::write(paths.settings(), r#"{"theme":"system"}"#).unwrap();
        assert!(load_settings(&paths).unwrap().voice_speeds.is_empty());
        let chosen = Settings {
            voice_speeds: [("local/sarah".to_string(), 0.75)].into(),
            ..Settings::default()
        };
        save_settings(&paths, &chosen).unwrap();
        assert!(
            std::fs::read_to_string(paths.settings())
                .unwrap()
                .contains(r#""voiceSpeeds": {"#)
        );
        assert_eq!(load_settings(&paths).unwrap(), chosen);
    }

    #[test]
    fn agents_notices_round_trip_and_older_files_have_none() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        std::fs::write(paths.settings(), r#"{"theme":"system","voice":true}"#).unwrap();
        assert!(load_settings(&paths).unwrap().agent_notices.is_empty());
        let chosen = Settings {
            agent_notices: [(
                "hub/ada".to_string(),
                AgentNotice {
                    system: Some(true),
                    position: Some("bottom_left".into()),
                    over_full_screen: Some(true),
                    sound: Some("voice".into()),
                    ..AgentNotice::default()
                },
            )]
            .into(),
            ..Settings::default()
        };
        save_settings(&paths, &chosen).unwrap();
        let saved: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(paths.settings()).unwrap()).unwrap();
        assert_eq!(
            saved["agentNotices"],
            serde_json::json!({"hub/ada": {
                "system": true,
                "position": "bottom_left",
                "overFullScreen": true,
                "sound": "voice"
            }})
        );
        assert_eq!(load_settings(&paths).unwrap(), chosen);
    }

    #[test]
    fn agents_alarms_round_trip_and_older_files_have_none() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        std::fs::write(paths.settings(), r#"{"theme":"system","voice":true}"#).unwrap();
        assert!(load_settings(&paths).unwrap().agent_alarms.is_empty());
        let chosen = Settings {
            agent_alarms: [(
                "hub/ada".to_string(),
                AgentAlarm {
                    position: Some("bottom_left".into()),
                    size: Some("large".into()),
                    screen: Some("every".into()),
                    over_full_screen: Some(true),
                    sound: Some("tone_then_voice".into()),
                    louder: Some(true),
                    says: Some("title_and_note".into()),
                    snoozes: Some(0),
                    ..AgentAlarm::default()
                },
            )]
            .into(),
            ..Settings::default()
        };
        save_settings(&paths, &chosen).unwrap();
        let saved: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(paths.settings()).unwrap()).unwrap();
        assert_eq!(
            saved["agentAlarms"],
            serde_json::json!({"hub/ada": {
                "position": "bottom_left",
                "size": "large",
                "screen": "every",
                "overFullScreen": true,
                "sound": "tone_then_voice",
                "louder": true,
                "says": "title_and_note",
                "snoozes": 0
            }})
        );
        assert_eq!(load_settings(&paths).unwrap(), chosen);
    }

    #[test]
    fn agents_spoken_updates_round_trip_and_older_files_have_none() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        std::fs::write(paths.settings(), r#"{"theme":"system"}"#).unwrap();
        assert!(load_settings(&paths).unwrap().spoken_updates.is_empty());
        let chosen = Settings {
            spoken_updates: [
                ("local/sarah".to_string(), serde_json::json!("important")),
                (
                    "local/ledger".to_string(),
                    serde_json::json!({ "said": ["needs_you"], "brief": true }),
                ),
            ]
            .into(),
            ..Settings::default()
        };
        save_settings(&paths, &chosen).unwrap();
        assert!(
            std::fs::read_to_string(paths.settings())
                .unwrap()
                .contains(r#""spokenUpdates": {"#)
        );
        assert_eq!(load_settings(&paths).unwrap(), chosen);
    }

    #[test]
    fn the_voice_engine_round_trips_and_defaults_to_the_cascade() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        assert_eq!(load_settings(&paths).unwrap().voice_engine, "cascade");
        std::fs::write(paths.settings(), r#"{"theme":"system","voice":true}"#).unwrap();
        assert_eq!(load_settings(&paths).unwrap().voice_engine, "cascade");
        let chosen = Settings {
            voice_engine: "gemini-live".into(),
            ..Settings::default()
        };
        save_settings(&paths, &chosen).unwrap();
        assert!(
            std::fs::read_to_string(paths.settings())
                .unwrap()
                .contains(r#""voiceEngine": "gemini-live""#)
        );
        assert_eq!(load_settings(&paths).unwrap(), chosen);
    }

    #[test]
    fn the_audio_devices_round_trip_and_older_files_use_the_systems() {
        use desk_voice::audio::{AudioPrefs, DeviceChoice};
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        std::fs::write(paths.settings(), r#"{"theme":"system","voice":true}"#).unwrap();
        assert_eq!(load_settings(&paths).unwrap().audio, AudioPrefs::default());
        let chosen = Settings {
            audio: AudioPrefs {
                input: Some(DeviceChoice {
                    id: "AppleUSBAudioEngine:Blue Microphones:Yeti:1".into(),
                    name: "Yeti Stereo Microphone".into(),
                }),
                echo_cancel: false,
                sensitivity: 0.75,
                push_to_talk_only: true,
                ..AudioPrefs::default()
            },
            ..Settings::default()
        };
        save_settings(&paths, &chosen).unwrap();
        let file = std::fs::read_to_string(paths.settings()).unwrap();
        assert!(file.contains(r#""echoCancel": false"#), "{file}");
        assert!(file.contains(r#""pushToTalkOnly": true"#), "{file}");
        assert_eq!(load_settings(&paths).unwrap(), chosen);
    }

    #[test]
    fn an_older_window_never_puts_back_the_audio_another_changed() {
        use desk_voice::audio::{AudioPrefs, DeviceChoice};
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        let yeti = Settings {
            audio: AudioPrefs {
                input: Some(DeviceChoice {
                    id: "yeti".into(),
                    name: "Yeti".into(),
                }),
                ..AudioPrefs::default()
            },
            audio_at: Some("2026-11-18T10:00:00Z".into()),
            ..Settings::default()
        };
        save_settings(&paths, &yeti).unwrap();
        // A window that read the file before: no time, the old audio.
        let older = Settings {
            theme: "night".into(),
            ..Settings::default()
        };
        let written = save_settings(&paths, &older).unwrap();
        assert_eq!(written.audio, yeti.audio);
        assert_eq!(written.theme, "night");
        assert_eq!(load_settings(&paths).unwrap().audio, yeti.audio);
        // A later change does land.
        let back = Settings {
            audio_at: Some("2026-11-18T11:00:00Z".into()),
            ..Settings::default()
        };
        assert_eq!(
            save_settings(&paths, &back).unwrap().audio,
            AudioPrefs::default()
        );
    }

    #[test]
    fn chosen_shortcuts_round_trip_and_none_means_the_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        std::fs::write(paths.settings(), r#"{"theme":"system","voice":true}"#).unwrap();
        assert!(load_settings(&paths).unwrap().shortcuts.is_empty());
        let chosen = Settings {
            shortcuts: [
                ("ask".into(), "Alt+Space".into()),
                ("newSession".into(), "Super+J".into()),
            ]
            .into(),
            ..Settings::default()
        };
        save_settings(&paths, &chosen).unwrap();
        let written = std::fs::read_to_string(paths.settings()).unwrap();
        assert!(written.contains(r#""ask": "Alt+Space""#));
        assert!(!written.contains("askShortcut"));
        assert_eq!(load_settings(&paths).unwrap(), chosen);
    }

    #[test]
    fn an_older_desks_shortcuts_move_ask_anyone_off_the_launchers_keys() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        let load = |json: &str| {
            std::fs::write(paths.settings(), json).unwrap();
            load_settings(&paths).unwrap().shortcuts
        };
        let untouched =
            load(r#"{"pushToTalkShortcut":"Control+Shift+Space","askShortcut":"Alt+Space"}"#);
        assert!(untouched.is_empty());
        let chosen =
            load(r#"{"pushToTalkShortcut":"Control+Alt+J","askShortcut":"Control+Alt+A"}"#);
        assert_eq!(
            chosen.get("pushToTalk").map(String::as_str),
            Some("Control+Alt+J")
        );
        assert_eq!(chosen.get("ask").map(String::as_str), Some("Control+Alt+A"));
        // Hold to talk already has the new default, so Ask anyone keeps its keys.
        let taken = load(r#"{"pushToTalkShortcut":"Control+Shift+K","askShortcut":"Alt+Space"}"#);
        assert_eq!(taken.get("ask").map(String::as_str), Some("Alt+Space"));
        // Once this Desk has saved, ⌥Space is a choice and stays.
        let saved = load(r#"{"shortcuts":{"ask":"Alt+Space"}}"#);
        assert_eq!(saved.get("ask").map(String::as_str), Some("Alt+Space"));
    }

    #[test]
    fn an_older_plan_becomes_where_new_agents_start() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        std::fs::write(paths.settings(), r#"{"theme":"system","plan":"chatgpt"}"#).unwrap();
        let loaded = load_settings(&paths).unwrap();
        assert_eq!(
            loaded.new_agent,
            Some(BrainChoice {
                provider: "chatgpt".into(),
                model: None,
                effort: None
            })
        );
        save_settings(&paths, &loaded).unwrap();
        let written = std::fs::read_to_string(paths.settings()).unwrap();
        assert!(!written.contains(r#""plan""#));
        assert!(written.contains(r#""newAgent""#));
        assert_eq!(load_settings(&paths).unwrap(), loaded);

        std::fs::write(paths.settings(), r#"{"plan":"claude"}"#).unwrap();
        assert_eq!(
            load_settings(&paths).unwrap().new_agent.unwrap().provider,
            "claude-code"
        );
    }

    #[test]
    fn a_chosen_brain_wins_over_an_older_plan_and_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        std::fs::write(
            paths.settings(),
            r#"{"plan":"claude","newAgent":{"provider":"anthropic","model":"claude-opus-5-5","effort":"high"}}"#,
        )
        .unwrap();
        let loaded = load_settings(&paths).unwrap();
        let brain = loaded.new_agent.clone().unwrap();
        assert_eq!(brain.provider, "anthropic");
        assert_eq!(brain.effort.as_deref(), Some("high"));
        assert_eq!(loaded.plan, None);
        std::fs::write(paths.settings(), r#"{"plan":"something-else"}"#).unwrap();
        assert_eq!(load_settings(&paths).unwrap().new_agent, None);
    }

    #[test]
    fn proposals_are_kept_apart_from_themes_and_never_take_a_built_ins_id() {
        let dir = tempfile::tempdir().unwrap();
        write_proposal(dir.path(), "moss", "name = \"Moss\"\n").unwrap();
        write_theme(dir.path(), "fern", "name = \"Fern\"\n").unwrap();
        // The chooser lists the theme alone; the proposal is listed apart.
        let themes: Vec<String> = list_themes(dir.path())
            .unwrap()
            .into_iter()
            .map(|t| t.id)
            .collect();
        assert_eq!(themes, vec!["fern"]);
        let proposals = list_proposals(dir.path()).unwrap();
        assert_eq!(proposals.len(), 1);
        assert_eq!(proposals[0].id, "moss");
        for id in RESERVED_THEME_IDS {
            assert!(write_proposal(dir.path(), id, "").is_err());
            assert!(write_theme(dir.path(), id, "").is_err());
        }
        for id in ["../x", "a/b", "Moss", "", "a.b"] {
            assert!(write_proposal(dir.path(), id, "").is_err(), "{id}");
            assert!(remove_proposal(dir.path(), id).is_err(), "{id}");
        }
        remove_proposal(dir.path(), "moss").unwrap();
        remove_proposal(dir.path(), "moss").unwrap();
        assert!(list_proposals(dir.path()).unwrap().is_empty());
        assert!(dir.path().join("fern.toml").exists());
    }

    #[test]
    fn only_well_named_toml_files_are_themes() {
        let dir = tempfile::tempdir().unwrap();
        write_theme(dir.path(), "tide", "name = \"Tide\"").unwrap();
        std::fs::write(dir.path().join("Bad Name.toml"), "x").unwrap();
        std::fs::write(dir.path().join("notes.txt"), "x").unwrap();
        let ids: Vec<_> = list_themes(dir.path())
            .unwrap()
            .into_iter()
            .map(|t| t.id)
            .collect();
        assert_eq!(ids, ["tide"]);
        assert!(write_theme(dir.path(), "../escape", "x").is_err());
    }
}
