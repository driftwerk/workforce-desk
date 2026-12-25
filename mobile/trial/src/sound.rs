use std::fmt::{Display, Formatter};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use desk_voice::SharedAudioOut;
use desk_voice::resample::{Resampler, SPEECH_RATE};
use desk_voice::speech::{Speaker, SpeechFinder, Transcriber};
use eyre::{Result, eyre};

use crate::bench::{Bench, OPENINGS, SENTENCE_LIMIT, WORDS_LIMIT, first, lasting, passage, spoken};
use crate::phone::{Event, Heat, Piece, megabytes};
use crate::times::{Times, ms};

/// The speech each round takes words from.
const HEARD: Duration = Duration::from_secs(5);
/// Less than this between two pieces of sound is no gap.
const GAP: f64 = 0.05;
/// How long the microphone gives nothing before that is said.
const SILENT_FOR: Duration = Duration::from_secs(2);
/// How much longer than its sound a sentence may take to play.
const GRACE: Duration = Duration::from_secs(5);
const LOOK: Duration = Duration::from_millis(200);

/// How long the sound is kept going, and how often words are taken and a
/// sentence spoken.
#[derive(Debug, Clone, Copy)]
pub struct Plan {
    pub length: Duration,
    pub every: Duration,
}

impl Default for Plan {
    fn default() -> Self {
        Self {
            length: Duration::from_secs(15 * 60),
            every: Duration::from_secs(60),
        }
    }
}

/// What was heard over some time.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct Heard {
    seconds: f64,
    /// Of it, how much was nothing at all: what a microphone gives when it is
    /// taken away.
    empty: f64,
    speech: f64,
    stretches: usize,
    squares: f64,
    samples: usize,
    /// The longest any of it waited for the voice detector.
    late: f64,
    resampling: Duration,
    finding: Duration,
}

impl Heard {
    fn take(&mut self, piece: &Piece) {
        self.seconds += piece.seconds();
        self.samples += piece.samples.len();
        self.squares += piece
            .samples
            .iter()
            .map(|s| f64::from(*s).powi(2))
            .sum::<f64>();
        if piece.samples.iter().all(|s| *s == 0.0) {
            self.empty += piece.seconds();
        }
    }

    fn level(&self) -> f64 {
        let mean = self.squares / self.samples.max(1) as f64;
        10.0 * mean.max(1e-12).log10()
    }
}

impl Display for Heard {
    fn fmt(&self, f: &mut Formatter<'_>) -> std::fmt::Result {
        let share = |t: Duration| 100.0 * t.as_secs_f64() / self.seconds.max(1e-9);
        write!(
            f,
            "heard {:.1} s at {:.0} dB, {:.1} s of it empty, speech for {:.1} s in {}; \
             voice detector busy {:.1}% (and {:.1}% to resample), at most {:.2} s behind",
            self.seconds,
            self.level(),
            self.empty,
            self.speech,
            self.stretches,
            share(self.finding),
            share(self.resampling),
            self.late
        )
    }
}

/// The microphone's sound as it comes, for what is missing between.
#[derive(Debug, Default)]
struct Stream {
    ends: Option<f64>,
}

impl Stream {
    /// How many seconds are missing just before `piece`.
    fn follow(&mut self, piece: &Piece) -> Option<f64> {
        let missing = self.ends.map(|ends| piece.at - ends);
        self.ends = Some(piece.at + piece.seconds());
        missing.filter(|m| *m > GAP)
    }
}

#[derive(Debug, Default)]
struct Tally {
    since_round: Heard,
    heard: f64,
    gaps: Vec<f64>,
    interrupted: usize,
    started: usize,
    failed: usize,
    routes: usize,
    hottest: Heat,
}

impl Tally {
    fn note(&mut self, event: &Event) {
        match event {
            Event::Interrupted => self.interrupted += 1,
            Event::Started { .. } => self.started += 1,
            Event::Failed { .. } => self.failed += 1,
            Event::Route { .. } => self.routes += 1,
            Event::Heat { now } => self.warm(*now),
            Event::InterruptionOver { .. } | Event::Phone { .. } => {}
        }
    }

    fn warm(&mut self, heat: Heat) {
        self.hottest = self.hottest.max(heat);
    }
}

impl Display for Tally {
    fn fmt(&self, f: &mut Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "{:.1} s heard; {} gaps, {:.1} s in all, the longest {:.1} s; interrupted {}; \
             sound restarted {}; failures {}; route changes {}; hottest {}",
            self.heard,
            self.gaps.len(),
            self.gaps.iter().fold(0.0, |all, gap| all + gap),
            self.gaps.iter().copied().fold(0.0, f64::max),
            self.interrupted,
            self.started.saturating_sub(1),
            self.failed,
            self.routes,
            self.hottest
        )
    }
}

/// Says each line with how long the test had run.
#[derive(Clone)]
struct Log {
    bench: Bench,
    began: SystemTime,
}

impl Log {
    fn elapsed(&self) -> Duration {
        self.began.elapsed().unwrap_or_default()
    }

    fn say(&self, line: impl Display) {
        self.bench.say(format!("{} {line}", clock(self.elapsed())));
    }
}

fn clock(at: Duration) -> String {
    let tenths = at.as_millis() / 100;
    format!(
        "{:02}:{:02}.{}",
        tenths / 600,
        tenths / 10 % 60,
        tenths % 10
    )
}

fn now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
}

fn locked<T>(shared: &Mutex<T>) -> MutexGuard<'_, T> {
    shared.lock().unwrap_or_else(PoisonError::into_inner)
}

enum Said {
    Piece(Piece),
    Event(Event),
}

/// The voice detector, run on all the microphone gives.
struct Ears {
    finder: SpeechFinder,
    resampler: Resampler,
    stream: Stream,
    /// How long a piece lasts, in milliseconds, and its rate.
    shape: Option<(u64, u32)>,
    quiet_since: Instant,
    quiet_said: bool,
    tally: Arc<Mutex<Tally>>,
    log: Log,
}

impl Ears {
    fn new(finder: SpeechFinder, tally: Arc<Mutex<Tally>>, log: Log) -> Self {
        Self {
            finder,
            resampler: Resampler::new(SPEECH_RATE, SPEECH_RATE),
            stream: Stream::default(),
            shape: None,
            quiet_since: Instant::now(),
            quiet_said: false,
            tally,
            log,
        }
    }

    fn run(mut self, says: &Receiver<Said>, over: &AtomicBool) {
        while !over.load(Ordering::Relaxed) {
            match says.recv_timeout(LOOK) {
                Ok(Said::Piece(piece)) => self.hear(&piece),
                Ok(Said::Event(event)) => {
                    locked(&self.tally).note(&event);
                    self.log.say(event);
                }
                Err(RecvTimeoutError::Timeout) => self.wait(),
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
    }

    fn wait(&mut self) {
        if !self.quiet_said && self.quiet_since.elapsed() > SILENT_FOR {
            self.quiet_said = true;
            self.log.say("the microphone has gone quiet");
        }
    }

    fn hear(&mut self, piece: &Piece) {
        self.quiet_since = Instant::now();
        let again = std::mem::take(&mut self.quiet_said);
        let missing = self.stream.follow(piece);
        if let Some(seconds) = missing {
            self.log
                .say(format!("GAP: {seconds:.2} s of sound missing"));
        } else if again {
            self.log.say("the microphone is heard again");
        }
        self.shaped(piece);
        let started = Instant::now();
        let speech = self.resampler.process(&piece.samples);
        let resampled = Instant::now();
        let spans = self.finder.feed(&speech);
        let found = resampled.elapsed();

        let mut tally = locked(&self.tally);
        tally.gaps.extend(missing);
        tally.heard += piece.seconds();
        let heard = &mut tally.since_round;
        heard.take(piece);
        heard.stretches += spans.len();
        heard.speech += spans
            .iter()
            .map(|s| s.len() as f64 / f64::from(SPEECH_RATE))
            .sum::<f64>();
        heard.resampling += resampled - started;
        heard.finding += found;
        heard.late = heard.late.max(now() - piece.at - piece.seconds());
    }

    /// Follows the rate the phone gives, and says what it is.
    fn shaped(&mut self, piece: &Piece) {
        let shape = ((piece.seconds() * 1_000.0).round() as u64, piece.rate);
        if self.shape == Some(shape) {
            return;
        }
        if self.shape.is_none_or(|(_, rate)| rate != piece.rate) {
            self.resampler = Resampler::new(piece.rate, SPEECH_RATE);
        }
        self.shape = Some(shape);
        self.log.say(format!(
            "the microphone gives {} ms at a time, at {} Hz",
            shape.0, shape.1
        ));
    }
}

/// The microphone, the speaker and the voice detector, going until dropped.
struct Open<'a> {
    bench: &'a Bench,
    out: SharedAudioOut,
    over: Arc<AtomicBool>,
    ears: Option<JoinHandle<()>>,
}

impl<'a> Open<'a> {
    fn new(bench: &'a Bench, ears: Ears) -> Result<Self> {
        let (tx, rx) = channel();
        let events = tx.clone();
        let out = bench.phone.open(
            Box::new(move |piece| {
                let _ = tx.send(Said::Piece(piece));
            }),
            Box::new(move |event| {
                let _ = events.send(Said::Event(event));
            }),
        )?;
        let mut open = Self {
            bench,
            out,
            over: Arc::default(),
            ears: None,
        };
        let over = Arc::clone(&open.over);
        open.ears = Some(
            std::thread::Builder::new()
                .name("voice-trial-ears".into())
                .spawn(move || ears.run(&rx, &over))?,
        );
        Ok(open)
    }
}

impl Drop for Open<'_> {
    fn drop(&mut self) {
        self.bench.phone.close();
        self.over.store(true, Ordering::Relaxed);
        if self.ears.take().is_some_and(|ears| ears.join().is_err()) {
            tracing::error!("the trial's voice detector broke");
        }
    }
}

struct Round<'a> {
    out: &'a SharedAudioOut,
    transcriber: &'a Transcriber,
    speaker: &'a Speaker,
    speech: &'a [f32],
}

impl Round<'_> {
    /// Takes words from the same speech each time, then makes a sentence and
    /// plays it to its end: how long the words and the sentence took, and how
    /// playing it went.
    fn go(&self, opening: &str) -> Result<(Duration, Duration, String)> {
        let started = Instant::now();
        self.transcriber.transcribe(self.speech);
        let words = started.elapsed();
        let started = Instant::now();
        let audio = spoken(self.speaker, opening)?;
        let sentence = started.elapsed();

        let length = Duration::from_secs_f64(audio.samples.len() as f64 / f64::from(audio.rate));
        let (tx, rx) = channel();
        let started = Instant::now();
        self.out.play(
            &audio.samples,
            audio.rate,
            Box::new(move || {
                let _ = tx.send(());
            }),
        );
        let ended = rx.recv_timeout(length + GRACE).is_ok();
        let took = started.elapsed();
        Ok((words, sentence, played(length, took, ended)))
    }
}

fn played(length: Duration, took: Duration, ended: bool) -> String {
    let (length, took) = (length.as_secs_f64(), took.as_secs_f64());
    if !ended {
        format!("PLAYING NEVER ENDED ({length:.1} s of sound)")
    } else if took < length * 0.9 {
        format!("PLAYING WAS CUT SHORT after {took:.1} of {length:.1} s")
    } else {
        format!("played {length:.1} s in {took:.1} s")
    }
}

pub(crate) fn run(bench: &Bench, plan: &Plan) -> Result<()> {
    let transcriber = Transcriber::new(&bench.models)?;
    let speaker = Speaker::new(&bench.models)?;
    let speech = passage(&speaker, HEARD)?;
    let speech = first(&speech, HEARD);
    let finder = SpeechFinder::new(&bench.models)?;
    let at_first = bench.phone.condition()?;
    bench.say(format!(
        "Voice detector, words (110M) and Kokoro loaded: {at_first}"
    ));

    let log = Log {
        bench: bench.clone(),
        began: SystemTime::now(),
    };
    let tally = Arc::new(Mutex::new(Tally::default()));
    locked(&tally).warm(at_first.heat);
    let open = Open::new(bench, Ears::new(finder, Arc::clone(&tally), log.clone()))?;
    let round = Round {
        out: &open.out,
        transcriber: &transcriber,
        speaker: &speaker,
        speech,
    };
    let rounds = rounds(bench, plan, &log, &tally, &round)?;
    drop(open);

    let (words, sentences): (Vec<_>, Vec<_>) = rounds.into_iter().unzip();
    let (words, sentences) = (Times(words), Times(sentences));
    let end = bench.phone.condition()?;
    let tally = locked(&tally);
    bench.say(format!("\nIn {}: {}", clock(log.elapsed()), *tally));
    bench.say(format!(
        "Words for {} s of speech: {words}: {}",
        lasting(speech).as_secs(),
        words.against(WORDS_LIMIT)
    ));
    bench.say(format!(
        "A first sentence: {sentences}: {}",
        sentences.against(SENTENCE_LIMIT)
    ));
    bench.say(format!(
        "At the end: {end}, most memory since Desk opened {} MB",
        megabytes(end.most_memory)
    ));
    Ok(())
}

/// A round at the start and each time one is due, until the plan's end or
/// Stop: how long each took to get its words, and to make its sentence.
fn rounds(
    bench: &Bench,
    plan: &Plan,
    log: &Log,
    tally: &Mutex<Tally>,
    round: &Round,
) -> Result<Vec<(Duration, Duration)>> {
    let mut times = Vec::new();
    for (n, opening) in (0u32..).zip(OPENINGS.iter().cycle()) {
        let due = plan.every * n;
        if due > plan.length {
            break;
        }
        while log.elapsed() < due && !bench.stopped() {
            std::thread::sleep(LOOK);
        }
        if bench.stopped() {
            break;
        }
        match round.go(opening) {
            Ok((words, sentence, played)) => {
                times.push((words, sentence));
                log.say(format!(
                    "round {}: words {}, sentence {}, {played}",
                    n + 1,
                    ms(words),
                    ms(sentence)
                ));
            }
            Err(why) => log.say(format!("round {} FAILED: {why:#}", n + 1)),
        }
        let phone = bench.phone.condition()?;
        let heard = {
            let mut tally = locked(tally);
            tally.warm(phone.heat);
            std::mem::take(&mut tally.since_round)
        };
        log.say(heard);
        log.say(format!(
            "{phone}; {}, {}, {}",
            if phone.locked { "locked" } else { "unlocked" },
            if phone.in_front {
                "Desk in front"
            } else {
                "Desk behind"
            },
            if phone.other_sound {
                "another app is playing"
            } else {
                "nothing else is playing"
            }
        ));
    }
    if times.is_empty() && !bench.stopped() {
        return Err(eyre!("no round worked"));
    }
    Ok(times)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn piece(at: f64, seconds: f64, value: f32) -> Piece {
        Piece {
            at,
            rate: 1_000,
            samples: vec![value; (seconds * 1_000.0) as usize],
        }
    }

    #[test]
    fn only_sound_that_is_missing_is_a_gap() {
        let mut stream = Stream::default();
        assert_eq!(stream.follow(&piece(100.0, 0.1, 0.1)), None);
        assert_eq!(stream.follow(&piece(100.12, 0.1, 0.1)), None);
        let missing = stream.follow(&piece(101.0, 0.1, 0.1)).unwrap();
        assert!((missing - 0.78).abs() < 1e-6, "{missing}");
        assert_eq!(stream.follow(&piece(101.1, 0.1, 0.1)), None);
        // The phone's clock was set back.
        assert_eq!(stream.follow(&piece(50.0, 0.1, 0.1)), None);
    }

    #[test]
    fn what_was_heard_is_told_apart_from_nothing_at_all() {
        let mut heard = Heard::default();
        heard.take(&piece(0.0, 1.0, 0.1));
        heard.take(&piece(1.0, 1.0, 0.0));
        assert_eq!((heard.seconds, heard.empty), (2.0, 1.0));
        assert!((heard.level() + 23.0).abs() < 0.1, "{}", heard.level());
        assert!(
            Heard::default()
                .to_string()
                .starts_with("heard 0.0 s at -120 dB")
        );
    }

    #[test]
    fn the_whole_test_is_summed_up() {
        let mut tally = Tally {
            heard: 899.5,
            gaps: vec![0.2, 1.3],
            ..Tally::default()
        };
        let started = Event::Started {
            why: "at first".into(),
            route: String::new(),
            cancels_echo: false,
        };
        for event in [
            started.clone(),
            Event::Interrupted,
            started,
            Event::Heat { now: Heat::Serious },
            Event::Heat { now: Heat::Fair },
        ] {
            tally.note(&event);
        }
        assert_eq!(
            tally.to_string(),
            "899.5 s heard; 2 gaps, 1.5 s in all, the longest 1.3 s; interrupted 1; \
             sound restarted 1; failures 0; route changes 0; hottest serious"
        );
    }

    #[test]
    fn a_sentence_that_did_not_play_to_its_end_stands_out() {
        let s = Duration::from_secs;
        assert_eq!(played(s(2), s(2), true), "played 2.0 s in 2.0 s");
        assert!(played(s(2), s(1), true).starts_with("PLAYING WAS CUT SHORT"));
        assert!(played(s(2), s(7), false).starts_with("PLAYING NEVER ENDED"));
    }

    #[test]
    fn the_clock_has_minutes_seconds_and_tenths() {
        assert_eq!(clock(Duration::from_millis(754_360)), "12:34.3");
    }
}
