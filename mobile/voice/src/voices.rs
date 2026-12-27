use desk_voice::VoiceSpec;
use desk_voice::voices::Provider;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer};
use serde_json::Value;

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

/// One that can't be read counts as unset.
fn readable<'de, D, T>(from: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned,
{
    let one = Value::deserialize(from)?;
    Ok(serde_json::from_value(one).ok())
}

/// Those that can be read.
fn all_readable<'de, D: Deserializer<'de>>(from: D) -> Result<Vec<Agents>, D::Error> {
    let all = readable::<_, Vec<Value>>(from)?.unwrap_or_default();
    let agents = all.into_iter().map(serde_json::from_value);
    Ok(agents.filter_map(Result::ok).collect())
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
    /// The voice `agent` of `place` speaks in; none while there is none.
    pub fn speaks(&self, place: &str, agent: &str) -> Option<VoiceSpec> {
        let is_it = |of: &&Agents| of.place == place && of.agent == agent;
        let own = self.agents.iter().find(is_it).map(|of| &of.own);
        voice_for(own, self.default.as_ref()).filter(|_| self.moved_over)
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
            let voice = voices(true).speaks(place, agent).unwrap();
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
            let voice = some.speaks("computer", agent).unwrap();
            assert_eq!((voice.provider, voice.speed), (Provider::FishAudio, None));
        }
        let voice = voices(Value::Null).speaks("computer", "nova").unwrap();
        assert_eq!(voice.provider, Provider::Kokoro);
    }

    #[test]
    fn there_are_none_until_desk_handed_them_over() {
        assert_eq!(voices(false).speaks("computer", "nova"), None);
        let none = json!({ "movedOver": true, "default": null, "agents": [] });
        let none: Voices = serde_json::from_value(none).unwrap();
        assert_eq!(none.speaks("computer", "nova"), None);
    }

    #[test]
    fn a_default_that_cant_be_spoken_in_here_is_the_phones_own_voice() {
        for provider in ["gpt-live", "yet_to_come"] {
            let voices =
                json!({ "movedOver": true, "default": { "provider": provider, "voice": "a" } });
            let voices: Voices = serde_json::from_value(voices).unwrap();
            let voice = voices.speaks("computer", "nova").unwrap();
            assert_eq!(
                (voice.provider, voice.voice),
                (Provider::Kokoro, None),
                "{provider}"
            );
        }
    }
}
