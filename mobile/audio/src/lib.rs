//! The iPhone's microphone and speaker, for Desk's voice. The page can call
//! none of it. What is done about them is decided in `mobile/sound`; the
//! Swift here only does it.

#![cfg(target_os = "ios")]

#[cfg(target_abi = "sim")]
mod check;

use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use desk_mobile_sound::{Act, Conversation, Event, Facts, Phone, Route, SPEAKER_RATE, Sound};
pub use desk_mobile_sound::{NotOpened, State, Why};
use desk_voice::resample::Resampler;
use desk_voice::{AudioIn, AudioOut};
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime};
use tokio::sync::watch;

type Heard = extern "C" fn(u32, *const f32, usize);
type Said = extern "C" fn(u32, bool, u32, u32, f64) -> u32;
type Wants = extern "C" fn(u64) -> bool;
type Played = extern "C" fn(u64);

unsafe extern "C" {
    fn desk_audio_begin(heard: Heard, said: Said, wants: Wants, played: Played);
    safe fn desk_audio_ask();
    safe fn desk_audio_carry_on();
    safe fn desk_audio_close();
    fn desk_audio_play(id: u64, samples: *const f32, count: usize);
    safe fn desk_audio_hush();
}

struct IPhone;

impl Phone for IPhone {
    fn ask(&self) {
        desk_audio_ask();
    }

    fn carry_on(&self) {
        desk_audio_carry_on();
    }

    fn close(&self) {
        desk_audio_close();
    }

    fn play(&self, id: u64, samples: &[f32]) {
        // SAFETY: the phone copies the samples before it returns.
        unsafe { desk_audio_play(id, samples.as_ptr(), samples.len()) }
    }

    fn hush(&self) {
        desk_audio_hush();
    }
}

static SOUND: LazyLock<Arc<Sound<IPhone>>> = LazyLock::new(|| Arc::new(Sound::new(IPhone)));

extern "C" fn heard(rate: u32, samples: *const f32, count: usize) {
    // SAFETY: the phone gives `count` samples, which stay until this returns.
    SOUND.heard(unsafe { std::slice::from_raw_parts(samples, count) }, rate);
}

extern "C" fn said(event: u32, detail: bool, flags: u32, route: u32, latency: f64) -> u32 {
    let Some(event) = Event::read(event, detail) else {
        return 0;
    };
    let facts = Facts {
        running: flags & 1 != 0,
        on_call: flags & 2 != 0,
        behind: flags & 4 != 0,
        music_stays_low: flags & 8 != 0,
        cancels_echo: flags & 16 != 0,
        route: Route::read(route),
        latency: Duration::try_from_secs_f64(latency).unwrap_or_default(),
    };
    let answer = SOUND.said(event, facts);
    let act = match answer.act {
        Act::Nothing => 0,
        Act::Start => 1,
        Act::Again => 2,
        Act::Release => 3,
    };
    act | u32::from(answer.lowers_music) << 2 | u32::from(answer.looks) << 3
}

extern "C" fn wants(id: u64) -> bool {
    SOUND.wants(id)
}

extern "C" fn played(id: u64) {
    SOUND.played(id);
}

/// The phone's microphone and speaker, which are off until a conversation.
pub struct Audio(());

impl Audio {
    /// Begins a conversation's sound, asking for the microphone if the person
    /// hasn't said yet; it ends when what this gives is dropped. The app has to
    /// be in front, so it is opened before the voice models are loaded:
    /// `Cascade::start` is then given it.
    ///
    /// ```ignore
    /// let voice = audio.open()?;
    /// Cascade::start(&models, voices, events, |input| {
    ///     voice.hear(input);
    ///     Ok(voice)
    /// })
    /// ```
    pub fn open(&self) -> Result<Arc<Voice>, NotOpened> {
        Ok(Arc::new(Voice {
            conversation: SOUND.open()?,
            resampler: Mutex::default(),
        }))
    }
}

/// The sound of one conversation.
pub struct Voice {
    conversation: Conversation<IPhone>,
    resampler: Mutex<Option<Resampler>>,
}

impl Voice {
    pub fn state(&self) -> watch::Receiver<State> {
        self.conversation.state()
    }

    /// Gives `input` what the microphone hears from now on, 20 ms at a time.
    pub fn hear(&self, input: AudioIn) {
        self.conversation.hear(input);
    }

    fn resampler(&self) -> MutexGuard<'_, Option<Resampler>> {
        let slot = self.resampler.lock();
        slot.unwrap_or_else(PoisonError::into_inner)
    }

    /// How long a stretch of sound iOS really gives at once.
    pub fn block(&self) -> Duration {
        self.conversation.block()
    }

    /// The person asked for a paused conversation to go on.
    pub fn carry_on(&self) {
        self.conversation.carry_on();
    }
}

impl AudioOut for Voice {
    fn play(&self, samples: &[f32], rate: u32, done: Box<dyn FnOnce() + Send>) {
        let unplayed = {
            let mut slot = self.resampler();
            let resampler = match &mut *slot {
                Some(resampler) if resampler.from_rate() == rate => resampler,
                slot => slot.insert(Resampler::new(rate, SPEAKER_RATE)),
            };
            let mut samples = resampler.process(samples);
            // `done` has its turn after what came before, even with nothing to say.
            if samples.is_empty() {
                samples.push(0.0);
            }
            self.conversation.play(samples, done)
        };
        if let Some(done) = unplayed {
            done();
        }
    }

    fn stop(&self) {
        *self.resampler() = None;
        self.conversation.stop();
    }

    fn lag(&self) -> Duration {
        self.conversation.lag()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("desk-audio")
        .setup(|app, _| {
            LazyLock::force(&SOUND);
            // SAFETY: these are there for as long as the app is.
            unsafe { desk_audio_begin(heard, said, wants, played) }
            app.manage(Audio(()));
            #[cfg(target_abi = "sim")]
            check::run_if_asked();
            Ok(())
        })
        .build()
}
