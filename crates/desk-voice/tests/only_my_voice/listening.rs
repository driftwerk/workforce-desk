//! The whole listener, as the phone runs it: turns that end at a pace, only
//! the person judged to have them, and nothing transcribed that wasn't
//! separated. What is measured is what it does over sound that doesn't stop.
//! The person says sentences with others, a song or a car going on all the
//! while; then Desk speaks over the same, first with nobody meaning to stop it,
//! then with the person cutting in.

use std::cell::Cell;
use std::fmt::Debug;
use std::ops::Range;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, Once};
use std::time::Instant;

use desk_voice::conversation::Timing;
use desk_voice::extract::{Extractor, Unhurried, Voxlock};
use desk_voice::mix::scaled_under;
use desk_voice::models::{ASR, VOXLOCK};
use desk_voice::personal::{Judge, Judged, Personal, Thresholds, Weighed};
use desk_voice::reading::{self, came_through, replayed};
use desk_voice::speech::{Heard, Listener, TOO_LATE, Transcriber, speech_spans};
use desk_voice::trials::{word_errors, words};
use desk_voice::voiceprint::sample::{clearest, wav};
use desk_voice::{ListenMode, Pace};
use rand::SeedableRng;
use rand::rngs::StdRng;
use tracing::field::{Field, Visit};
use tracing::{Event, Metadata, Subscriber, span};

use super::rooms::{sung, talker};
use super::sounds::car;
use super::*;

const SPEAKERS: usize = 10;
/// How many sentences each says, or short commands, and the pause after each.
const SAID: usize = 5;
const COMMANDS: usize = 10;
/// How long a short command is, in samples: that much of a sentence's beginning.
const COMMAND: usize = SPEECH_RATE as usize * 7 / 10;
const PAUSE: usize = SPEECH_RATE as usize * 4;
/// The longest sentence, in samples.
const LONGEST: usize = SPEECH_RATE as usize * 9;
/// How long the sound goes on alone, with nobody talking to Desk, in samples.
const ALONE: usize = SPEECH_RATE as usize * 60;
/// How long Desk speaks over the sound alone, in samples.
const SPOKEN_OVER: usize = SPEECH_RATE as usize * 40;
/// A turn that comes later than this after the person stopped isn't of what
/// they said.
const COMES_WITHIN: usize = SPEECH_RATE as usize * 4;
/// How many times each dictates, for at least how long without a pause a turn
/// ends at, in samples, and how long they draw breath between its sentences.
const DICTATIONS: usize = 2;
const DICTATED: usize = SPEECH_RATE as usize * 24;
const BREATH: usize = SPEECH_RATE as usize * 3 / 10;
/// Where one length of what was said ends and the next begins, in seconds.
const LENGTHS: [f32; 3] = [4.0, 9.0, 20.0];
const DESK_SAYS: &str = "The build is green, and two of the tickets are done.";

/// What goes on all the while.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Around {
    Quiet,
    /// The person is so far above it, in dB.
    Talker(f32),
    Song(f32),
    Car(f32),
    CarRadio(f32),
    CarTalker(f32),
}

impl Around {
    fn name(self) -> String {
        match self {
            Self::Quiet => "nothing".into(),
            Self::Talker(db) => format!("someone else talking, {db} dB under"),
            Self::Song(db) => format!("a song, {db} dB under"),
            Self::Car(db) => format!("a car, {db} dB under"),
            Self::CarRadio(db) => format!("a car and a song, {db} dB under each"),
            Self::CarTalker(db) => format!("a car and someone talking, {db} dB under each"),
        }
    }

    /// `quiet` with it going on, at its level under `speech`.
    fn over(self, speech: &[f32], quiet: &[f32], around: &Surroundings, seed: u64) -> Vec<f32> {
        let mut rng = StdRng::seed_from_u64(seed);
        let len = quiet.len();
        let talks = |rng: &mut StdRng| {
            let mut said = Vec::new();
            while said.len() < len {
                said.extend(talker(around, rng, SPEECH_RATE as usize * 6));
            }
            said
        };
        let (sounds, db) = match self {
            Self::Quiet => return quiet.to_vec(),
            Self::Talker(db) => (vec![talks(&mut rng)], db),
            Self::CarTalker(db) => (vec![car(len, seed), talks(&mut rng)], db),
            Self::Song(db) => (vec![sung(around, &mut rng, len, seed)], db),
            Self::Car(db) => (vec![car(len, seed)], db),
            Self::CarRadio(db) => (vec![car(len, seed), sung(around, &mut rng, len, seed)], db),
        };
        sounds.iter().fold(quiet.to_vec(), |heard, sound| {
            let under = scaled_under(speech, sound, db);
            heard.iter().zip(&under).map(|(a, b)| a + b).collect()
        })
    }
}

/// What the person says.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Says {
    Sentences,
    Commands,
    Dictation,
}

impl Says {
    fn count(self) -> usize {
        match self {
            Self::Sentences => SAID,
            Self::Commands => COMMANDS,
            Self::Dictation => DICTATIONS,
        }
    }

    /// What is said of what was `read`, with its words.
    fn of<'a>(
        self,
        corpus: &Corpus,
        read: impl Iterator<Item = (&'a [f32], &'a str)>,
    ) -> Vec<(Vec<f32>, String)> {
        let spoken = |audio: &'a [f32]| {
            let spans = speech_spans(&corpus.models, audio).unwrap();
            let from = spans.first().map_or(0, |span| span.start);
            let to = spans.last().map_or(audio.len(), |span| span.end);
            &audio[from..to]
        };
        match self {
            Self::Sentences => read
                .map(|(audio, text)| (audio.to_vec(), text.to_owned()))
                .take(self.count())
                .collect(),
            Self::Commands => read
                .map(|(audio, text)| {
                    let begun = spoken(audio).iter().copied().take(COMMAND);
                    (begun.collect(), text.to_owned())
                })
                .take(self.count())
                .collect(),
            Self::Dictation => {
                let mut left = read.map(|(audio, text)| (spoken(audio), text));
                let dictation = || {
                    let (audio, text) = left.next()?;
                    let (mut said, mut words) = (audio.to_vec(), text.to_owned());
                    while said.len() < DICTATED {
                        let (audio, text) = left.next()?;
                        said.extend(std::iter::repeat_n(0.0, BREATH));
                        said.extend_from_slice(audio);
                        words = format!("{words} {text}");
                    }
                    Some((said, words))
                };
                std::iter::from_fn(dictation).take(self.count()).collect()
            }
        }
    }
}

thread_local! {
    /// How often something wasn't acted on for coming too late, on this thread.
    static TOO_LATE_HERE: Cell<usize> = const { Cell::new(0) };
}

/// Counts what is logged as too late. What a listener answers then is what it
/// answers to much else.
struct Counts;

impl Counts {
    fn begin() {
        static BEGUN: Once = Once::new();
        BEGUN.call_once(|| tracing::subscriber::set_global_default(Self).unwrap());
    }

    /// How often that was since this was last asked.
    fn too_late() -> usize {
        TOO_LATE_HERE.take()
    }
}

impl Subscriber for Counts {
    fn enabled(&self, metadata: &Metadata<'_>) -> bool {
        metadata.is_event() && metadata.target().starts_with("desk_voice")
    }
    fn new_span(&self, _span: &span::Attributes<'_>) -> span::Id {
        span::Id::from_u64(1)
    }
    fn record(&self, _span: &span::Id, _values: &span::Record<'_>) {}
    fn record_follows_from(&self, _span: &span::Id, _follows: &span::Id) {}
    fn event(&self, event: &Event<'_>) {
        event.record(&mut Told);
    }
    fn enter(&self, _span: &span::Id) {}
    fn exit(&self, _span: &span::Id) {}
}

struct Told;

impl Visit for Told {
    fn record_debug(&mut self, field: &Field, value: &dyn Debug) {
        if field.name() == "message" && format!("{value:?}") == TOO_LATE {
            TOO_LATE_HERE.set(TOO_LATE_HERE.get() + 1);
        }
    }
}

#[test]
fn what_comes_too_late_is_counted() {
    Counts::begin();
    tracing::info!(target: "desk_voice::speech", "{TOO_LATE}");
    tracing::info!(target: "desk_voice::speech", "something else");
    assert_eq!((Counts::too_late(), Counts::too_late()), (1, 0));
}

/// Something the judge was told or asked, `at` how many samples in.
struct Asked {
    at: usize,
    what: What,
}

enum What {
    /// Speech was found, or is over.
    Speech(bool),
    /// Speech like the person's was found, that ended there.
    Like(usize),
    /// Whether a turn is theirs.
    Turn {
        span: Range<usize>,
        weighed: Option<Weighed>,
        judged: Judged,
        around: Vec<f32>,
    },
    /// What let someone stop Desk, or would have.
    Admitted {
        span: Range<usize>,
        weighed: Option<Weighed>,
    },
}

/// The judge, with all that it was asked written down.
struct Follows {
    judge: Personal,
    heard: usize,
    like: Mutex<Option<u64>>,
    asked: Arc<Mutex<Vec<Asked>>>,
}

impl Follows {
    fn notes(&self, what: What) {
        let at = self.heard;
        self.asked.lock().unwrap().push(Asked { at, what });
    }
}

impl Judge for Follows {
    fn hear(&mut self, samples: &[f32]) {
        self.heard += samples.len();
        self.judge.hear(samples);
    }
    fn speaking(&mut self, on: bool) {
        self.notes(What::Speech(on));
        self.judge.speaking(on);
    }
    fn verify(&mut self, from: u64, to: u64, lead: Option<u64>, commit: bool) -> Judged {
        let weighed = self
            .judge
            .weigh(from, to, lead, Thresholds::MEASURED.frame());
        let judged = self.judge.verify(from, to, lead, commit);
        if commit {
            let spans = weighed.as_ref().map_or(&[][..], |w| &w.spans);
            let around = self.judge.around(from, to, spans);
            self.notes(What::Turn {
                around,
                span: from as usize..to as usize,
                weighed,
                judged: judged.clone(),
            });
        } else if matches!(judged, Judged::You { .. }) {
            let span = from as usize..to as usize;
            self.notes(What::Admitted { span, weighed });
        }
        judged
    }
    fn admits(&mut self, from: u64, to: u64, lead: Option<u64>) -> bool {
        self.judge.admits(from, to, lead)
    }
    fn heard_you(&self, since: u64) -> Option<u64> {
        let like = self.judge.heard_you(since);
        if let Some(until) = like
            && self.like.lock().unwrap().replace(until) != like
        {
            self.notes(What::Like(until as usize));
        }
        like
    }
}

/// Where a sentence no turn came of was lost.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LostAt {
    /// No speech was found.
    Speech,
    /// None of it was like the person's.
    Like,
    /// It was, and nobody asked whose turn it is.
    Turn,
    /// It was taken for someone else's.
    Judge,
    Separating,
    /// It was theirs, with no words in it.
    Words,
}

impl LostAt {
    const ALL: [Self; 6] = [
        Self::Speech,
        Self::Like,
        Self::Turn,
        Self::Judge,
        Self::Separating,
        Self::Words,
    ];

    fn of(span: &Range<usize>, asked: &[Asked]) -> Self {
        let overlaps = |of: &Range<usize>| of.start < span.end && span.start < of.end;
        let judged = asked.iter().filter_map(|a| match &a.what {
            What::Turn { span, judged, .. } if overlaps(span) => Some(judged),
            _ => None,
        });
        let judged: Vec<&Judged> = judged.collect();
        if judged.iter().any(|j| matches!(j, Judged::You { .. })) {
            return Self::Words;
        }
        if judged.iter().any(|j| matches!(j, Judged::Mixed { .. })) {
            return Self::Separating;
        }
        if !judged.is_empty() {
            return Self::Judge;
        }
        let like = |a: &Asked| matches!(a.what, What::Like(until) if span.contains(&until));
        if asked.iter().any(like) {
            return Self::Turn;
        }
        let edges = asked.iter().filter_map(|a| match a.what {
            What::Speech(on) => Some((a.at, on)),
            _ => None,
        });
        let (before, within): (Vec<_>, Vec<_>) = edges
            .filter(|(at, _)| *at < span.end)
            .partition(|(at, _)| *at < span.start);
        let is_found = before.last().is_some_and(|(_, on)| *on) || within.iter().any(|(_, on)| *on);
        if is_found { Self::Like } else { Self::Speech }
    }
}

/// `weighed` in words, next to what it had to be.
fn scored(weighed: Option<&Weighed>) -> String {
    weighed.map_or("nothing like the person".into(), |w| {
        format!(
            "{:.2} of {:.2} needed for {:.1} s, {:.1} s kept",
            w.score,
            Thresholds::MEASURED.utterance_for(w.seconds),
            w.seconds,
            seconds(w.audio.len()),
        )
    })
}

fn seconds(at: usize) -> f32 {
    at as f32 / SPEECH_RATE as f32
}

/// What a turn is transcribed from: what the judge gives, and what was heard.
const WAYS: usize = 2;

/// How many of the words `heard` that weren't `read` are among those of
/// `others`.
fn of_others(read: &str, heard: &str, others: &str) -> usize {
    let takes = |from: &mut Vec<String>, word: &String| {
        let at = from.iter().position(|of| of == word);
        at.map(|at| from.swap_remove(at)).is_some()
    };
    let (mut read, mut others) = (words(read), words(others));
    let more = words(heard)
        .into_iter()
        .filter(|word| !takes(&mut read, word));
    let more: Vec<String> = more.collect();
    more.iter().filter(|word| takes(&mut others, word)).count()
}

/// What came of others alone.
#[derive(Default)]
struct Idly {
    asked_again: usize,
    too_late: usize,
    shown: usize,
    sent: usize,
    seconds: f32,
}

/// What came of what the person said as Desk spoke.
#[derive(Default)]
struct CutIn {
    tried: usize,
    stopped: usize,
    sent: usize,
    asked_again: usize,
    too_late: usize,
}

/// What became of one person's sentences, and of Desk's.
#[derive(Default)]
struct Came {
    said: usize,
    /// Sentences no turn came of.
    lost: usize,
    /// At which step each of them was, in the order of [`LostAt::ALL`].
    lost_at: [usize; LostAt::ALL.len()],
    /// Those of them that the judge takes for the person's once it is told
    /// where they begin and end.
    theirs_alone: usize,
    /// How often a sentence was asked to be said again, how often that was
    /// though it had been sent, and how often it was as it came too late.
    unclear: usize,
    needless: usize,
    too_late: usize,
    /// How long each was, in seconds, and whether it was lost.
    by_length: Vec<(f32, bool)>,
    cut_in: CutIn,
    /// What came of others where the person said nothing at all.
    idly: Idly,
    /// Those lost without that, and those of them that were shown at first.
    silent: usize,
    taken_back: usize,
    /// Turns of what the person didn't say.
    strangers: usize,
    /// What came through by the words of the turns alone, as in Test my room, of
    /// each person.
    came: Vec<reading::Came>,
    /// Wrong words of those that were read, in each of the [`WAYS`].
    errors: [(usize, usize); WAYS],
    /// Words of others in the person's turns, in each.
    of_others: [usize; WAYS],
    /// From the end of a sentence to its turn, in seconds.
    after: Vec<f32>,
    interruptions: usize,
    /// What others said as Desk spoke that was taken for the person's, too late.
    too_late_over: usize,
    spoken_over: f32,
}

impl Came {
    fn and(mut self, other: Self) -> Self {
        self.said += other.said;
        self.lost += other.lost;
        for (at, more) in self.lost_at.iter_mut().zip(other.lost_at) {
            *at += more;
        }
        self.theirs_alone += other.theirs_alone;
        self.unclear += other.unclear;
        self.needless += other.needless;
        self.too_late += other.too_late;
        self.too_late_over += other.too_late_over;
        self.by_length.extend(other.by_length);
        self.cut_in = CutIn {
            tried: self.cut_in.tried + other.cut_in.tried,
            stopped: self.cut_in.stopped + other.cut_in.stopped,
            sent: self.cut_in.sent + other.cut_in.sent,
            asked_again: self.cut_in.asked_again + other.cut_in.asked_again,
            too_late: self.cut_in.too_late + other.cut_in.too_late,
        };
        self.idly = Idly {
            too_late: self.idly.too_late + other.idly.too_late,
            asked_again: self.idly.asked_again + other.idly.asked_again,
            shown: self.idly.shown + other.idly.shown,
            sent: self.idly.sent + other.idly.sent,
            seconds: self.idly.seconds + other.idly.seconds,
        };
        self.silent += other.silent;
        self.taken_back += other.taken_back;
        self.strangers += other.strangers;
        self.came.extend(other.came);
        for (all, more) in self.errors.iter_mut().zip(other.errors) {
            *all = (all.0 + more.0, all.1 + more.1);
        }
        for (all, more) in self.of_others.iter_mut().zip(other.of_others) {
            *all += more;
        }
        self.after.extend(other.after);
        self.interruptions += other.interruptions;
        self.spoken_over += other.spoken_over;
        self
    }
}

impl Came {
    /// What the table has no room for.
    fn more(&self) -> String {
        let most = LENGTHS.iter().copied().chain([f32::INFINITY]);
        let least = [0.0].into_iter().chain(LENGTHS);
        let by_length = least.zip(most).map(|(least, most)| {
            let of_it = || {
                let all = self.by_length.iter();
                all.filter(move |(long, _)| (least..most).contains(long))
            };
            let lost = of_it().filter(|(_, is_lost)| *is_lost).count();
            format!("{least:.0} to {most:.0} s: {lost} of {}", of_it().count())
        });
        let by_length: Vec<String> = by_length.collect();
        let CutIn {
            tried,
            stopped,
            sent,
            asked_again,
            too_late,
        } = self.cut_in;
        format!(
            "lost by length, {}. Asked again though it was sent, {}. Too late to act on: {} of the person's, {} of others alone, {} of others as Desk spoke. The person cut in on Desk {tried} times: {stopped} stopped it, {sent} were sent, {asked_again} were asked again, {too_late} of them as too late.",
            by_length.join(", "),
            self.needless,
            self.too_late,
            self.idly.too_late,
            self.too_late_over,
        )
    }
}

/// Waits until whatever was heard is over.
fn was_over(listener: &mut Listener, is_idle: &dyn Fn() -> bool) {
    replayed(listener, is_idle, &|| true, &vec![0.0; PAUSE]);
}

fn listens(
    corpus: &Corpus,
    half: &Half,
    index: usize,
    says: Says,
    around: Around,
    seed: u64,
) -> Came {
    let person = half.group[index];
    let speaker = |id: &str| corpus.speakers.iter().find(|s| s.id == id).unwrap();
    let me = speaker(&person.tests.id);
    let others: Vec<&[f32]> = half
        .outsiders
        .iter()
        .flat_map(|v| v.utterances.iter().map(Vec::as_slice))
        .collect();
    let others = Surroundings {
        rooms: &corpus.rooms,
        others: &others,
    };
    let read = me.utterances[person.used..]
        .iter()
        .map(Vec::as_slice)
        .zip(me.texts[person.used..].iter().map(String::as_str))
        .filter(|(audio, _)| audio.len() < LONGEST);
    let said = says.of(corpus, read);
    let mut talk = vec![0.0; PAUSE];
    let mut spans: Vec<Range<usize>> = Vec::new();
    for (audio, _) in &said {
        let from = talk.len();
        talk.extend_from_slice(audio);
        spans.push(from..talk.len());
        talk.extend(vec![0.0; PAUSE]);
    }
    let speech: Vec<f32> = said.iter().flat_map(|(audio, _)| audio.to_vec()).collect();
    let seed = seed + index as u64;
    let heard = around.over(&speech, &talk, &others, seed);
    let without_them: Vec<f32> = heard.iter().zip(&talk).map(|(a, b)| a - b).collect();

    let folder = tempfile::tempdir().unwrap();
    let sample = folder.path().join("sample.wav");
    std::fs::write(
        &sample,
        wav(&clearest(&person.print, &person.takes).unwrap()),
    )
    .unwrap();
    let voxlock = Voxlock::new(&corpus.models, &sample, 1).unwrap();
    let extractor = Extractor::start(Box::new(Unhurried(voxlock)));
    let is_idle = extractor.is_idle();
    let judges = || {
        Personal::new(
            Box::new(Embedder::with(&corpus.embeddings, &SPEAKER).unwrap()),
            person.print.centroid(),
            Cohort::pinned().norm,
            Thresholds::MEASURED,
        )
    };
    let speech_in = |sound: &[f32]| speech_spans(&corpus.models, sound).unwrap();
    let models = corpus.models.clone();
    let has_speech =
        Box::new(move |sound: &[f32]| !speech_spans(&models, sound).unwrap().is_empty());
    let asked = Arc::default();
    let personal = Follows {
        judge: judges().only_extracted(extractor, has_speech),
        heard: 0,
        like: Mutex::default(),
        asked: Arc::clone(&asked),
    };
    let now = Instant::now();
    let mut listener = Listener::held_open(&corpus.models, Pace::TALK, Timing::default(), now)
        .unwrap()
        .with_judge(Box::new(personal));
    listener.set_mode(ListenMode::Open, now);

    Counts::too_late();
    let told = replayed(&mut listener, &is_idle, &|| true, &heard);
    let mut came = Came {
        said: said.len(),
        too_late: Counts::too_late(),
        ..Came::default()
    };
    let mut turns: Vec<Vec<&str>> = vec![Vec::new(); said.len()];
    let mut asked_again = vec![false; said.len()];
    let mut shown = vec![false; said.len()];
    // A sentence with a pause in it may come as two turns.
    let sentence_at = |at: usize| {
        let of = spans.iter().rposition(|span| span.start < at);
        of.filter(|i| at < spans[*i].end + COMES_WITHIN)
    };
    for (at, heard) in &told {
        let of = sentence_at(*at);
        match (heard, of) {
            (Heard::Utterance(turn), Some(i)) => {
                if turns[i].is_empty() || *at >= spans[i].end {
                    came.after
                        .push((*at as f32 - spans[i].end as f32) / SPEECH_RATE as f32);
                }
                turns[i].push(&turn.text);
            }
            (Heard::Utterance(_), None) => came.strangers += 1,
            (Heard::Unclear, Some(i)) => {
                came.unclear += 1;
                came.needless += usize::from(!turns[i].is_empty());
                asked_again[i] = true;
            }
            (Heard::Early(_), Some(i)) => shown[i] = true,
            _ => {}
        }
    }
    let read: Vec<&str> = said.iter().map(|(_, text)| text.as_str()).collect();
    let all: Vec<&str> = turns.iter().flatten().copied().collect();
    came.by_length = spans
        .iter()
        .zip(&turns)
        .map(|(span, turns)| (seconds(span.len()), turns.is_empty()))
        .collect();
    came.came = vec![came_through(&read, &all.join(" "), 0.0)];
    let asr = Transcriber::new(&corpus.models).unwrap();
    let was_asked = std::mem::take(&mut *asked.lock().unwrap());
    for (i, ((turn, (_, text)), span)) in turns.iter().zip(&said).zip(&spans).enumerate() {
        let of_it: Vec<&Asked> = was_asked
            .iter()
            .filter(|a| match &a.what {
                What::Turn { span: of, .. } => of.start < span.end && span.start < of.end,
                What::Admitted { .. } => false,
                What::Speech(_) | What::Like(_) => {
                    (span.start..span.end + COMES_WITHIN).contains(&a.at)
                }
            })
            .collect();
        if turn.is_empty() {
            let at = LostAt::of(span, &was_asked);
            came.lost += 1;
            came.silent += usize::from(!asked_again[i]);
            came.taken_back += usize::from(!asked_again[i] && shown[i]);
            came.lost_at[at as usize] += 1;
            let mut judge = judges();
            judge.hear(&heard[..span.end]);
            let (from, to) = (span.start as u64, span.end as u64);
            let alone = judge.weigh(from, to, None, Thresholds::MEASURED.frame());
            let is_theirs = judge.admits(from, to, None);
            came.theirs_alone += usize::from(is_theirs);
            println!(
                "Lost at {at:?}, of {} over {}: said {:.1} to {:.1} s, \"{text}\". Told where it is: {}{}.",
                me.id,
                around.name(),
                seconds(span.start),
                seconds(span.end),
                scored(alone.as_ref()),
                if is_theirs { ", theirs" } else { "" },
            );
            for Asked { at, what } in of_it {
                let what = match what {
                    What::Admitted { .. } => continue,
                    What::Speech(on) => format!("speech {}", if *on { "found" } else { "over" }),
                    What::Like(until) => format!("like the person until {:.1} s", seconds(*until)),
                    What::Turn {
                        span,
                        weighed,
                        judged,
                        ..
                    } => {
                        let judged = match judged {
                            Judged::You { audio, .. } => {
                                format!("theirs, heard as \"{}\"", asr.transcribe(audio))
                            }
                            Judged::Someone => "someone else's".into(),
                            Judged::Mixed { .. } => "not separated".into(),
                        };
                        let (from, to) = (seconds(span.start), seconds(span.end));
                        format!(
                            "a turn from {from:.1} to {to:.1} s: {}; {judged}",
                            scored(weighed.as_ref())
                        )
                    }
                };
                println!("  {:.1} s: {what}", seconds(*at));
            }
        } else {
            let its = was_asked.iter().filter(|a| sentence_at(a.at) == Some(i));
            let theirs = its.filter_map(|a| match &a.what {
                What::Turn {
                    span,
                    weighed: Some(weighed),
                    judged: Judged::You { audio, .. },
                    around,
                } => Some((span, weighed, audio, around)),
                _ => None,
            });
            let mut said: [String; WAYS] = std::array::from_fn(|_| String::new());
            let mut others = String::new();
            for (span, weighed, given, around_it) in theirs {
                println!(
                    "Around a turn of {} over {}: {:.1} s, {:.1} s of it speech.",
                    me.id,
                    around.name(),
                    seconds(around_it.len()),
                    seconds(speech_in(around_it).iter().map(Range::len).sum()),
                );
                for (said, audio) in said.iter_mut().zip([given, &weighed.audio]) {
                    *said += &asr.transcribe(audio);
                    said.push(' ');
                }
                others += &asr.transcribe(&without_them[span.clone()]);
                others.push(' ');
            }
            for (way, said) in said.iter().enumerate() {
                let (errors, words) = word_errors(text, said);
                came.errors[way].0 += errors;
                came.errors[way].1 += words;
                came.of_others[way] += of_others(text, said, &others);
            }
        }
    }

    if around != Around::Quiet {
        // What they said last is over with first.
        was_over(&mut listener, &is_idle);
        let alone = around.over(&speech, &vec![0.0; ALONE], &others, seed + 900);
        let alone = [alone, vec![0.0; PAUSE]].concat();
        Counts::too_late();
        let told = replayed(&mut listener, &is_idle, &|| true, &alone);
        let count = |is: fn(&Heard) -> bool| told.iter().filter(|(_, heard)| is(heard)).count();
        came.idly = Idly {
            asked_again: count(|heard| *heard == Heard::Unclear),
            too_late: Counts::too_late(),
            shown: count(|heard| matches!(heard, Heard::Early(_))),
            sent: count(|heard| matches!(heard, Heard::Utterance(_))),
            seconds: seconds(ALONE),
        };
        asked.lock().unwrap().clear();
        let alone = around.over(&speech, &vec![0.0; SPOKEN_OVER], &others, seed + 500);
        for stretch in alone.chunks(SPEECH_RATE as usize / 2) {
            listener.speaking();
            listener.playing(DESK_SAYS);
            let told = replayed(&mut listener, &is_idle, &|| true, stretch);
            let stopped = told.iter().filter(|(_, h)| *h == Heard::BargeIn).count();
            came.interruptions += stopped;
            let let_in = std::mem::take(&mut *asked.lock().unwrap());
            for Asked { at, what } in let_in.iter().filter(|_| stopped > 0) {
                if let What::Admitted { span, weighed } = what {
                    println!(
                        "Stopped by others, not {}, over {}: at {:.1} s, {:.1} s long: {}.",
                        me.id,
                        around.name(),
                        seconds(*at),
                        seconds(span.len()),
                        scored(weighed.as_ref()),
                    );
                }
            }
        }
        came.spoken_over = alone.len() as f32 / SPEECH_RATE as f32;
        came.too_late_over = Counts::too_late();

        listener.spoken(Instant::now(), true);
        was_over(&mut listener, &is_idle);
        Counts::too_late();
        let heard = around.over(&speech, &talk, &others, seed + 700);
        for span in &spans {
            listener.speaking();
            listener.playing(DESK_SAYS);
            let around_it = span.start - PAUSE / 2..span.end + PAUSE / 2;
            let told = replayed(&mut listener, &is_idle, &|| true, &heard[around_it]);
            let has = |is: fn(&Heard) -> bool| usize::from(told.iter().any(|(_, h)| is(h)));
            came.cut_in.tried += 1;
            came.cut_in.stopped += has(|heard| *heard == Heard::BargeIn);
            came.cut_in.sent += has(|heard| matches!(heard, Heard::Utterance(_)));
            came.cut_in.asked_again += has(|heard| *heard == Heard::Unclear);
            came.cut_in.too_late += Counts::too_late();
        }
    }
    came
}

fn measured(name: &str, sounds: &[Around]) {
    says_over(name, Says::Sentences, sounds);
}

fn says_over(name: &str, says: Says, sounds: &[Around]) {
    Counts::begin();
    let started = Instant::now();
    let (of, seed) = if is_untouched() {
        (", untouched", 60_000)
    } else {
        ("", 40_000)
    };
    let corpus = load_corpus();
    corpus
        .models
        .ensure(&[&VOXLOCK, &ASR], &AtomicBool::new(false), &mut |_| {})
        .unwrap();
    let enrolled = corpus.some_enrolled();
    println!("Enrolled after {:.0} s.", started.elapsed().as_secs_f64());
    let halves = halves(&enrolled, &corpus.outsiders);
    let everyone = Half {
        group: enrolled.iter().collect(),
        outsiders: corpus.outsiders.iter().collect(),
    };
    let (half, most) = if is_untouched() {
        (&everyone, usize::MAX)
    } else {
        (&halves[1], SPEAKERS)
    };
    let people: Vec<usize> = (0..most.min(half.group.len())).collect();
    let mut out = format!(
        "# Listening over {name}{of}\n\n{} people, {} {says:?} each, at the measured thresholds.\n\n| Goes on all the while | Sentences lost | By their words alone | Of each person | At speech, like, turn, judge, separating, words | Theirs once told where they are | Asked again | Of others alone, asked again, shown, sent | Lost without a word, once shown | Turns of others' words | Word errors, and as heard | Of others' words in each | A turn ends after, median and 95% | Stopped Desk | Of each person, sentences lost and words wrong as they seem |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|\n",
        people.len(),
        says.count(),
    );
    let mut more = Vec::new();
    for around in sounds {
        let came = parallel(&corpus.embeddings, &SPEAKER, &people, |_, _, index| {
            listens(&corpus, half, *index, says, *around, seed)
        });
        let of_each: Vec<String> = came.iter().map(|c| c.lost.to_string()).collect();
        let mut came = came.into_iter().fold(Came::default(), Came::and);
        came.after.sort_by(f32::total_cmp);
        let after = |share: f32| {
            let at = (came.after.len().saturating_sub(1) as f32 * share).round() as usize;
            came.after.get(at).copied().unwrap_or(f32::NAN)
        };
        let share = |(errors, words): (usize, usize)| {
            format!("{:.1}%", 100.0 * errors as f64 / words.max(1) as f64)
        };
        let seem_lost: usize = came.came.iter().map(|c| c.lost.errors).sum();
        let seems: Vec<String> = came
            .came
            .iter()
            .map(|c| format!("{} {:.0}%", c.lost.errors, 100.0 * c.wrong.fraction()))
            .collect();
        let row = format!(
            "| {} | {} | {} | {} | {} | {} | {} | {}, {}, {} in {:.0} min | {}, {} | {} | {} | {} | {:.1} s, {:.1} s | {} in {:.0} min | {} |",
            around.name(),
            rate(Rate::of(came.lost, came.said)),
            seem_lost,
            of_each.join(" "),
            came.lost_at.map(|n| n.to_string()).join(" "),
            came.theirs_alone,
            came.unclear,
            came.idly.asked_again,
            came.idly.shown,
            came.idly.sent,
            came.idly.seconds / 60.0,
            came.silent,
            came.taken_back,
            came.strangers,
            came.errors.map(share).join(", "),
            came.of_others.map(|n| n.to_string()).join(", "),
            after(0.5),
            after(0.95),
            came.interruptions,
            came.spoken_over / 60.0,
            seems.join(", "),
        );
        println!("{row}");
        writeln!(out, "{row}").unwrap();
        more.push(format!("Over {}: {}", around.name(), came.more()));
    }
    writeln!(out, "\n{}", more.join("\n\n")).unwrap();
    writeln!(out, "\nTook {:.0} s.", started.elapsed().as_secs_f64()).unwrap();
    println!("{out}");
    let report = format!(
        "report-listening-{}.md",
        format!("{name}{of}").replace([' ', ','], "-")
    );
    std::fs::write(corpus.home.join(report), out).unwrap();
}

#[test]
#[ignore = "downloads the corpus and models; run by hand with DESK_VOICE_EVAL"]
fn listening_among_others_is_measured() {
    measured("others", &[Around::Quiet, Around::Talker(10.0)]);
}

#[test]
#[ignore = "downloads the corpus and models; run by hand with DESK_VOICE_EVAL"]
fn listening_beside_someone_loud_is_measured() {
    measured("someone loud", &[Around::Talker(5.0)]);
}

#[test]
#[ignore = "downloads the corpus and models; run by hand with DESK_VOICE_EVAL"]
fn listening_beside_a_passenger_is_measured() {
    measured("a passenger", &[Around::CarTalker(5.0)]);
}

#[test]
#[ignore = "downloads the corpus and models; run by hand with DESK_VOICE_EVAL"]
fn listening_over_a_song_is_measured() {
    measured("a song", &[Around::Song(5.0)]);
}

#[test]
#[ignore = "downloads the corpus and models; run by hand with DESK_VOICE_EVAL"]
fn listening_over_a_loud_song_is_measured() {
    measured("a loud song", &[Around::Song(0.0)]);
}

#[test]
#[ignore = "downloads the corpus and models; run by hand with DESK_VOICE_EVAL"]
fn listening_in_a_car_is_measured() {
    measured("a car", &[Around::Car(0.0)]);
}

#[test]
#[ignore = "downloads the corpus and models; run by hand with DESK_VOICE_EVAL"]
fn listening_in_a_car_with_a_song_is_measured() {
    measured("a car with a song", &[Around::CarRadio(5.0)]);
}

#[test]
#[ignore = "downloads the corpus and models; run by hand with DESK_VOICE_EVAL"]
fn listening_for_short_commands_is_measured() {
    says_over(
        "short commands",
        Says::Commands,
        &[Around::Quiet, Around::Talker(10.0), Around::Song(5.0)],
    );
}

#[test]
#[ignore = "downloads the corpus and models; run by hand with DESK_VOICE_EVAL"]
fn listening_to_dictation_is_measured() {
    let sounds = [Around::Quiet, Around::Song(5.0)];
    says_over("dictation", Says::Dictation, &sounds);
}
