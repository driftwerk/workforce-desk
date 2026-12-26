use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

use desk_voice::cascade::Voices;
use desk_voice::conversation::Timing;
use desk_voice::models::PHONE;
use desk_voice::speech::{Listener, Speaker};
use desk_voice::{AudioIn, Cascade, Models, Pace, SharedAudioOut, VoiceEvents};
use eyre::Result;
use serde::Serialize;

/// A speech model that isn't on this phone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Missing {
    pub id: &'static str,
    pub bytes: u64,
}

/// The speech models that a conversation needs and `folder` doesn't have.
pub fn missing(folder: &Path) -> Vec<Missing> {
    let missing = Models::new(folder).missing(&PHONE).into_iter();
    missing
        .map(|model| Missing {
            id: model.id,
            bytes: model.sources.iter().map(|source| source.size).sum(),
        })
        .collect()
}

/// Gives the voice the sound, once it is handed where what is heard goes.
pub type Opens = Box<dyn FnOnce(AudioIn) -> Result<SharedAudioOut> + Send>;

/// Loads the voice from the speech models in `folder`, which takes seconds.
pub fn load(folder: &Path, events: Arc<dyn VoiceEvents>, opens: Opens) -> Result<Cascade> {
    let models = Models::new(folder);
    let listener = Listener::held_open(&models, Pace::TALK, Timing::default(), Instant::now())?;
    let voices = Voices {
        kokoro: Arc::new(Speaker::new(&models)?),
        cloud: None,
    };
    Cascade::with_listener(listener, voices, events, opens)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_missing_is_told_with_its_size() {
        let folder = tempfile::tempdir().unwrap();
        let missing = missing(folder.path());
        assert_eq!(missing.len(), PHONE.len());
        assert!(missing.iter().all(|model| model.bytes > 100_000));
        assert_eq!(missing[0].id, PHONE[0].id);
        assert_eq!(
            serde_json::to_value(&missing[0]).unwrap(),
            serde_json::json!({ "id": missing[0].id, "bytes": missing[0].bytes })
        );
    }
}
