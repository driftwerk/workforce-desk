use std::sync::Arc;
use std::time::Instant;

use desk_mobile_models::{Held, Trying, Unheld};
use desk_mobile_sound::State;
use desk_voice::cascade::Voices;
use desk_voice::conversation::Timing;
use desk_voice::speech::{HearsDesk, Listener, LocalSpeech, Speaker};
use desk_voice::{AudioIn, Cascade, Hearing, Pace, SharedAudioOut, VoiceEvents};
use eyre::Result;
use tokio::sync::watch;

use crate::cloud::{HeardIn, OnlyEnglish};

/// Gives the voice the sound, once it is handed where what is heard goes.
pub type Opens = Box<dyn FnOnce(AudioIn) -> Result<SharedAudioOut> + Send>;

/// What the agent is heard in, which may take a moment to be known.
pub type Knows = Box<dyn FnOnce() -> HeardIn + Send>;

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

/// Loads the voice from `held`, which takes seconds: first what it needs
/// whatever the agent is heard in, as that may not be known yet. Where that is
/// more than English, `more` gives the model for it, and the English one does
/// where there is none or it can't be loaded.
pub fn load(
    held: Held,
    more: impl FnOnce() -> Result<Trying, Unheld>,
    heard_in: Knows,
    events: Arc<dyn VoiceEvents>,
    opens: Opens,
) -> Result<Loaded> {
    let models = held.models();
    let speaker = Arc::new(Speaker::new(models)?);
    let listens = |hearing: Hearing, has_more: bool| {
        let (timing, now) = (Timing::default(), Instant::now());
        Listener::held_open(models, hearing, has_more, Pace::TALK, timing, now)
    };
    let more = (more, Trying::failed);
    let (voice, more) = assembles(speaker, heard_in, more, listens, events, opens)?;
    Ok(Loaded::new(voice, (held, more.map(Trying::loaded))))
}

/// The voice that says things by `kokoro` and hears them by what `listens`
/// gives, with the model for more than English where that could be had: it is
/// tried out here, as a phone with too little memory ends the app over it.
/// `more` gives it, and is given one that couldn't be loaded.
pub(crate) fn assembles<M>(
    kokoro: Arc<dyn LocalSpeech>,
    heard_in: Knows,
    (more, fails): (impl FnOnce() -> Result<M, Unheld>, impl FnOnce(M)),
    listens: impl Fn(Hearing, bool) -> Result<Listener>,
    events: Arc<dyn VoiceEvents>,
    opens: Opens,
) -> Result<(Cascade, Option<M>)> {
    let heard_in = heard_in();
    let hearing = heard_in.hearing;
    let more = (!hearing.is_english()).then(more);
    let listens = |has_more: bool| -> Result<Listener> {
        let mut listener = listens(hearing, has_more)?;
        if has_more {
            listener.tries_out();
        }
        Ok(listener)
    };
    let (listener, more, lacks) = recognises(more, fails, listens)?;
    let listener = match heard_in.begins(lacks) {
        Some(cloud) => listener.with_cloud(cloud),
        None => listener,
    };
    let listener = match more.is_some() && heard_in.is_known() {
        true => listener,
        false => listener.where_only_cloud_knows(),
    };
    let listener = listener.with_hears_desk(heard_in.hears_desk);
    let voices = Voices {
        kokoro,
        cloud: None,
    };
    let voice = Cascade::with_listener(listener, voices, events, opens)?;
    Ok((voice, more))
}

/// Whether the microphone hears Desk speak, and so is given silence meanwhile
/// ([`crate::ear`]), as `state` is each time.
pub(crate) fn hears_desk(state: watch::Receiver<State>) -> HearsDesk {
    Box::new(move || {
        !matches!(
            *state.borrow(),
            State::Running {
                hears_desk: false,
                ..
            }
        )
    })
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
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc::{Sender, channel};

    use eyre::ensure;
    use tokio::sync::mpsc;

    use super::*;
    use crate::ear::Ear;
    use crate::hears::Hears;
    use crate::scripted::{ByLoudness, Phone, RATE, Reader, loads, loads_with};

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

    /// How much is heard at once as a voice is loaded that is heard in `hearing`,
    /// on a phone that has `more`.
    fn tried_out(hearing: Hearing, more: Result<(), Unheld>) -> usize {
        let most: Arc<AtomicUsize> = Arc::default();
        let ear = Ear::on(Phone::new(), || {});
        let events = Arc::new(Hears::new(mpsc::unbounded_channel().0, Arc::clone(&ear)));
        let heard_in: Knows = Box::new(move || {
            let mut heard_in = HeardIn::english();
            heard_in.hearing = hearing;
            heard_in
        });
        let ears = || ByLoudness::new(&[], &most);
        let opens: Opens = Box::new(move |_| Ok(ear));
        let reader = Arc::default();
        let made = loads_with(ears, more, heard_in, &reader, events, opens).unwrap();
        let is_loaded = !hearing.is_english() && more.is_ok();
        assert_eq!(made.1.is_some(), is_loaded);
        most.load(Ordering::SeqCst)
    }

    #[test]
    fn a_second_model_is_tried_out_while_it_is_loaded() {
        assert_eq!(tried_out(Hearing::Multilingual, Ok(())), RATE as usize * 20);
        assert_eq!(tried_out(Hearing::Multilingual, Err(Unheld::Missing)), 0);
        assert_eq!(tried_out(Hearing::English, Ok(())), 0, "nothing is loaded");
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
        let heard_in: Knows = Box::new(HeardIn::english);
        let voice = loads(&[], heard_in, &reader, events, opens).unwrap();
        drop(reader);
        drop(Loaded::new(voice, needs));
        assert_eq!(told.recv(), Ok(true));
    }
}
