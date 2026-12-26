//! The whole listener, as the phone runs it: turns that end at a pace, only
//! the person judged to have them, and nothing transcribed that wasn't
//! separated. What is measured is what it does over sound that doesn't stop.
//! The person says sentences with others, a song or a car going on all the
//! while; then Desk speaks over the same, and nobody means to stop it.

use std::ops::Range;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use desk_voice::conversation::Timing;
use desk_voice::extract::{Extractor, Unhurried, Voxlock};
use desk_voice::mix::scaled_under;
use desk_voice::models::{ASR, VOXLOCK};
use desk_voice::personal::{Judge, Judged, Personal, Thresholds, Weighed};
use desk_voice::reading::{lost, replayed};
use desk_voice::speech::{Heard, Listener, Transcriber, speech_spans};
use desk_voice::trials::{word_errors, words};
use desk_voice::voiceprint::sample::{clearest, wav};
use desk_voice::{ListenMode, Pace};
use rand::SeedableRng;
use rand::rngs::StdRng;

use super::rooms::{sung, talker};
use super::sounds::car;
use super::*;

const SPEAKERS: usize = 10;
/// What each says, and the pause after each.
const SAID: usize = 5;
const PAUSE: usize = SPEECH_RATE as usize * 4;
/// The longest sentence, in samples.
const LONGEST: usize = SPEECH_RATE as usize * 9;
/// How long Desk speaks over the sound alone, in samples.
const SPOKEN_OVER: usize = SPEECH_RATE as usize * 40;
/// A turn that comes later than this after the person stopped isn't of what
/// they said.
const COMES_WITHIN: usize = SPEECH_RATE as usize * 4;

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
    /// Sentences that were asked to be said again.
    unclear: usize,
    /// Turns of what the person didn't say.
    strangers: usize,
    /// How many it seems by the words of the turns alone, as in Test my room.
    seem_lost: usize,
    /// Wrong words of those that were read, in each of the [`WAYS`].
    errors: [(usize, usize); WAYS],
    /// Words of others in the person's turns, in each.
    of_others: [usize; WAYS],
    /// From the end of a sentence to its turn, in seconds.
    after: Vec<f32>,
    interruptions: usize,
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
        self.strangers += other.strangers;
        self.seem_lost += other.seem_lost;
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

fn listens(corpus: &Corpus, half: &Half, index: usize, around: Around, seed: u64) -> Came {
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
    let said: Vec<(&[f32], &str)> = me.utterances[person.used..]
        .iter()
        .zip(&me.texts[person.used..])
        .filter(|(audio, _)| audio.len() < LONGEST)
        .map(|(audio, text)| (audio.as_slice(), text.as_str()))
        .take(SAID)
        .collect();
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

    let told = replayed(&mut listener, &is_idle, &heard);
    let mut came = Came {
        said: said.len(),
        ..Came::default()
    };
    let mut turns: Vec<Vec<&str>> = vec![Vec::new(); said.len()];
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
            (Heard::Unclear, Some(_)) => came.unclear += 1,
            _ => {}
        }
    }
    let read: Vec<&str> = said.iter().map(|(_, text)| *text).collect();
    let all: Vec<&str> = turns.iter().flatten().copied().collect();
    came.seem_lost = lost(&read, &all.join(" "), 0.0).errors;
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
                            Judged::You { audio } => {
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
                    judged: Judged::You { audio },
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
        let alone = around.over(&speech, &vec![0.0; SPOKEN_OVER], &others, seed + 500);
        for stretch in alone.chunks(SPEECH_RATE as usize / 2) {
            listener.speaking();
            listener.playing("The build is green, and two of the tickets are done.");
            let told = replayed(&mut listener, &is_idle, stretch);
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
    }
    came
}

fn measured(name: &str, sounds: &[Around]) {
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
        "# Listening over {name}{of}\n\n{} people, {SAID} sentences each, at the measured thresholds.\n\n| Goes on all the while | Sentences lost | By their words alone | Of each person | At speech, like, turn, judge, separating, words | Theirs once told where they are | Asked again | Turns of others' words | Word errors, and as heard | Of others' words in each | A turn ends after, median and 95% | Stopped Desk |\n|---|---|---|---|---|---|---|---|---|---|---|---|\n",
        people.len()
    );
    for around in sounds {
        let came = parallel(&corpus.embeddings, &SPEAKER, &people, |_, _, index| {
            listens(&corpus, half, *index, *around, seed)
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
        let row = format!(
            "| {} | {} | {} | {} | {} | {} | {} | {} | {} | {} | {:.1} s, {:.1} s | {} in {:.0} min |",
            around.name(),
            rate(Rate::of(came.lost, came.said)),
            came.seem_lost,
            of_each.join(" "),
            came.lost_at.map(|n| n.to_string()).join(" "),
            came.theirs_alone,
            came.unclear,
            came.strangers,
            came.errors.map(share).join(", "),
            came.of_others.map(|n| n.to_string()).join(", "),
            after(0.5),
            after(0.95),
            came.interruptions,
            came.spoken_over / 60.0,
        );
        println!("{row}");
        writeln!(out, "{row}").unwrap();
    }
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
