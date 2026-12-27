use std::sync::Arc;
use std::time::Instant;

use desk_mobile_models::Held;
use desk_voice::cascade::Voices;
use desk_voice::conversation::Timing;
use desk_voice::speech::{Listener, Speaker};
use desk_voice::{AudioIn, Cascade, Pace, SharedAudioOut, VoiceEvents};
use eyre::Result;

use crate::mine::Telling;

/// Gives the voice the sound, once it is handed where what is heard goes.
pub type Opens = Box<dyn FnOnce(AudioIn) -> Result<SharedAudioOut> + Send>;

/// A voice, with what it needs for as long as it is there: it reads more of its
/// models as it goes. The fields are dropped in this order.
pub struct Loaded {
    pub voice: Cascade,
    /// Whether it can tell the person from others.
    pub judges: bool,
    _needs: Box<dyn Send + Sync>,
}

impl Loaded {
    pub fn new(voice: Cascade, judges: bool, needs: impl Send + Sync + 'static) -> Self {
        Self {
            voice,
            judges,
            _needs: Box::new(needs),
        }
    }

    /// Lets go of it once it made out all it heard. `tells` whether it could,
    /// before what it needed goes too.
    pub fn finish(self, tells: impl FnOnce(bool)) {
        tells(self.voice.finish());
    }
}

/// Loads the voice from `held`, which takes seconds, and with it what tells the
/// person from others, if that can be: a conversation goes on without.
pub fn load(
    held: Held,
    telling: Option<Telling>,
    events: Arc<dyn VoiceEvents>,
    opens: Opens,
) -> Result<Loaded> {
    let models = held.models();
    let listener = Listener::held_open(models, Pace::TALK, Timing::default(), Instant::now())?;
    let told = telling.and_then(|telling| {
        let failed = |why: &_| tracing::warn!(error = %why, "voices can't be told apart");
        telling.loads(models).inspect_err(failed).ok()
    });
    let (listener, needs) = match told {
        Some((judge, needs)) => (listener.with_judge(judge).hearing_everyone(), Some(needs)),
        None => (listener, None),
    };
    let voices = Voices {
        kokoro: Arc::new(Speaker::new(models)?),
        cloud: None,
    };
    let voice = Cascade::with_listener(listener, voices, events, opens)?;
    Ok(Loaded::new(voice, needs.is_some(), (held, needs)))
}

#[cfg(test)]
mod tests {
    use std::sync::Weak;
    use std::sync::mpsc::{Sender, channel};

    use tokio::sync::mpsc;

    use super::*;
    use crate::ear::Ear;
    use crate::hears::Hears;
    use crate::scripted::{Phone, Reader, loads};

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
        let voice = loads(&[], &reader, events, opens).unwrap();
        drop(reader);
        drop(Loaded::new(voice, false, needs));
        assert_eq!(told.recv(), Ok(true));
    }
}
