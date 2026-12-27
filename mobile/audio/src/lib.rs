//! The iPhone's microphone and speaker, for Desk's voice. The page can call
//! none of it. What is done about them is decided in `mobile/sound`; the
//! Swift here only does it.

#![cfg(target_os = "ios")]

#[cfg(target_abi = "sim")]
mod check;

use std::sync::{Arc, LazyLock};
use std::time::Duration;

use desk_mobile_sound::{
    Act, Conversation, Converts, Done, Event, Facts, Hears, Phone, SPEAKER_RATE, Sound,
};
pub use desk_mobile_sound::{Ended, Mode, NotOpened, Route, State, Why};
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
    safe fn desk_audio_modes();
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

    fn converts(&self, rate: u32) -> Converts {
        let mut resampler = Resampler::new(rate, SPEAKER_RATE);
        Box::new(move |samples| resampler.process(samples))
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
        mode: Mode::read(flags >> 5 & 3),
        latency: Duration::try_from_secs_f64(latency).unwrap_or_default(),
    };
    let answer = SOUND.said(event, facts);
    let act = match answer.act {
        Act::Nothing => 0,
        Act::Start => 1,
        Act::Again => 2,
        Act::Stop => 3,
        Act::Release => 4,
    };
    act | u32::from(answer.lowers_music) << 3 | u32::from(answer.looks) << 4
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
    /// hasn't said yet; it ends with [`Voice::end`], or once nobody holds what
    /// this gives. The app has to be in front, so it is opened before the voice models are loaded:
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
        SOUND
            .open()
            .map(|conversation| Arc::new(Voice(conversation)))
    }

    /// Has iOS show its microphone modes, which it may offer only while the
    /// microphone is on.
    pub fn shows_modes(&self) {
        desk_audio_modes();
    }
}

/// The sound of one conversation.
///
/// While [`State::Running`] says that the microphone `hears_desk`, whoever
/// holds this must not listen while Desk speaks, nor for [`AudioOut::lag`]
/// after.
pub struct Voice(Conversation<IPhone>);

impl Voice {
    pub fn state(&self) -> watch::Receiver<State> {
        self.0.state()
    }

    /// Gives `input` what the microphone hears from now on, 20 ms at a time.
    pub fn hear(&self, input: AudioIn) {
        self.0.hear(input);
    }

    /// [`AudioOut::play`], with `done` told whether all of it was played:
    /// [`Ended::Cut`] if not, whatever the reason, also when it is refused and
    /// `done` runs before this is back.
    pub fn say(&self, samples: &[f32], rate: u32, done: Done) {
        self.0.play(samples, rate, done);
    }

    /// Gives nobody what the microphone hears, or does again, at once and
    /// without a break in what is played; it works while the phone is locked.
    /// The microphone itself stays on, and so does iOS's orange light: iOS
    /// wouldn't turn it on again for an app that isn't in front.
    pub fn mute(&self, muted: bool) {
        self.0.mute(muted);
    }

    /// How long a stretch of sound iOS really gives at once.
    pub fn block(&self) -> Duration {
        self.0.block()
    }

    /// The person asked for a paused conversation to go on.
    pub fn carry_on(&self) {
        self.0.carry_on();
    }

    /// Turns the microphone and the speaker off at once, whoever else still
    /// holds this. It may be called again.
    pub fn end(&self) {
        self.0.end();
    }
}

impl desk_mobile_voice::Sound for Voice {
    fn state(&self) -> watch::Receiver<State> {
        self.state()
    }

    fn hear(&self, hears: Hears) {
        self.hear(hears);
    }

    fn say(&self, samples: &[f32], rate: u32, done: Done) {
        self.say(samples, rate, done);
    }

    fn stop(&self) {
        self.0.stop();
    }

    fn lag(&self) -> Duration {
        self.0.lag()
    }

    fn mute(&self, on: bool) {
        self.mute(on);
    }

    fn carry_on(&self) {
        self.carry_on();
    }

    fn end(&self) {
        self.end();
    }
}

impl AudioOut for Voice {
    fn play(&self, samples: &[f32], rate: u32, done: Box<dyn FnOnce() + Send>) {
        self.say(samples, rate, Box::new(|_| done()));
    }

    fn stop(&self) {
        self.0.stop();
    }

    fn lag(&self) -> Duration {
        self.0.lag()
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
