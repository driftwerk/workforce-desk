use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use desk_voice::extract::Voxlock;
use desk_voice::speech::{Speaker, SpeechFinder, Transcriber};
use desk_voice::voiceprint::Embedder;
use desk_voice::voiceprint::sample::SAMPLE;
use eyre::{Result, bail};

use crate::bench::{
    Bench, LOOK, OPENINGS, SENTENCE_LIMIT, WORDS_LIMIT, clock, first, now, passage, spoken,
    with_sample,
};
use crate::ears::{Ears, Said, Tally, locked};
use crate::pause::Ticks;
use crate::phone::{Condition, megabytes};
use crate::step::Steps;
use crate::talk::{Talk, Work, Worked};
use crate::times::{Times, ms};

/// The speech each round takes words from.
const HEARD: Duration = Duration::from_secs(5);
/// How much longer than its sound a sentence may take to play.
const GRACE: Duration = Duration::from_secs(5);
/// How often the phone's load is noted, so that what iOS ended the app over can
/// be seen in what is left.
const LOAD: Duration = Duration::from_secs(10);
/// How long the microphone has to be heard from, before the test begins.
const HEARD_WITHIN: Duration = Duration::from_secs(30);

/// How long the sound is kept going, and how often words are taken and a
/// sentence spoken.
#[derive(Debug, Clone, Copy)]
pub struct Plan {
    pub length: Duration,
    pub every: Duration,
    /// Whether there is a real microphone to test. A simulator's gives only
    /// silence.
    pub microphone: bool,
}

impl Plan {
    /// One at the start, and one each time it is due, the end included.
    fn rounds(&self) -> u32 {
        (self.length.as_secs_f64() / self.every.as_secs_f64().max(1e-9)) as u32 + 1
    }
}

impl Default for Plan {
    fn default() -> Self {
        Self {
            length: Duration::from_secs(15 * 60),
            every: Duration::from_secs(60),
            microphone: true,
        }
    }
}

/// What listens to the microphone, on a thread of its own until dropped.
struct Listening {
    says: Sender<Said>,
    over: Arc<AtomicBool>,
    ears: Option<JoinHandle<()>>,
}

impl Listening {
    /// Opens the phone's sound, which first asks the person for the microphone
    /// if they haven't said yet. Whoever started the test closes it.
    fn new(bench: &Bench, ears: Ears) -> Result<Self> {
        let (says, rx) = channel();
        let (pieces, events) = (says.clone(), says.clone());
        bench.phone.open(
            Box::new(move |piece| {
                let _ = pieces.send(Said::Piece(piece));
            }),
            Box::new(move |event| {
                let _ = events.send(Said::Event(event));
            }),
        )?;
        let over = Arc::<AtomicBool>::default();
        let ended = Arc::clone(&over);
        let ears = std::thread::Builder::new()
            .name("voice-trial-ears".into())
            .spawn(move || ears.run(&rx, &ended))?;
        Ok(Self {
            says,
            over,
            ears: Some(ears),
        })
    }
}

impl Listening {
    /// Ends it, and gives when: what listens may take a moment more to stop.
    fn end(self) -> f64 {
        now()
    }
}

impl Drop for Listening {
    fn drop(&mut self) {
        self.over.store(true, Ordering::Relaxed);
        if self.ears.take().is_some_and(|ears| ears.join().is_err()) {
            tracing::error!("what listens in the trial broke");
        }
    }
}

/// Waits for the microphone to give sound, which without a real one may all be
/// silence.
fn heard(bench: &Bench, tally: &Mutex<Tally>, real: bool, within: Duration) -> Result<()> {
    let since = Instant::now();
    loop {
        let wanting = locked(tally).wanting(real);
        let Some(wanting) = wanting else {
            return Ok(());
        };
        if bench.stopped() {
            bail!("stopped");
        }
        if since.elapsed() > within {
            bail!("{wanting}, so there is nothing to test. Start it again and say something");
        }
        std::thread::sleep(LOOK);
    }
}

/// How a sentence was played.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Played {
    Ended(Duration),
    /// The phone's sound wasn't going, so it was never begun.
    Never,
    NoEnd,
}

/// What a round took: its words, if any were found, and its sentence.
struct Took {
    words: Option<Duration>,
    opening: usize,
    sentence: Duration,
    /// Whether the sentence was played to its end.
    whole: bool,
}

/// What came of each round there was to be.
#[derive(Default)]
struct Rounds {
    took: Vec<Took>,
    failed: usize,
    left_out: u32,
}

impl Rounds {
    /// How many of those `plan` has went as they should, and what became of
    /// the rest.
    fn verdict(&self, plan: &Plan) -> String {
        let planned = plan.rounds() as usize;
        let wordless = self.took.iter().filter(|t| t.words.is_none()).count();
        let cut = self.took.iter().filter(|t| !t.whole).count();
        let well = self.took.iter().filter(|t| t.words.is_some() && t.whole);
        let well = well.count();
        let word = if well == planned { "PASSED" } else { "FAILED" };
        let never = planned.saturating_sub(self.took.len() + self.failed + self.left_out as usize);
        format!(
            "{word}: {well} of {planned} went well; {} left out, {} failed, {never} never came, \
             no words in {wordless}, {cut} not played to the end",
            self.left_out, self.failed
        )
    }
}

struct Round<'a> {
    transcriber: &'a Transcriber,
    speaker: &'a Speaker,
    speech: &'a [f32],
}

impl Round<'_> {
    /// Takes words from the same speech each time, then makes a sentence and
    /// plays it to its end. Gives what that took, and a line that says so.
    fn go(&self, bench: &Bench, opening: usize) -> Result<(Took, String)> {
        let started = Instant::now();
        let found = !self.transcriber.transcribe(self.speech).is_empty();
        let words = found.then_some(started.elapsed());
        let started = Instant::now();
        let audio = spoken(self.speaker, OPENINGS[opening])?;
        let sentence = started.elapsed();

        let length = Duration::from_secs_f64(audio.samples.len() as f64 / f64::from(audio.rate));
        let (tx, rx) = channel();
        let started = Instant::now();
        bench.phone.play(
            &audio.samples,
            audio.rate,
            Box::new(move |begun| {
                let _ = tx.send(begun);
            }),
        );
        let playing = match rx.recv_timeout(length + GRACE) {
            Ok(true) => Played::Ended(started.elapsed()),
            Ok(false) => Played::Never,
            Err(_) => Played::NoEnd,
        };
        let line = format!(
            "{}, sentence {}, {}",
            words.map_or("NO WORDS were found".into(), |t| format!("words {}", ms(t))),
            ms(sentence),
            played(length, playing)
        );
        let took = Took {
            words,
            opening,
            sentence,
            whole: playing.whole(length),
        };
        Ok((took, line))
    }
}

impl Played {
    /// Whether all `length` of it was played.
    fn whole(self, length: Duration) -> bool {
        matches!(self, Self::Ended(took) if took >= length.mul_f64(0.9))
    }
}

fn played(length: Duration, how: Played) -> String {
    let whole = how.whole(length);
    let length = length.as_secs_f64();
    match how {
        Played::Never => "NOT PLAYED: the phone's sound wasn't going".into(),
        Played::NoEnd => format!("PLAYING NEVER ENDED ({length:.1} s of sound)"),
        Played::Ended(took) => {
            let took = took.as_secs_f64();
            if whole {
                format!("played {length:.1} s in {took:.1} s")
            } else {
                format!("PLAYING WAS CUT SHORT after {took:.1} of {length:.1} s")
            }
        }
    }
}

/// The sound is opened, and heard to work, before anything else is done: the
/// person can then be told to lock the phone, and the sound keeps the app
/// going. It is left open, for iOS may pause the app the moment it closes.
pub(crate) fn run(bench: &Bench, plan: &Plan) -> Result<()> {
    let mut worked = Worked::default();
    let loads = loads(bench, worked.clone())?;
    let finder = SpeechFinder::new(&bench.models)?;
    let tally = Arc::new(Mutex::new(Tally::default()));
    let steps = Steps {
        tally: Arc::clone(&tally),
        bench: bench.clone(),
    };
    let ears = Ears::new(Box::new(finder), steps.clone());
    let listening = Listening::new(bench, ears)?;
    heard(bench, &tally, plan.microphone, HEARD_WITHIN)?;

    bench.say("The models are being loaded");
    let transcriber = Transcriber::new(&bench.models)?;
    let speaker = Speaker::new(&bench.models)?;
    let speech = passage(&speaker, HEARD)?;
    let talk = talk(&steps, &speech[..SAMPLE], plan.every, &worked)?;
    let _ = listening.says.send(Said::Talk(Box::new(talk)));
    let speech = first(&speech, HEARD);
    if bench.stopped() {
        return Ok(());
    }

    let at_first = bench.phone.condition()?;
    bench.say(format!("All but the larger words model loaded: {at_first}"));
    bench.say(at_first.battery());
    bench.say(format!(
        "VoxLock and whose voice work around speech, and through a third of each {} s \
         whatever is heard",
        plan.every.as_secs()
    ));
    let round = Round {
        transcriber: &transcriber,
        speaker: &speaker,
        speech,
    };
    {
        let mut tally = locked(&tally);
        tally.begin(now());
        tally.warm(at_first.heat);
    }
    bench.begin(plan.length);
    let rounds = rounds(bench, plan, &tally, &mut worked, &round)?;
    drop(loads);
    let over = listening.end();
    locked(&tally).finish(over);
    summed_up(bench, plan, &locked(&tally), &rounds, worked.all())
}

/// Notes the phone's load every [`LOAD`], until dropped.
fn loads(bench: &Bench, mut worked: Worked) -> std::io::Result<Ticks> {
    let bench = bench.clone();
    let mut last = bench.phone.condition().ok().map(|c| (Instant::now(), c));
    Ticks::every(LOAD, move || {
        let Ok(phone) = bench.phone.condition() else {
            return;
        };
        let at = Instant::now();
        let cpu = last
            .replace((at, phone))
            .map(|(before, was)| processor(at - before, was, phone));
        bench.note(load(&phone, cpu, worked.take()));
    })
}

/// How much of one core the app used between two looks `apart`, in percent.
fn processor(apart: Duration, was: Condition, is: Condition) -> f64 {
    let worked = is.cpu_millis.saturating_sub(was.cpu_millis) as f64 / 1_000.0;
    100.0 * worked / apart.as_secs_f64().max(1e-9)
}

fn load(phone: &Condition, cpu: Option<f64>, work: Work) -> String {
    let share = |share: Option<f64>| share.map_or("-".into(), |s| format!("{s:.0}%"));
    format!(
        "load: {} MB, heat {}, CPU {}, VoxLock busy {}",
        megabytes(phone.memory),
        phone.heat,
        share(cpu),
        share(work.busy())
    )
}

fn talk(steps: &Steps, voice: &[f32], every: Duration, worked: &Worked) -> Result<Talk> {
    let bench = &steps.bench;
    let speakers = Embedder::new(&bench.models)?;
    let voxlock = with_sample(&bench.folder, voice, |sample| {
        Voxlock::new(&bench.models, sample, 1)
    })?;
    let (voxlock, speakers) = (Box::new(voxlock), Arc::new(speakers));
    Talk::new(voxlock, speakers, voice, every, worked, steps)
}

fn summed_up(bench: &Bench, plan: &Plan, tally: &Tally, rounds: &Rounds, work: Work) -> Result<()> {
    let ran = bench.elapsed();
    let verdict = if !plan.microphone {
        "NOT TESTED: this was a simulator, whose microphone gives only silence".into()
    } else if bench.stopped() {
        "NOT FINISHED: it was stopped before its end".into()
    } else {
        tally.verdict(plan.length)
    };
    bench.say(format!("\nMicrophone: {verdict}"));
    bench.say(format!("In {}: {tally}", clock(ran)));
    for name in &tally.broke {
        bench.say(format!("FAILED: {name} broke on the way"));
    }
    bench.say(format!("Voice separation: {}", work.verdict()));
    if !bench.stopped() {
        bench.say(format!("Rounds: {}", rounds.verdict(plan)));
    }
    let took = &rounds.took;
    let words = Times(took.iter().filter_map(|t| t.words).collect());
    bench.say(format!(
        "Words for {} s of speech: {words}: {}",
        HEARD.as_secs(),
        words.against(WORDS_LIMIT)
    ));
    for (n, opening) in OPENINGS.iter().enumerate() {
        let sentences = Times(
            took.iter()
                .filter(|t| t.opening == n)
                .map(|t| t.sentence)
                .collect(),
        );
        bench.say(format!(
            "A first sentence of {} words: {sentences}: {}",
            opening.split_whitespace().count(),
            sentences.against(SENTENCE_LIMIT)
        ));
    }
    let end = bench.phone.condition()?;
    bench.say(format!(
        "At the end: {end}, most memory since Desk opened {} MB",
        megabytes(end.most_memory)
    ));
    bench.say(end.battery());
    Ok(())
}

/// Which round is next, when `n` would be: those long overdue, as after iOS
/// paused the app, are passed over, but none that was never to be.
fn next(n: u32, elapsed: Duration, plan: &Plan) -> u32 {
    let going = elapsed.as_secs_f64() / plan.every.as_secs_f64().max(1e-9);
    n.max((going as u32).min(plan.rounds()))
}

/// A round at the start and each time one is due, until the plan's end or
/// Stop: what each took.
fn rounds(
    bench: &Bench,
    plan: &Plan,
    tally: &Mutex<Tally>,
    worked: &mut Worked,
    round: &Round,
) -> Result<Rounds> {
    let mut all = Rounds::default();
    let mut n = 0;
    loop {
        let due = (plan.every * n).min(plan.length);
        while bench.elapsed() < due && !bench.stopped() {
            bench.left(plan.length.saturating_sub(bench.elapsed()));
            std::thread::sleep(LOOK);
        }
        if bench.stopped() || plan.every * n > plan.length {
            return Ok(all);
        }
        let going = next(n, bench.elapsed(), plan);
        if going > n {
            bench.note(format!("{} rounds were overdue, and left out", going - n));
            all.left_out += going - n;
            n = going;
            continue;
        }
        match round.go(bench, n as usize % OPENINGS.len()) {
            Ok((took, line)) => {
                all.took.push(took);
                bench.note(format!("round {}: {line}", n + 1));
            }
            Err(why) => {
                all.failed += 1;
                bench.note(format!("round {} FAILED: {why:#}", n + 1));
            }
        }
        let phone = bench.phone.condition()?;
        let heard = {
            let mut tally = locked(tally);
            tally.warm(phone.heat);
            std::mem::take(&mut tally.since_round)
        };
        bench.note(heard);
        bench.note(worked.take());
        bench.note(format!("{phone}; {}", phone.around()));
        n += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bench::tests::bench;

    #[test]
    fn a_sentence_that_did_not_play_to_its_end_stands_out() {
        let s = Duration::from_secs;
        assert_eq!(played(s(2), Played::Ended(s(2))), "played 2.0 s in 2.0 s");
        assert!(played(s(2), Played::Ended(s(1))).starts_with("PLAYING WAS CUT SHORT"));
        assert!(played(s(2), Played::NoEnd).starts_with("PLAYING NEVER ENDED"));
        assert!(played(s(2), Played::Never).starts_with("NOT PLAYED"));
    }

    #[test]
    fn a_line_of_load_has_what_ios_ends_an_app_over() {
        let was = Condition {
            cpu_millis: 1_000,
            ..Condition::default()
        };
        let is = Condition {
            memory: 612_000_000,
            cpu_millis: 15_300,
            ..Condition::default()
        };
        let cpu = processor(Duration::from_secs(10), was, is);
        assert_eq!(
            load(&is, Some(cpu), Work::default()),
            "load: 612 MB, heat nominal, CPU 143%, VoxLock busy -"
        );
    }

    #[test]
    fn it_ends_when_told_to_not_once_what_listens_has_stopped() {
        let slow = Duration::from_millis(700);
        let listening = Listening {
            says: channel().0,
            over: Arc::default(),
            ears: Some(std::thread::spawn(move || std::thread::sleep(slow))),
        };
        let told = now();
        let over = listening.end();
        assert!(over - told < 0.3, "{}", over - told);
        assert!(now() - told > 0.6, "it still waits for what listens");
    }

    #[test]
    fn rounds_long_overdue_are_passed_over() {
        let s = Duration::from_secs;
        let plan = Plan::default();
        assert_eq!(next(3, s(180), &plan), 3);
        assert_eq!(next(3, s(200), &plan), 3);
        assert_eq!(next(3, s(500), &plan), 8);
        assert_eq!(next(3, s(10), &plan), 3);
        assert_eq!(next(3, s(5_000), &plan), 16, "there are 16 in all");
    }

    #[test]
    fn a_microphone_never_heard_from_ends_the_test_with_why() {
        let (bench, _) = bench();
        let why = heard(&bench, &Mutex::default(), true, Duration::ZERO).unwrap_err();
        assert!(why.to_string().starts_with("the sound didn't start"));
    }

    #[test]
    fn each_length_of_sentence_is_judged_by_itself() {
        let (bench, said) = bench();
        let ms = Duration::from_millis;
        let took = |opening, sentence| Took {
            words: None,
            opening,
            sentence: ms(sentence),
            whole: true,
        };
        let rounds = Rounds {
            took: vec![took(0, 300), took(1, 450), took(2, 900)],
            ..Rounds::default()
        };
        summed_up(
            &bench,
            &Plan::default(),
            &Tally::default(),
            &rounds,
            Work::default(),
        )
        .unwrap();
        let text = said.text();
        assert!(text.contains("Microphone: FAILED"), "{text}");
        assert!(
            text.contains("Words for 5 s of speech: never: not measured"),
            "{text}"
        );
        assert_eq!(said.lines("sentence of 6 words"), 1);
        assert_eq!(said.lines("passes (limit 500 ms)"), 2);
        assert_eq!(said.lines("TOO SLOW (limit 500 ms)"), 1);
    }

    #[test]
    fn rounds_that_went_wrong_are_in_the_summary() {
        let plan = Plan::default();
        let took = |words, whole| Took {
            words,
            opening: 0,
            sentence: Duration::ZERO,
            whole,
        };
        let words = Some(Duration::ZERO);
        let all = Rounds {
            took: (0..16).map(|_| took(words, true)).collect(),
            ..Rounds::default()
        };
        assert!(all.verdict(&plan).starts_with("PASSED: 16 of 16 went well"));
        let some = Rounds {
            took: vec![took(words, true), took(None, true), took(words, false)],
            failed: 1,
            left_out: 5,
        };
        assert_eq!(
            some.verdict(&plan),
            "FAILED: 1 of 16 went well; 5 left out, 1 failed, 7 never came, no words in 1, \
             1 not played to the end"
        );
        let (bench, said) = bench();
        let mut tally = Tally::default();
        tally.broke.push("the voice detector");
        summed_up(&bench, &plan, &tally, &some, Work::default()).unwrap();
        assert_eq!(said.lines("Rounds: FAILED"), 1);
        assert_eq!(said.lines("FAILED: the voice detector broke"), 1);
        assert_eq!(said.lines("Voice separation: not measured"), 1);
    }

    #[test]
    fn a_simulators_microphone_is_never_said_to_work() {
        let (bench, said) = bench();
        let plan = Plan {
            microphone: false,
            ..Plan::default()
        };
        summed_up(
            &bench,
            &plan,
            &Tally::default(),
            &Rounds::default(),
            Work::default(),
        )
        .unwrap();
        assert_eq!(said.lines("Microphone: NOT TESTED"), 1);
        assert_eq!(said.lines("passes"), 0);
    }
}
