use desk_voice::models::{ASR, Model, SPEAKER, TTS, VAD, VOXLOCK};
use serde::{Deserialize, Serialize};

/// What the person fetches, and removes, as one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Name {
    /// What any spoken conversation needs.
    Talk,
    /// What tells the person's voice from others'.
    MyVoice,
    #[cfg(test)]
    Another,
}

/// What a model is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Does {
    Notices,
    Understands,
    Speaks,
    /// Knows whose voice it is.
    Recognises,
    /// Takes what others say out of what is heard.
    Separates,
}

pub struct Set {
    pub name: Name,
    pub parts: &'static [(Does, &'static Model)],
}

impl Set {
    pub fn models(&self) -> Vec<&'static Model> {
        self.parts.iter().map(|(_, model)| *model).collect()
    }

    pub fn size(&self) -> u64 {
        self.parts.iter().map(|(_, model)| model.size()).sum()
    }
}

pub const SETS: &[Set] = &[
    Set {
        name: Name::Talk,
        parts: &[
            (Does::Notices, &VAD),
            (Does::Understands, &ASR),
            (Does::Speaks, &TTS),
        ],
    },
    Set {
        name: Name::MyVoice,
        parts: &[(Does::Recognises, &SPEAKER), (Does::Separates, &VOXLOCK)],
    },
];

#[cfg(test)]
mod tests {
    use desk_voice::models::PHONE;

    use super::*;

    #[test]
    fn what_is_fetched_to_talk_is_what_a_conversation_runs_on() {
        let ids = |models: &[&Model]| models.iter().map(|m| m.id).collect::<Vec<_>>();
        assert_eq!(ids(&SETS[0].models()), ids(&PHONE));
        assert_eq!(ids(&SETS[1].models()), ids(&[&SPEAKER, &VOXLOCK]));
        assert_eq!(SETS[1].size(), 108_366_602);
    }
}
