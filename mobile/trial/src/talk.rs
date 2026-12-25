use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use desk_voice::extract::{Denoiser, Extractor};
use desk_voice::personal::{Judge, Judged, Personal, Thresholds};
use desk_voice::resample::SPEECH_RATE;
use desk_voice::voiceprint::{Cohort, Embedding, Speakers};
use eyre::{Result, eyre};

use crate::ears::locked;
use crate::times::ms;

/// The longest stretch judged as one, as Desk's own listening has it.
const LONGEST: u64 = SPEECH_RATE as u64 * 20;

/// What the models did over some time.
#[derive(Debug, Default)]
struct Work {
    /// How much sound was separated, in samples, and how long that took.
    separated: usize,
    separating: Duration,
    judged: u32,
    judging: Duration,
    stretches: usize,
    /// How often separating fell too far behind.
    behind: usize,
    theirs: usize,
}

/// The model that keeps one voice, loaded once and timed at its work.
#[derive(Clone)]
struct Separating {
    model: Arc<Mutex<Box<dyn Denoiser>>>,
    work: Arc<Mutex<Work>>,
}

impl Denoiser for Separating {
    fn run(&mut self, samples: &[f32]) -> Vec<f32> {
        let started = Instant::now();
        let made = locked(&self.model).run(samples);
        let mut work = locked(&self.work);
        work.separating += started.elapsed();
        work.separated += samples.len();
        made
    }

    fn reset(&mut self) {
        locked(&self.model).reset();
    }
}

/// The model that tells voices apart, timed at its work.
#[derive(Clone)]
struct Judging {
    speakers: Arc<dyn Speakers>,
    work: Arc<Mutex<Work>>,
}

impl Speakers for Judging {
    fn model(&self) -> &str {
        self.speakers.model()
    }

    fn embed(&self, samples: &[f32]) -> Option<Embedding> {
        let started = Instant::now();
        let made = self.speakers.embed(samples);
        let mut work = locked(&self.work);
        work.judging += started.elapsed();
        work.judged += 1;
        made
    }
}

/// The microphone's sound put through what a conversation with Only my voice
/// puts it through, as Desk does it: whose voice, on 1.5 s every half second,
/// and that voice kept from the rest, both only around speech. In a quiet room
/// that would be never, so a third of each round counts as speech whatever is
/// heard.
pub(crate) struct Talk {
    separating: Separating,
    judging: Judging,
    voice: Embedding,
    cohort: Vec<Embedding>,
    judge: Personal,
    /// How much the judge has heard, and where the stretch going on began in
    /// it, in samples.
    at: u64,
    since: Option<u64>,
    every: Duration,
}

/// What [`Talk`] did, for the notes: the rest of it is with what listens.
#[derive(Clone)]
pub(crate) struct Worked(Arc<Mutex<Work>>);

impl Talk {
    /// One that knows the person by `voice`, with a round `every` so often.
    pub fn new(
        denoiser: Box<dyn Denoiser>,
        speakers: Arc<dyn Speakers>,
        voice: &[f32],
        every: Duration,
    ) -> Result<(Self, Worked)> {
        let work = Arc::<Mutex<Work>>::default();
        let voice = speakers
            .embed(voice)
            .ok_or_else(|| eyre!("the voice model made nothing of the speech"))?;
        let separating = Separating {
            model: Arc::new(Mutex::new(denoiser)),
            work: Arc::clone(&work),
        };
        let judging = Judging {
            speakers,
            work: Arc::clone(&work),
        };
        let cohort = Cohort::pinned().norm;
        let talk = Self {
            judge: judge(&separating, &judging, &voice, &cohort),
            separating,
            judging,
            voice,
            cohort,
            at: 0,
            since: None,
            every,
        };
        Ok((talk, Worked(work)))
    }

    /// Hears `sound`, which ends with speech or not, `elapsed` into the test
    /// if it has begun.
    pub fn hear(&mut self, sound: &[f32], speaking: bool, elapsed: Option<Duration>) {
        self.judge.hear(sound);
        self.at += sound.len() as u64;
        self.keep_up();
        let on = elapsed.is_some_and(|at| speaking || spoken_to(at, self.every));
        match self.since {
            None if on => {
                self.judge.speaking(true);
                self.since = Some(self.at);
            }
            Some(since) if !on || self.at - since >= LONGEST => self.end(since, on),
            _ => {}
        }
    }

    /// Judges the stretch that began at `since`; another begins at once if the
    /// speech goes `on`.
    fn end(&mut self, since: u64, on: bool) {
        if !on {
            self.judge.speaking(false);
        }
        self.since = on.then_some(self.at);
        let theirs = matches!(
            self.judge.verify(since, self.at, None, true),
            Judged::You { .. }
        );
        let mut work = locked(&self.separating.work);
        work.stretches += 1;
        work.theirs += usize::from(theirs);
    }

    /// Desk stops separating for good once it is behind. Here it starts again
    /// at once, or the phone would be spared the work from then on.
    fn keep_up(&mut self) {
        if self.judge.notice().is_none() {
            return;
        }
        locked(&self.separating.work).behind += 1;
        self.judge = judge(&self.separating, &self.judging, &self.voice, &self.cohort);
        self.at = 0;
        if self.since.is_some() {
            self.judge.speaking(true);
            self.since = Some(0);
        }
    }
}

fn judge(
    separating: &Separating,
    judging: &Judging,
    voice: &Embedding,
    cohort: &[Embedding],
) -> Personal {
    Personal::new(
        Box::new(judging.clone()),
        voice.clone(),
        cohort.to_vec(),
        Thresholds::MEASURED,
    )
    .with_extractor(Extractor::start(Box::new(separating.clone())))
}

/// Whether the person is taken to be talking `at` into the test: in the middle
/// third of each round, once its words and its sentence are done.
fn spoken_to(at: Duration, every: Duration) -> bool {
    let into = at.as_secs_f64() / every.as_secs_f64().max(1e-9);
    (1.0 / 3.0..2.0 / 3.0).contains(&into.fract())
}

impl Worked {
    /// What was done since this was last asked.
    pub fn take(&self) -> String {
        let work = std::mem::take(&mut *locked(&self.0));
        let sound = work.separated as f64 / f64::from(SPEECH_RATE);
        let busy = 100.0 * work.separating.as_secs_f64() / sound.max(1e-9);
        let each = work.judging / work.judged.max(1);
        format!(
            "as in a conversation: VoxLock on {sound:.1} s of it, busy {busy:.0}%, and too far \
             behind {} times in {} stretches; whose voice {} times, {} each, the test voice's {} times",
            work.behind,
            work.stretches,
            work.judged,
            ms(each),
            work.theirs
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Passes(Duration);

    impl Denoiser for Passes {
        fn run(&mut self, samples: &[f32]) -> Vec<f32> {
            std::thread::sleep(self.0);
            samples.to_vec()
        }

        fn reset(&mut self) {}
    }

    /// Everybody sounds the same to it.
    struct Same(Embedding);

    impl Speakers for Same {
        fn model(&self) -> &str {
            "same"
        }

        fn embed(&self, samples: &[f32]) -> Option<Embedding> {
            (!samples.is_empty()).then(|| self.0.clone())
        }
    }

    const EVERY: Duration = Duration::from_secs(60);
    const TENTH: usize = SPEECH_RATE as usize / 10;

    fn talk(slow: Duration) -> (Talk, Worked) {
        let same = Same(Cohort::pinned().norm[0].clone());
        Talk::new(Box::new(Passes(slow)), Arc::new(same), &[0.1; 100], EVERY).unwrap()
    }

    /// Hears `seconds` from `from`, speech in it or not, ten times as fast as
    /// they'd be spoken.
    fn hear(talk: &mut Talk, from: u64, seconds: u64, speaking: bool) {
        for tenth in from * 10..(from + seconds) * 10 {
            let at = Duration::from_millis(tenth * 100);
            talk.hear(&[0.1; TENTH], speaking, Some(at));
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn a_third_of_each_round_is_spoken_to() {
        let spoken = (0..600)
            .filter(|t| spoken_to(Duration::from_millis(t * 100), EVERY))
            .count();
        assert_eq!(spoken, 200);
        assert!(!spoken_to(Duration::ZERO, EVERY));
        assert!(spoken_to(Duration::from_secs(90), EVERY));
    }

    #[test]
    fn in_a_quiet_room_the_models_still_work_at_a_conversations_rate() {
        let (mut talk, worked) = talk(Duration::ZERO);
        hear(&mut talk, 0, 60, false);
        drop(talk);
        let work = locked(&worked.0);
        let separated = work.separated / SPEECH_RATE as usize;
        assert!((20..=23).contains(&separated), "{separated} s");
        assert!((38..=48).contains(&work.judged), "{} times", work.judged);
        assert_eq!((work.stretches, work.behind), (1, 0));
    }

    #[test]
    fn nothing_is_done_before_the_test_begins() {
        let (mut talk, worked) = talk(Duration::ZERO);
        for _ in 0..50 {
            talk.hear(&[0.1; TENTH], true, None);
        }
        drop(talk);
        assert_eq!(locked(&worked.0).separated, 0);
    }

    #[test]
    fn speech_is_judged_wherever_it_is_and_a_long_stretch_in_parts() {
        let (mut talk, worked) = talk(Duration::ZERO);
        hear(&mut talk, 0, 19, true);
        hear(&mut talk, 45, 2, false);
        assert_eq!(locked(&worked.0).stretches, 1);
        hear(&mut talk, 45, 41, true);
        assert_eq!(locked(&worked.0).stretches, 3);
    }

    #[test]
    fn falling_behind_is_counted_and_the_work_goes_on() {
        let (mut talk, worked) = talk(Duration::from_millis(30));
        hear(&mut talk, 0, 60, false);
        drop(talk);
        let work = locked(&worked.0);
        assert!(work.behind > 1, "{} times", work.behind);
        let separated = work.separated / SPEECH_RATE as usize;
        assert!(separated >= 4, "{separated} s");
    }
}
