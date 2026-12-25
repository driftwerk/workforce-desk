use std::fmt::{Display, Formatter};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use desk_voice::resample::{Resampler, SPEECH_RATE};
use desk_voice::speech::SpeechFinder;

use crate::bench::{Bench, LOOK, decibels, minutes, now, squares};
use crate::phone::{Event, Heat, Piece};
use crate::talk::Talk;

/// Less than this between two pieces of sound is no gap.
const GAP: f64 = 0.05;
/// How long the microphone gives nothing before that is said.
const SILENT_FOR: Duration = Duration::from_secs(2);
/// How far behind now the last sound may be when the test ends.
const LAST: f64 = 0.5;
/// How much of the test the microphone must give real sound for.
const ENOUGH: f64 = 0.98;

/// What was heard over some time.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub(crate) struct Heard {
    seconds: f64,
    /// Of it, how much was nothing at all: what a microphone gives when it is
    /// taken away.
    empty: f64,
    speech: f64,
    stretches: usize,
    squares: f64,
    samples: usize,
    /// The longest any of it waited to be listened to.
    late: f64,
    resampling: Duration,
    finding: Duration,
}

impl Heard {
    fn take(&mut self, piece: &Piece) {
        self.seconds += piece.seconds();
        self.samples += piece.samples.len();
        self.squares += squares(&piece.samples);
        if piece.is_empty() {
            self.empty += piece.seconds();
        }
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
            decibels(self.squares, self.samples),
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

/// What the microphone and the phone's sound came to.
#[derive(Debug, Default)]
pub(crate) struct Tally {
    pub since_round: Heard,
    seconds: f64,
    empty: f64,
    gaps: Vec<f64>,
    /// When the last sound ended, in seconds since the Unix epoch.
    ends: f64,
    interrupted: usize,
    started: usize,
    failed: usize,
    routes: usize,
    pub hottest: Heat,
    /// The voice detector broke, and what came after wasn't looked at.
    pub deaf: bool,
}

impl Tally {
    /// Counts from `now` on.
    pub fn begin(&mut self, now: f64) {
        *self = Self {
            ends: now,
            hottest: self.hottest,
            deaf: self.deaf,
            ..Self::default()
        };
    }

    /// Counts what is missing up to `now`, where the test ends.
    pub fn finish(&mut self, now: f64) {
        let missing = now - self.ends;
        if missing > LAST {
            self.gaps.push(missing);
        }
    }

    fn take(&mut self, piece: &Piece, missing: Option<f64>) {
        self.gaps.extend(missing);
        self.seconds += piece.seconds();
        self.ends = piece.at + piece.seconds();
        if piece.is_empty() {
            self.empty += piece.seconds();
        }
        self.since_round.take(piece);
    }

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

    pub fn warm(&mut self, heat: Heat) {
        self.hottest = self.hottest.max(heat);
    }

    /// Why the microphone isn't known to work, if it isn't yet. A simulator's
    /// need only give sound, though none of it be real: `real` is false.
    pub fn wanting(&self, real: bool) -> Option<&'static str> {
        if self.started == 0 {
            Some("the sound didn't start")
        } else if self.seconds == 0.0 {
            Some("the microphone gave nothing")
        } else if real && self.seconds <= self.empty {
            Some("the microphone gave only silence")
        } else {
            None
        }
    }

    /// Whether the microphone gave real sound for as `long` as the test lasts.
    pub fn verdict(&self, long: Duration) -> String {
        let long = long.as_secs_f64();
        let real = self.seconds - self.empty;
        let of = format!(
            "the microphone gave sound for {} of {}",
            minutes(real.min(long)),
            minutes(long)
        );
        if real >= long * ENOUGH {
            format!("PASSED: {of}")
        } else {
            format!(
                "FAILED: {of}; nothing for {:.0} s, and only silence for {:.0} s",
                (long - self.seconds).max(0.0),
                self.empty
            )
        }
    }
}

impl Display for Tally {
    fn fmt(&self, f: &mut Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "{:.1} s heard, {:.1} s of it empty; {} gaps, {:.1} s in all, the longest {:.1} s; \
             interrupted {}; sound restarted {}; failures {}; route changes {}; hottest {}",
            self.seconds,
            self.empty,
            self.gaps.len(),
            self.gaps.iter().fold(0.0, |all, gap| all + gap),
            self.gaps.iter().copied().fold(0.0, f64::max),
            self.interrupted,
            self.started,
            self.failed,
            self.routes,
            self.hottest
        )
    }
}

pub(crate) fn locked<T: ?Sized>(shared: &Mutex<T>) -> MutexGuard<'_, T> {
    shared.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What finds speech: the voice detector, or in a test something simpler.
pub(crate) trait Finds: Send {
    /// How many seconds each stretch of speech lasted that ended in `sound`.
    fn feed(&mut self, sound: &[f32]) -> Vec<f64>;
    fn speaking(&self) -> bool;
}

impl Finds for SpeechFinder {
    fn feed(&mut self, sound: &[f32]) -> Vec<f64> {
        SpeechFinder::feed(self, sound)
            .iter()
            .map(|s| s.len() as f64 / f64::from(SPEECH_RATE))
            .collect()
    }

    fn speaking(&self) -> bool {
        SpeechFinder::speaking(self)
    }
}

pub(crate) enum Said {
    Piece(Piece),
    Event(Event),
    /// Has what is heard gone through as a conversation's would, from now on.
    Talk(Box<Talk>),
}

/// All that listens to the microphone.
pub(crate) struct Ears {
    /// None once it broke.
    finder: Option<Box<dyn Finds>>,
    talk: Option<Box<Talk>>,
    resampler: Resampler,
    stream: Stream,
    /// How long a piece lasts, in milliseconds, and its rate.
    shape: Option<(u64, u32)>,
    quiet_since: Instant,
    quiet_said: bool,
    tally: Arc<Mutex<Tally>>,
    bench: Bench,
}

impl Ears {
    pub fn new(finder: Box<dyn Finds>, tally: Arc<Mutex<Tally>>, bench: Bench) -> Self {
        Self {
            finder: Some(finder),
            talk: None,
            resampler: Resampler::new(SPEECH_RATE, SPEECH_RATE),
            stream: Stream::default(),
            shape: None,
            quiet_since: Instant::now(),
            quiet_said: false,
            tally,
            bench,
        }
    }

    /// Listens until `over`. What had come by then is still counted.
    pub fn run(mut self, says: &Receiver<Said>, over: &AtomicBool) {
        while !over.load(Ordering::Relaxed) {
            match says.recv_timeout(LOOK) {
                Ok(Said::Piece(piece)) => self.hear(&piece),
                Ok(Said::Event(event)) => {
                    locked(&self.tally).note(&event);
                    self.bench.note(event);
                }
                Ok(Said::Talk(talk)) => self.talk = Some(talk),
                Err(RecvTimeoutError::Timeout) => self.wait(),
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
        for said in says.try_iter() {
            if let Said::Piece(piece) = said {
                self.count(&piece);
            }
        }
    }

    fn wait(&mut self) {
        if !self.quiet_said && self.quiet_since.elapsed() > SILENT_FOR {
            self.quiet_said = true;
            self.bench.note("the microphone has gone quiet");
        }
    }

    fn count(&mut self, piece: &Piece) -> Option<f64> {
        let missing = self.stream.follow(piece);
        locked(&self.tally).take(piece, missing);
        missing
    }

    fn hear(&mut self, piece: &Piece) {
        self.quiet_since = Instant::now();
        let again = std::mem::take(&mut self.quiet_said);
        if let Some(seconds) = self.count(piece) {
            self.bench
                .note(format!("GAP: {seconds:.2} s of sound missing"));
        } else if again {
            self.bench.note("the microphone is heard again");
        }
        self.shaped(piece);
        let started = Instant::now();
        let sound = self.resampler.process(&piece.samples);
        let resampled = Instant::now();
        let (stretches, speaking) = self.find(&sound);
        let found = resampled.elapsed();
        if let Some(talk) = &mut self.talk {
            let at = self.bench.began().then(|| self.bench.elapsed());
            talk.hear(&sound, speaking, at);
        }

        let mut tally = locked(&self.tally);
        let heard = &mut tally.since_round;
        heard.stretches += stretches.len();
        heard.speech += stretches.iter().sum::<f64>();
        heard.resampling += resampled - started;
        heard.finding += found;
        heard.late = heard.late.max(now() - piece.at - piece.seconds());
    }

    /// The stretches of speech that ended in `sound`, and whether there is
    /// speech where it ends. A detector that breaks is said, and the sound is
    /// still counted without it.
    fn find(&mut self, sound: &[f32]) -> (Vec<f64>, bool) {
        let Some(finder) = &mut self.finder else {
            return (Vec::new(), false);
        };
        catch_unwind(AssertUnwindSafe(|| (finder.feed(sound), finder.speaking()))).unwrap_or_else(
            |_| {
                self.finder = None;
                locked(&self.tally).deaf = true;
                self.bench
                    .note("FAILED: the voice detector broke, and the test goes on without it");
                (Vec::new(), false)
            },
        )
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
        self.bench.note(format!(
            "the microphone gives {} ms at a time, at {} Hz",
            shape.0, shape.1
        ));
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc::channel;

    use super::*;
    use crate::bench::tests::bench;

    fn piece(at: f64, seconds: f64, value: f32) -> Piece {
        Piece {
            at,
            rate: 1_000,
            samples: vec![value; (seconds * 1_000.0) as usize],
        }
    }

    fn started() -> Event {
        Event::Started {
            why: "at first".into(),
            route: String::new(),
            cancels_echo: false,
        }
    }

    const LONG: Duration = Duration::from_secs(100);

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
        assert!(
            heard
                .to_string()
                .starts_with("heard 2.0 s at -23 dB, 1.0 s of it empty")
        );
        assert!(
            Heard::default()
                .to_string()
                .starts_with("heard 0.0 s at -120 dB")
        );
    }

    #[test]
    fn a_microphone_that_gave_sound_throughout_passes() {
        let mut tally = Tally::default();
        tally.begin(1_000.0);
        tally.take(&piece(1_000.0, 99.0, 0.1), None);
        tally.finish(1_099.2);
        assert_eq!(
            tally.verdict(LONG),
            "PASSED: the microphone gave sound for 1:39 of 1:40"
        );
        assert!(tally.to_string().contains("0 gaps"));
    }

    #[test]
    fn a_microphone_that_died_fails_and_its_silence_counts_up_to_the_end() {
        let mut tally = Tally::default();
        tally.begin(1_000.0);
        tally.take(&piece(1_000.0, 40.0, 0.1), None);
        tally.finish(1_100.0);
        assert_eq!(
            tally.verdict(LONG),
            "FAILED: the microphone gave sound for 0:40 of 1:40; nothing for 60 s, \
             and only silence for 0 s"
        );
        assert!(
            tally
                .to_string()
                .contains("1 gaps, 60.0 s in all, the longest 60.0 s")
        );
    }

    #[test]
    fn a_microphone_that_gave_only_zeros_fails() {
        let mut tally = Tally::default();
        tally.begin(1_000.0);
        tally.take(&piece(1_000.0, 100.0, 0.0), None);
        tally.finish(1_100.0);
        assert!(tally.verdict(LONG).starts_with("FAILED"));
        assert!(
            tally
                .to_string()
                .starts_with("100.0 s heard, 100.0 s of it empty; 0 gaps")
        );
    }

    #[test]
    fn the_microphone_works_once_the_sound_started_and_some_of_it_is_real() {
        let mut tally = Tally::default();
        assert!(tally.wanting(true).is_some());
        tally.take(&piece(1.0, 1.0, 0.1), None);
        assert_eq!(tally.wanting(true), Some("the sound didn't start"));
        let mut tally = Tally::default();
        tally.note(&started());
        assert_eq!(tally.wanting(false), Some("the microphone gave nothing"));
        tally.take(&piece(1.0, 1.0, 0.0), None);
        assert_eq!(
            tally.wanting(true),
            Some("the microphone gave only silence")
        );
        assert_eq!(tally.wanting(false), None);
        tally.take(&piece(2.0, 1.0, 0.1), None);
        assert_eq!(tally.wanting(true), None);
    }

    #[test]
    fn what_happened_is_counted_from_where_the_test_begins() {
        let mut tally = Tally::default();
        tally.note(&started());
        tally.take(&piece(1.0, 5.0, 0.0), None);
        tally.begin(10.0);
        for event in [
            Event::Interrupted,
            started(),
            Event::Heat { now: Heat::Serious },
            Event::Heat { now: Heat::Fair },
        ] {
            tally.note(&event);
        }
        assert_eq!(
            tally.to_string(),
            "0.0 s heard, 0.0 s of it empty; 0 gaps, 0.0 s in all, the longest 0.0 s; \
             interrupted 1; sound restarted 1; failures 0; route changes 0; hottest serious"
        );
    }

    struct Breaks(usize);

    impl Finds for Breaks {
        fn feed(&mut self, _: &[f32]) -> Vec<f64> {
            assert!(self.0 > 0, "on purpose");
            self.0 -= 1;
            vec![0.5]
        }

        fn speaking(&self) -> bool {
            true
        }
    }

    #[test]
    fn a_voice_detector_that_breaks_is_said_and_the_sound_is_still_counted() {
        let (bench, said) = bench();
        let tally = Arc::<Mutex<Tally>>::default();
        let mut ears = Ears::new(Box::new(Breaks(1)), Arc::clone(&tally), bench);
        for n in 0..3 {
            ears.hear(&piece(f64::from(n), 1.0, 0.1));
        }
        assert!(ears.finder.is_none() && locked(&tally).deaf);
        assert_eq!(said.lines("the voice detector broke"), 1);
        assert_eq!(locked(&tally).seconds, 3.0);
        assert_eq!(locked(&tally).since_round.stretches, 1);
    }

    #[test]
    fn what_had_come_when_it_ended_is_still_counted() {
        let (bench, _) = bench();
        let tally = Arc::<Mutex<Tally>>::default();
        let ears = Ears::new(Box::new(Breaks(0)), Arc::clone(&tally), bench);
        let (tx, rx) = channel();
        for n in 0..5 {
            tx.send(Said::Piece(piece(f64::from(n), 1.0, 0.1))).unwrap();
        }
        ears.run(&rx, &AtomicBool::new(true));
        assert_eq!(locked(&tally).seconds, 5.0);
    }
}
