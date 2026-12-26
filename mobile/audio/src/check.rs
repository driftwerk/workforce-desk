//! Runs the sound as a conversation would, on a simulator that is asked to
//! (mobile-ios.yml): nothing else runs the Swift. A simulator's microphone
//! gives only silence, and it has no calls, headsets or other apps: what iOS
//! would say of them is pretended.

use std::ffi::{CStr, CString, c_char};
use std::io::Write;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, channel};
use std::time::Instant;

use desk_voice::Models;
use desk_voice::speech::speech_spans;

use super::*;

unsafe extern "C" {
    fn desk_audio_pretend(what: u32, port: *const c_char);
    safe fn desk_audio_catches() -> bool;
    fn desk_audio_route(port: *const c_char) -> u32;
    safe fn desk_audio_describe(told: extern "C" fn(*const c_char));
}

/// In the order of the Swift's own.
#[derive(Clone, Copy)]
enum Pretence {
    Interrupted,
    MayResume,
    Reset,
    Routed,
}

const SPEAKER: &str = "Speaker";
const HEADPHONES: &str = "Headphones";
const HANDS_FREE: &str = "BluetoothHFP";
/// `AVAudioSession.Port`'s own names.
const ROUTES: [(&str, Route); 10] = [
    (SPEAKER, Route::Phone),
    ("Receiver", Route::Phone),
    (HEADPHONES, Route::Wired),
    ("USBAudio", Route::Plugged),
    ("LineOut", Route::Plugged),
    ("BluetoothA2DPOutput", Route::Bluetooth),
    ("BluetoothLE", Route::Bluetooth),
    (HANDS_FREE, Route::HandsFree),
    ("CarAudio", Route::Car),
    ("AirPlay", Route::Other),
];
/// `AVAudioSession.CategoryOptions.allowBluetoothHFP`.
const ALLOWS_HANDS_FREE: u32 = 4;

/// How many pieces the microphone has given.
static PIECES: AtomicUsize = AtomicUsize::new(0);

const LIMIT: Duration = Duration::from_secs(20);
const RATE: u32 = 24_000;

/// Writes what came of it to the app's own folder for passing files.
pub fn run_if_asked() {
    if std::env::var_os("DESK_SOUND_CHECK").is_none() {
        return;
    }
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_secs(3));
        match check() {
            Ok(said) => note(&format!("passed: {said}")),
            Err(why) => note(&format!("FAILED: {why}")),
        }
    });
}

/// Adds `line` to what the check has said, so that where it stops can be seen.
fn note(line: &str) {
    let kept = std::env::temp_dir().join("sound-check.txt");
    let written = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(kept)
        .and_then(|mut file| writeln!(file, "{line}"));
    if let Err(why) = written {
        tracing::error!(error = %why, line, "what came of the sound check couldn't be kept");
    }
}

type Checked<T = ()> = Result<T, String>;

fn check() -> Checked<String> {
    // The speech library is in the app and answers.
    let spans = within("the speech library", || {
        speech_spans(&Models::new("/nowhere"), &[0.0; 512]).is_ok()
    })?;
    ensure(!spans, || "a speech model was loaded that isn't there")?;
    for (port, wanted) in ROUTES {
        let port_named = CString::new(port).map_err(|why| why.to_string())?;
        // SAFETY: the name is there until this returns.
        let route = Route::read(unsafe { desk_audio_route(port_named.as_ptr()) });
        ensure(route == wanted, || format!("{port} is {route:?}"))?;
    }

    let caught = within("catching", || desk_audio_catches())?;
    ensure(caught, || "AVFAudio threw nothing")?;

    let voice = open()?;
    let second = within("opening a second", || Audio(()).open().is_ok())?;
    ensure(!second, || "two conversations have the sound")?;
    let played = speaks_and_hears(&voice)?;
    let cancelling = described()?;
    ensure(cancelling.has("cancels=true"), || {
        format!("echo isn't cancelled on the phone's speaker: {cancelling:?}")
    })?;
    if cancelling.0.contains("disconnects=") {
        ensure(
            cancelling.has("disconnects=true"),
            || "iOS wouldn't stop the sound as headphones go",
        )?;
    }

    is_muted(&voice)?;
    is_interrupted(&voice)?;
    is_reset(&voice)?;
    let without = changes_route(&voice)?;
    let state = state_of(&voice)?;

    let shown = voice.state();
    let last = Arc::clone(&voice);
    within("ending", move || {
        voice.end();
        voice.end();
    })?;
    is(&shown, "it was ended", |state| state == State::Off)?;
    stopped()?;
    within("letting go", move || drop(last))?;
    let again = open()?;
    whole(&tone(&again, 1)?)?;
    within("letting go again", move || drop(again))?;
    Ok(format!(
        "{state:?}, {played}; cancelling {}; without {}",
        cancelling.0, without.0
    ))
}

fn speaks_and_hears(voice: &Arc<Voice>) -> Checked<String> {
    static ODD: AtomicU32 = AtomicU32::new(0);
    PIECES.store(0, Ordering::Relaxed);
    voice.hear(Box::new(|samples, rate| {
        PIECES.fetch_add(1, Ordering::Relaxed);
        if samples.len() != (rate / 50) as usize {
            ODD.fetch_add(1, Ordering::Relaxed);
        }
    }));
    let before = Instant::now();
    let sentences = [tone(voice, 1)?, tone(voice, 1)?];
    for played in sentences {
        whole(&played)?;
    }
    let took = before.elapsed();
    ensure(took >= Duration::from_millis(1_900), || {
        format!("two seconds of speech ended after {took:?}")
    })?;
    let pieces = PIECES.load(Ordering::Relaxed);
    let odd = ODD.load(Ordering::Relaxed);
    ensure(pieces >= 75 && odd == 0, || {
        format!("{pieces} pieces came in {took:?}, {odd} of them odd")
    })?;
    note("speech was played");

    // It is still being turned to the speaker's rate as it is stopped.
    let long = tone_begun(voice, 60);
    std::thread::sleep(Duration::from_millis(500));
    let stops = Arc::clone(voice);
    let before = Instant::now();
    within("stopping", move || stops.stop())?;
    let stopping = before.elapsed();
    cut(&long)?;
    ensure(stopping < Duration::from_millis(500), || {
        format!("it took {stopping:?} to stop")
    })?;
    whole(&tone(voice, 1)?)?;
    note("speech was stopped");
    let its = Arc::clone(voice);
    let (block, lag) = within("asking how late it is", move || (its.block(), its.lag()))?;
    Ok(format!(
        "{pieces} pieces in {took:?}, {block:?} at once, {lag:?} behind, stopped in {stopping:?}"
    ))
}

/// Muted, it gives nothing while speech goes on, whatever comes between, and
/// nothing is made anew for it.
fn is_muted(voice: &Arc<Voice>) -> Checked {
    let state = voice.state();
    let is_so = |wanted: bool| move |state| matches!(state, State::Running { muted, .. } if muted == wanted);
    let before = engines()?;
    mutes(voice, true)?;
    is(&state, "it was muted", is_so(true))?;
    let pieces = PIECES.load(Ordering::Relaxed);
    whole(&tone(voice, 2)?)?;
    pretend(Pretence::Interrupted, None)?;
    is(&state, "it was interrupted muted", |state| {
        let why = Why::Interrupted;
        matches!(state, State::Paused { why: its, muted: true, .. } if its == why)
    })?;
    pretend(Pretence::MayResume, None)?;
    is(&state, "it went on muted", is_so(true))?;
    std::thread::sleep(Duration::from_secs(1));
    let given = PIECES.load(Ordering::Relaxed) - pieces;
    ensure(given == 0, || format!("muted, it gave {given} pieces"))?;
    mutes(voice, false)?;
    is(&state, "it was unmuted", is_so(false))?;
    std::thread::sleep(Duration::from_secs(1));
    let given = PIECES.load(Ordering::Relaxed) - pieces;
    ensure(given >= 25, || format!("unmuted, it gave {given} pieces"))?;
    let made = engines()? - before;
    ensure(made == 0, || format!("muting made {made} engines"))
}

fn mutes(voice: &Arc<Voice>, muted: bool) -> Checked {
    let its = Arc::clone(voice);
    within("muting", move || its.mute(muted))
}

fn is_interrupted(voice: &Arc<Voice>) -> Checked {
    let cut_off = tone_begun(voice, 60);
    pretend(Pretence::Interrupted, None)?;
    cut(&cut_off)?;
    let state = voice.state();
    let interrupted = paused(Why::Interrupted, false);
    is(&state, "it was interrupted", |state| state == interrupted)?;
    stopped()?;
    pretend(Pretence::MayResume, None)?;
    is(&state, "it went on", runs)
}

fn is_reset(voice: &Arc<Voice>) -> Checked {
    let cut_off = tone_begun(voice, 60);
    pretend(Pretence::Reset, None)?;
    cut(&cut_off)?;
    let state = voice.state();
    let reset = paused(Why::SoundReset, true);
    is(&state, "it was reset", |state| state == reset)?;
    stopped()?;
    carries_on(voice)?;
    whole(&tone(voice, 1)?)
}

/// Goes from the speaker to headphones and back, and through phone-call mode.
fn changes_route(voice: &Arc<Voice>) -> Checked<Described> {
    let state = voice.state();
    let by = |wanted: Route| {
        let heard = !matches!(wanted, Route::Phone | Route::Wired);
        move |state| {
            matches!(state, State::Running { route, hears_desk, .. }
                if route == wanted && hears_desk == heard)
        }
    };
    is(&state, "the speaker isn't heard", by(Route::Phone))?;
    // Letting music be after speech sets the mode again, and would hide another.
    std::thread::sleep(Duration::from_millis(2_500));
    pretend(Pretence::Routed, Some(HEADPHONES))?;
    is(&state, "headphones came", by(Route::Wired))?;
    without_cancelling()?;
    // Interrupted there too, so that all that sets the session up has.
    pretend(Pretence::Interrupted, None)?;
    is(&state, "it was interrupted", |s| {
        s == paused(Why::Interrupted, false)
    })?;
    pretend(Pretence::MayResume, None)?;
    is(&state, "it went on by headphones", by(Route::Wired))?;
    whole(&tone(voice, 1)?)?;
    let without = without_cancelling()?;

    let cut_off = tone_begun(voice, 60);
    std::thread::sleep(Duration::from_millis(300));
    pretend(Pretence::Routed, Some(SPEAKER))?;
    cut(&cut_off)?;
    let unplugged = paused(Why::Unplugged, true);
    is(&state, "headphones went", |state| state == unplugged)?;
    stopped()?;
    carries_on(voice)?;

    pretend(Pretence::Routed, Some(HANDS_FREE))?;
    is(&state, "phone-call mode came", by(Route::HandsFree))?;
    let before = engines()?;
    std::thread::sleep(Duration::from_secs(10));
    let made = engines()? - before;
    // Two more tries at most, and one for the simulator's silent microphone.
    // Each counts twice: as the last engine goes, and as the next is made.
    ensure(made <= 6, || {
        format!("it was made anew without end: {made} in ten seconds")
    })?;
    pretend(Pretence::Routed, Some(SPEAKER))?;
    is(&state, "phone-call mode went", |state| state == unplugged)?;
    carries_on(voice)?;
    Ok(without)
}

/// How the session is where echo isn't cancelled, which is to be as it was set.
fn without_cancelling() -> Checked<Described> {
    let without = described()?;
    ensure(without.has("cancels=false"), || {
        format!("echo is cancelled on headphones: {without:?}")
    })?;
    ensure(without.has("mode=AVAudioSessionModeDefault"), || {
        format!("not the default mode: {without:?}")
    })?;
    let options = without.value("options").and_then(|o| o.parse::<u32>().ok());
    ensure(options.is_some_and(|o| o & ALLOWS_HANDS_FREE == 0), || {
        format!("a headset's own microphone is let in: {without:?}")
    })?;
    Ok(without)
}

fn engines() -> Checked<u32> {
    let now = described()?;
    let engines = now.value("engines").and_then(|made| made.parse().ok());
    engines.ok_or_else(|| format!("no engines in {now:?}"))
}

/// How the session is, as the Swift says it.
#[derive(Debug)]
struct Described(String);

impl Described {
    fn has(&self, fact: &str) -> bool {
        self.0.split(' ').any(|said| said == fact)
    }

    fn value(&self, name: &str) -> Option<&str> {
        let mut facts = self.0.split(' ').filter_map(|fact| fact.split_once('='));
        facts.find_map(|(its, value)| (its == name).then_some(value))
    }
}

fn described() -> Checked<Described> {
    static SAID: Mutex<String> = Mutex::new(String::new());
    extern "C" fn told(said: *const c_char) {
        // SAFETY: it is there until this returns.
        let said = unsafe { CStr::from_ptr(said) }.to_string_lossy();
        if let Ok(mut kept) = SAID.lock() {
            *kept = said.into_owned();
        }
    }
    within("saying how it is", || desk_audio_describe(told))?;
    SAID.lock()
        .map(|said| Described(said.clone()))
        .map_err(|why| why.to_string())
}

/// Whatever has it paused or ended, its microphone is off.
fn stopped() -> Checked {
    let now = described()?;
    ensure(now.has("running=false"), || {
        format!("it still runs: {now:?}")
    })
}

fn pretend(what: Pretence, port: Option<&str>) -> Checked {
    let port = port.map(CString::new).transpose();
    let port = port.map_err(|why| why.to_string())?;
    within("pretending", move || {
        let port = port.as_ref().map_or(std::ptr::null(), |p| p.as_ptr());
        // SAFETY: the name is there until this returns.
        unsafe { desk_audio_pretend(what as u32, port) }
    })
}

/// Runs `call`, and says so if it doesn't come back: a check that hangs says
/// nothing.
fn within<T: Send + 'static>(what: &str, call: impl FnOnce() -> T + Send + 'static) -> Checked<T> {
    let (tx, rx) = channel();
    std::thread::spawn(move || {
        let _ = tx.send(call());
    });
    let back = rx.recv_timeout(LIMIT);
    back.map_err(|_| format!("{what} never came back"))
}

fn ensure<S: Into<String>>(holds: bool, why: impl FnOnce() -> S) -> Checked {
    if holds { Ok(()) } else { Err(why().into()) }
}

fn open() -> Checked<Arc<Voice>> {
    let voice = within("opening", || Audio(()).open())?;
    let voice = voice.map_err(|why| why.to_string())?;
    is(&voice.state(), "it runs", runs)?;
    Ok(voice)
}

fn carries_on(voice: &Arc<Voice>) -> Checked {
    let its = Arc::clone(voice);
    within("carrying on", move || its.carry_on())?;
    is(&voice.state(), "it went on as asked", runs)
}

fn paused(why: Why, needs_tap: bool) -> State {
    State::Paused {
        why,
        needs_tap,
        muted: false,
    }
}

fn runs(state: State) -> bool {
    matches!(state, State::Running { .. })
}

fn state_of(voice: &Voice) -> Checked<State> {
    let state = *voice.state().borrow();
    ensure(runs(state), || format!("{state:?} at the end"))?;
    Ok(state)
}

/// Waits for the state to be as `wanted`, and notes `what` that shows.
fn is(state: &watch::Receiver<State>, what: &str, wanted: impl Fn(State) -> bool) -> Checked {
    let since = Instant::now();
    loop {
        let now = *state.borrow();
        if wanted(now) {
            note(what);
            return Ok(());
        }
        ensure(since.elapsed() < LIMIT, || {
            format!("not that {what}, but {now:?} after {LIMIT:?}")
        })?;
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Has a tone said, once all of it has been given to be played.
fn tone(voice: &Arc<Voice>, seconds: u32) -> Checked<Receiver<Ended>> {
    let (rx, given) = say(voice, seconds);
    let given = given.recv_timeout(LIMIT);
    given.map_err(|_| "giving speech never came back".to_string())?;
    Ok(rx)
}

/// The same, without waiting for that.
fn tone_begun(voice: &Arc<Voice>, seconds: u32) -> Receiver<Ended> {
    say(voice, seconds).0
}

fn say(voice: &Arc<Voice>, seconds: u32) -> (Receiver<Ended>, Receiver<()>) {
    let samples: Vec<f32> = (0..seconds * RATE)
        .map(|i| (i as f32 * 0.1).sin() * 0.1)
        .collect();
    let ((tx, rx), (given, is_given)) = (channel(), channel());
    let done = Box::new(move |how| {
        let _ = tx.send(how);
    });
    let voice = Arc::clone(voice);
    std::thread::spawn(move || {
        voice.say(&samples, RATE, done);
        let _ = given.send(());
    });
    (rx, is_given)
}

fn whole(played: &Receiver<Ended>) -> Checked {
    ended(played, Ended::Whole)
}

fn cut(played: &Receiver<Ended>) -> Checked {
    ended(played, Ended::Cut)
}

fn ended(played: &Receiver<Ended>, wanted: Ended) -> Checked {
    let how = played.recv_timeout(LIMIT);
    let how = how.map_err(|_| "speech never ended")?;
    ensure(how == wanted, || format!("speech ended {how:?}"))
}
