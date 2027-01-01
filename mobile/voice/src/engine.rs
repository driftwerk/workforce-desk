use std::sync::Arc;
use std::time::Instant;

use desk_mobile_models::{Held, Trying, Unheld};
use desk_voice::cascade::Voices;
use desk_voice::conversation::Timing;
use desk_voice::speech::{Listener, Speaker};
use desk_voice::{AudioIn, Cascade, Pace, SharedAudioOut, VoiceEvents};
use eyre::Result;

use crate::cloud::{HeardIn, OnlyEnglish};

/// Gives the voice the sound, once it is handed where what is heard goes.
pub type Opens = Box<dyn FnOnce(AudioIn) -> Result<SharedAudioOut> + Send>;

/// A voice, with what it needs for as long as it is there: it reads more of its
/// models as it goes. The fields are dropped in this order.
pub struct Loaded {
    pub voice: Cascade,
    _needs: Box<dyn Send + Sync>,
}

impl Loaded {
    pub fn new(voice: Cascade, needs: impl Send + Sync + 'static) -> Self {
        Self {
            voice,
            _needs: Box::new(needs),
        }
    }

    /// Lets go of it once it made out all it heard. `tells` whether it could,
    /// before what it needed goes too.
    pub fn finish(self, tells: impl FnOnce(bool)) {
        tells(self.voice.finish());
    }
}

/// Loads the voice from `held`, which takes seconds. Where the agent is heard in
/// more than English, `more` gives the model for that, and the English one does
/// where there is none or it can't be loaded.
pub fn load(
    held: Held,
    more: impl FnOnce() -> Result<Trying, Unheld>,
    heard_in: &HeardIn,
    events: Arc<dyn VoiceEvents>,
    opens: Opens,
) -> Result<Loaded> {
    let models = held.models();
    let hearing = heard_in.hearing;
    let more = (!hearing.is_english()).then(more);
    let listens = |has_more| {
        let (timing, now) = (Timing::default(), Instant::now());
        Listener::held_open(models, hearing, has_more, Pace::TALK, timing, now)
    };
    let (listener, more, lacks) = recognises(more, Trying::failed, listens)?;
    let listener = match heard_in.begins(lacks) {
        Some(cloud) => listener.with_cloud(cloud),
        None => listener,
    };
    let voices = Voices {
        kokoro: Arc::new(Speaker::new(models)?),
        cloud: None,
    };
    let voice = Cascade::with_listener(listener, voices, events, opens)?;
    Ok(Loaded::new(voice, (held, more.map(Trying::loaded))))
}

/// Has `listens` load the recogniser for more than English, if `more` is that,
/// or else the English one: then with why. `fails` is given one that couldn't be
/// loaded.
fn recognises<L, M>(
    more: Option<Result<M, Unheld>>,
    fails: impl FnOnce(M),
    listens: impl Fn(bool) -> Result<L>,
) -> Result<(L, Option<M>, Option<OnlyEnglish>)> {
    let why = match more {
        None => None,
        Some(Err(Unheld::Missing)) => Some(OnlyEnglish::NotFetched),
        Some(Err(Unheld::CantLoad)) => Some(OnlyEnglish::CantLoad),
        Some(Ok(more)) => match listens(true) {
            Ok(listener) => return Ok((listener, Some(more), None)),
            Err(why) => {
                tracing::warn!(error = %why, "the model for more languages couldn't be loaded");
                fails(more);
                Some(OnlyEnglish::CantLoad)
            }
        },
    };
    Ok((listens(false)?, None, why))
}

#[cfg(test)]
mod tests {
    use std::sync::Weak;
    use std::sync::mpsc::{Sender, channel};

    use eyre::ensure;
    use tokio::sync::mpsc;

    use super::*;
    use crate::ear::Ear;
    use crate::hears::Hears;
    use crate::scripted::{Phone, Reader, loads};

    #[test]
    fn a_model_that_cant_be_loaded_gives_way_to_the_english_one() {
        for (more, is_loaded, lacks) in [
            (None, false, None),
            (Some(Ok(())), true, None),
            (
                Some(Err(Unheld::Missing)),
                false,
                Some(OnlyEnglish::NotFetched),
            ),
            (
                Some(Err(Unheld::CantLoad)),
                false,
                Some(OnlyEnglish::CantLoad),
            ),
        ] {
            let came = recognises(more, |()| panic!("it was loaded"), Ok);
            assert_eq!(came.unwrap(), (is_loaded, more.and_then(Result::ok), lacks));
        }
        let mut has_failed = false;
        let only_english = |has_more: bool| {
            ensure!(!has_more, "too big");
            Ok("English")
        };
        let came = recognises(Some(Ok(())), |()| has_failed = true, only_english);
        let lacks = Some(OnlyEnglish::CantLoad);
        assert_eq!(came.unwrap(), ("English", None, lacks));
        assert!(has_failed);
    }

    struct Needs(Weak<Reader>, Sender<bool>);

    impl Drop for Needs {
        fn drop(&mut self) {
            let _ = self.1.send(self.0.upgrade().is_none());
        }
    }

    #[test]
    fn what_a_voice_needs_is_let_go_of_after_it() {
        let reader = Arc::new(Reader::default());
        let (tells, told) = channel();
        let needs = Needs(Arc::downgrade(&reader), tells);
        let ear = Ear::on(Phone::new(), || {});
        let events = Arc::new(Hears::new(mpsc::unbounded_channel().0, Arc::clone(&ear)));
        let opens: Opens = Box::new(move |_| Ok(ear));
        let voice = loads(&[], &HeardIn::english(), &reader, events, opens).unwrap();
        drop(reader);
        drop(Loaded::new(voice, needs));
        assert_eq!(told.recv(), Ok(true));
    }
}
