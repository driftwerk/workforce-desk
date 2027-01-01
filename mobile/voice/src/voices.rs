use desk_voice::voices::Provider;
use desk_voice::{Hearing, Language, VoiceSpec};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer};
use serde_json::{Map, Value};

/// The speeds there are: from a half to one and a half, by twentieths.
const STEPS_TO_ONE: f64 = 20.0;
const SLOWEST: f64 = 0.5;
const FASTEST: f64 = 1.5;
const OWN_PACE: f64 = 1.0;

/// The voices the person chose, as their computer has them
/// (`GET /api/desk/voices`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Voices {
    /// Whether Desk there has handed them over: until it did, there are none.
    moved_over: bool,
    #[serde(default, deserialize_with = "default_voice")]
    default: Option<VoiceSpec>,
    #[serde(default, deserialize_with = "all_readable")]
    agents: Vec<Agents>,
    /// What the agents are heard in, whether or not the voices are handed over.
    #[serde(default, deserialize_with = "all_readable")]
    hearing: Vec<Heard>,
    /// Whether what a learner says can be heard by OpenAI there.
    #[serde(default, deserialize_with = "is_set")]
    pub hears: bool,
}

/// What one agent is heard in. What can't be read counts as unset.
#[derive(Debug, Clone, Deserialize)]
struct Heard {
    place: String,
    agent: String,
    /// More than English.
    #[serde(default, deserialize_with = "is_set")]
    more: bool,
    #[serde(default, deserialize_with = "readable")]
    learning: Option<Language>,
}

#[derive(Debug, Clone, Deserialize)]
struct Agents {
    place: String,
    agent: String,
    #[serde(flatten)]
    own: Own,
}

/// What was chosen for one agent; no voice is the default one.
#[derive(Debug, Clone, Deserialize)]
struct Own {
    #[serde(default, deserialize_with = "readable")]
    voice: Option<VoiceSpec>,
    #[serde(default, deserialize_with = "readable")]
    speed: Option<f64>,
}

/// What the person chose that the computer hasn't taken yet: for each agent only
/// what they changed.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct Choices {
    #[serde(default, deserialize_with = "readable")]
    default: Option<VoiceSpec>,
    #[serde(default, deserialize_with = "all_readable_of")]
    agents: Vec<Change>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
struct Change {
    place: String,
    agent: String,
    /// None where it wasn't changed, and none in it for the default voice.
    #[serde(default, deserialize_with = "changed")]
    voice: Option<Option<VoiceSpec>>,
    #[serde(default, deserialize_with = "readable")]
    speed: Option<f64>,
}

impl Choices {
    /// These, and what there was `before` that they don't say otherwise.
    pub fn over(&self, before: &Self) -> Self {
        fn is_of(a: &Change, b: &Change) -> bool {
            a.place == b.place && a.agent == b.agent
        }
        let changed = self.agents.iter().map(|change| {
            let was = before.agents.iter().find(|was| is_of(was, change));
            Change {
                voice: change
                    .voice
                    .clone()
                    .or_else(|| was.and_then(|was| was.voice.clone())),
                speed: change.speed.or(was.and_then(|was| was.speed)),
                ..change.clone()
            }
        });
        let is_left = |was: &&Change| !self.agents.iter().any(|change| is_of(change, was));
        let left = before.agents.iter().filter(is_left).cloned();
        Self {
            default: self.default.clone().or_else(|| before.default.clone()),
            agents: changed.chain(left).collect(),
        }
    }
}

fn changed<'de, D, T>(from: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned,
{
    readable(from).map(Some)
}

/// Those that can be read, of some under names.
fn all_readable_of<'de, D: Deserializer<'de>>(from: D) -> Result<Vec<Change>, D::Error> {
    let all = readable::<_, Map<String, Value>>(from)?.unwrap_or_default();
    let changes = all.into_iter().map(|(_, change)| change);
    Ok(changes
        .map(serde_json::from_value)
        .filter_map(Result::ok)
        .collect())
}

/// One that can't be read counts as unset.
fn readable<'de, D, T>(from: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned,
{
    let one = Value::deserialize(from)?;
    Ok(serde_json::from_value(one).ok())
}

fn is_set<'de, D: Deserializer<'de>>(from: D) -> Result<bool, D::Error> {
    Ok(readable(from)?.unwrap_or_default())
}

/// Those that can be read.
fn all_readable<'de, D, T>(from: D) -> Result<Vec<T>, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned,
{
    let all = readable::<_, Vec<Value>>(from)?.unwrap_or_default();
    let all = all.into_iter().map(serde_json::from_value);
    Ok(all.filter_map(Result::ok).collect())
}

/// None where none is kept. One that only live calls or a later Desk can speak
/// in is the phone's own.
fn default_voice<'de, D: Deserializer<'de>>(from: D) -> Result<Option<VoiceSpec>, D::Error> {
    let kept = Option::<Value>::deserialize(from)?;
    Ok(kept.map(|kept| {
        let voice = serde_json::from_value(kept).ok();
        voice.filter(speaks_text).unwrap_or(VoiceSpec {
            provider: Provider::Kokoro,
            model: None,
            voice: None,
            speed: None,
        })
    }))
}

fn speaks_text(voice: &VoiceSpec) -> bool {
    !voice.provider.is_live()
}

impl Voices {
    /// What `agent` of `place` is heard in: a language is learnt with it only
    /// while it is heard in more than English, as in Desk.
    pub fn heard_in(&self, place: &str, agent: &str) -> Hearing {
        let is_it = |of: &&Heard| of.place == place && of.agent == agent;
        match self.hearing.iter().find(is_it) {
            Some(Heard {
                more: true,
                learning,
                ..
            }) => learning.map_or(Hearing::Multilingual, Hearing::Learning),
            _ => Hearing::English,
        }
    }

    /// The voice `agent` of `place` speaks in; none while there is none. What
    /// they changed counts at once where the phone can do it itself: until the
    /// computer has taken a voice that it is to make, the one before speaks.
    pub fn speaks(&self, place: &str, agent: &str, choices: &Choices) -> Option<VoiceSpec> {
        if !self.moved_over {
            return None;
        }
        let is_it = |of: &&Agents| of.place == place && of.agent == agent;
        let own = self.agents.iter().find(is_it).map(|of| &of.own);
        let is_it = |of: &&Change| of.place == place && of.agent == agent;
        let change = choices.agents.iter().find(is_it);
        let chosen = Own {
            voice: match change.and_then(|change| change.voice.as_ref()) {
                Some(voice) => voice.clone(),
                None => own.and_then(|own| own.voice.clone()),
            },
            speed: change
                .and_then(|change| change.speed)
                .or(own.and_then(|own| own.speed)),
        };
        let default = choices.default.as_ref().or(self.default.as_ref());
        let chosen = voice_for(Some(&chosen), default)?;
        if !chosen.provider.is_cloud_speech() {
            return Some(chosen);
        }
        let known = voice_for(own, self.default.as_ref())?;
        Some(VoiceSpec {
            speed: chosen.speed,
            ..known
        })
    }
}

/// Its own voice, unless that is heard only in live calls, else the default, at
/// its own speed.
fn voice_for(own: Option<&Own>, default: Option<&VoiceSpec>) -> Option<VoiceSpec> {
    let voice = own.and_then(|own| own.voice.as_ref());
    let speed = own.and_then(|own| own.speed).map_or(OWN_PACE, |speed| {
        ((speed * STEPS_TO_ONE).round() / STEPS_TO_ONE).clamp(SLOWEST, FASTEST)
    });
    Some(VoiceSpec {
        speed: (speed != OWN_PACE).then_some(speed as f32),
        ..voice
            .filter(|voice| speaks_text(voice))
            .or(default)?
            .clone()
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn who_speaks_is_what_desk_and_the_hub_say_too() {
        #[derive(Deserialize)]
        struct Case {
            name: String,
            own: Option<Own>,
            default: VoiceSpec,
            speaks: VoiceSpec,
        }
        let cases = include_str!("../../../src/voice/cases/voice_for_cases.json");
        for case in serde_json::from_str::<Vec<Case>>(cases).unwrap() {
            let speaks = voice_for(case.own.as_ref(), Some(&case.default));
            assert_eq!(speaks, Some(case.speaks), "{}", case.name);
        }
    }

    fn voices(moved_over: bool) -> Voices {
        serde_json::from_value(json!({
            "movedOver": moved_over,
            "default": { "provider": "kokoro", "voice": "af_heart" },
            "agents": [
                { "place": "computer", "agent": "nova", "voice": { "provider": "openai" }, "speed": 1 },
                { "place": "https://hub.example.com", "agent": "nova", "voice": null, "speed": 0.9 },
                { "place": "computer", "agent": "echo", "voice": { "provider": "yet_to_come" } },
            ],
            "custom": [],
            "providers": [{ "id": "fish_audio", "hasKey": true }],
        }))
        .unwrap()
    }

    #[test]
    fn agents_of_one_name_at_two_places_are_two() {
        let speaks = |place, agent| {
            let voice = voices(true)
                .speaks(place, agent, &Choices::default())
                .unwrap();
            (voice.provider, voice.speed)
        };
        assert_eq!(speaks("computer", "nova"), (Provider::Openai, None));
        let hub = "https://hub.example.com";
        assert_eq!(speaks(hub, "nova"), (Provider::Kokoro, Some(0.9)));
        assert_eq!(speaks(hub, "echo"), (Provider::Kokoro, None));
        assert_eq!(speaks("computer", "echo"), (Provider::Kokoro, None));
    }

    #[test]
    fn one_agent_that_cant_be_read_costs_the_others_nothing() {
        let voices = |agents| {
            let voices = json!({
                "movedOver": true,
                "default": { "provider": "kokoro" },
                "agents": agents,
            });
            serde_json::from_value::<Voices>(voices).unwrap()
        };
        let fish = json!({ "provider": "fish_audio", "voice": "0123" });
        let some = voices(json!([
            { "agent": "nova" },
            7,
            { "place": "computer", "agent": "echo", "voice": fish, "speed": null },
            { "place": "computer", "agent": "juno", "voice": fish, "speed": "fast" },
        ]));
        for agent in ["echo", "juno"] {
            let voice = some.speaks("computer", agent, &Choices::default()).unwrap();
            assert_eq!((voice.provider, voice.speed), (Provider::FishAudio, None));
        }
        let voice = voices(Value::Null)
            .speaks("computer", "nova", &Choices::default())
            .unwrap();
        assert_eq!(voice.provider, Provider::Kokoro);
    }

    #[test]
    fn what_was_chosen_counts_at_once_where_the_phone_can_do_it() {
        let fish = json!({ "provider": "fish_audio", "voice": "0123" });
        let emma = json!({ "provider": "kokoro", "voice": "bf_emma" });
        let speaks = |own: &Value, choices: Value| {
            let voices: Voices = serde_json::from_value(json!({
                "movedOver": true,
                "default": { "provider": "openai" },
                "agents": [{ "place": "computer", "agent": "nova", "voice": own, "speed": 0.9 }],
            }))
            .unwrap();
            let choices: Choices = serde_json::from_value(choices).unwrap();
            let voice = voices.speaks("computer", "nova", &choices).unwrap();
            (voice.provider, voice.voice, voice.speed)
        };
        let change = |change: Value| {
            let mut whole = json!({ "place": "computer", "agent": "nova" });
            whole
                .as_object_mut()
                .unwrap()
                .extend(change.as_object().unwrap().clone());
            json!({ "agents": { "computer/nova": whole, "computer/echo": 7 }, "refused": {} })
        };
        let of_fish = |speed| (Provider::FishAudio, Some("0123".to_owned()), Some(speed));
        let of_emma = |speed| (Provider::Kokoro, Some("bf_emma".to_owned()), Some(speed));
        assert_eq!(speaks(&fish, json!({})), of_fish(0.9));
        assert_eq!(
            speaks(&fish, change(json!({ "speed": 1.25 }))),
            of_fish(1.25)
        );
        assert_eq!(
            speaks(&fish, change(json!({ "voice": emma }))),
            of_emma(0.9)
        );
        assert_eq!(
            speaks(&emma, change(json!({ "voice": fish }))),
            of_emma(0.9)
        );
        let to_default = change(json!({ "voice": null }));
        assert_eq!(speaks(&fish, to_default.clone()), of_fish(0.9));
        let mut both = to_default;
        both["default"] = emma;
        assert_eq!(speaks(&fish, both), of_emma(0.9));
    }

    #[test]
    fn a_choice_that_was_taken_holds_until_another_is_made() {
        let choices = |choices: Value| -> Choices { serde_json::from_value(choices).unwrap() };
        let change = |agent: &str, change: Value| {
            let mut whole = change;
            whole["place"] = json!("computer");
            whole["agent"] = json!(agent);
            whole
        };
        let emma = json!({ "provider": "kokoro", "voice": "bf_emma" });
        let nova = change("nova", json!({ "voice": emma, "speed": 1.25 }));
        let before = choices(json!({ "default": emma, "agents": { "nova": nova } }));
        assert_eq!(choices(json!({ "agents": {} })).over(&before), before);
        assert_eq!(before.over(&Choices::default()), before);
        let quick = change("nova", json!({ "speed": 1.5 }));
        let echo = change("echo", json!({ "voice": null }));
        let now = choices(json!({ "agents": { "echo": echo, "nova": quick } }));
        let both = change("nova", json!({ "voice": emma, "speed": 1.5 }));
        assert_eq!(
            now.over(&before),
            choices(json!({ "default": emma, "agents": { "echo": echo, "nova": both } }))
        );
    }

    #[test]
    fn each_agent_is_heard_in_what_was_chosen_for_it() {
        let hub = "https://hub.example.com";
        let voices = |hearing: Value| -> Voices {
            serde_json::from_value(json!({ "movedOver": false, "hearing": hearing })).unwrap()
        };
        let of = |agent: &str, more: Value, learning: Value| json!({ "place": "computer", "agent": agent, "more": more, "learning": learning });
        let some = voices(json!([
            of("nova", json!(true), json!("pt-BR")),
            of("echo", json!(true), Value::Null),
            of("juno", json!(false), json!("pt-BR")),
            of("iris", json!(true), json!("tlh")),
            of("vera", json!("often"), json!("es")),
            7,
            { "agent": "scout", "more": true },
            { "place": hub, "agent": "scout", "more": true },
        ]));
        let learning = Hearing::Learning(Language::BrazilianPortuguese);
        for (place, agent, hearing) in [
            ("computer", "nova", learning),
            ("computer", "echo", Hearing::Multilingual),
            ("computer", "juno", Hearing::English),
            ("computer", "iris", Hearing::Multilingual),
            ("computer", "vera", Hearing::English),
            ("computer", "scout", Hearing::English),
            (hub, "scout", Hearing::Multilingual),
            (hub, "nova", Hearing::English),
        ] {
            assert_eq!(some.heard_in(place, agent), hearing, "{agent} of {place}");
        }
        for none in [Value::Null, json!("all"), json!({})] {
            let heard_in = voices(none).heard_in("computer", "nova");
            assert_eq!(heard_in, Hearing::English);
        }
    }

    #[test]
    fn a_computer_hears_learners_only_if_it_says_so() {
        let hears = |said: Value| serde_json::from_value::<Voices>(said).unwrap().hears;
        assert!(hears(json!({ "movedOver": true, "hears": true })));
        assert!(!hears(json!({ "movedOver": true })));
        assert!(!hears(json!({ "movedOver": true, "hears": null })));
    }

    #[test]
    fn there_are_none_until_desk_handed_them_over() {
        assert_eq!(
            voices(false).speaks("computer", "nova", &Choices::default()),
            None
        );
        let none = json!({ "movedOver": true, "default": null, "agents": [] });
        let none: Voices = serde_json::from_value(none).unwrap();
        assert_eq!(none.speaks("computer", "nova", &Choices::default()), None);
    }

    #[test]
    fn a_default_that_cant_be_spoken_in_here_is_the_phones_own_voice() {
        for provider in ["gpt-live", "yet_to_come"] {
            let voices =
                json!({ "movedOver": true, "default": { "provider": provider, "voice": "a" } });
            let voices: Voices = serde_json::from_value(voices).unwrap();
            let voice = voices
                .speaks("computer", "nova", &Choices::default())
                .unwrap();
            assert_eq!(
                (voice.provider, voice.voice),
                (Provider::Kokoro, None),
                "{provider}"
            );
        }
    }
}
