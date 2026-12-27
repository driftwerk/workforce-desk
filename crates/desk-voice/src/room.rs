//! Test my room: whether Only my voice gets at least 99% right in the
//! person's own room, on their own microphone, measured before it can be
//! switched on.
//!
//! The person stays quiet while the room is heard (part 1), then reads
//! commands aloud (part 2, in rounds). Each stretch of speech is a trial,
//! judged by the real [`Personal`] exactly as when listening. Others' voices
//! come from the room itself and from the reference impostors committed with
//! Desk. A threshold for each length of speech is chosen on half the trials
//! and tried on the other half, then the halves swap, so the rates reported
//! are those of trials a threshold never saw.

use std::ops::Range;

use eyre::Result;
use serde::{Deserialize, Serialize};

use crate::Models;
use crate::mix::{levels, mixed, percentile, ratio_db};
use crate::personal::{Judge, Personal, Thresholds, bucket};
use crate::reading::{COMMANDS, Came, MOST_LOST, came_through};
use crate::resample::{Resampler, SPEECH_RATE};
use crate::speech::speech_spans;
use crate::trials::{Rate, Scores};
use crate::voiceprint::cohort::Reference;
use crate::voiceprint::{Calibration, Cohort, Scorer, Speakers, Voiceprint};

/// How long the room is heard without the person, in seconds.
pub const QUIET_SECONDS: f32 = 30.0;
/// How long each round of the person reading takes, in seconds.
pub const ROUND_SECONDS: f32 = 90.0;
/// The fewest trials of the person a pass rests on.
pub const MIN_TARGET: usize = 100;
/// The fewest of those in each way they read, or a room could pass over music
/// for what was heard without it.
pub const MIN_EACH: usize = 40;
/// The fewest trials of others a pass rests on.
pub const MIN_IMPOSTOR: usize = 300;
/// The highest either rate may be to pass.
pub const LIMIT: f64 = 0.01;

const RATE: usize = SPEECH_RATE as usize;
/// A stretch of speech longer than this is split at a pause.
const LONGEST: usize = RATE * 8;
/// Less speech than this isn't a trial.
const SHORTEST: usize = RATE * 3 / 10;
/// What a pause is looked for in.
const FRAME: usize = RATE / 10;
/// The fewest trials of both kinds a length of speech needs for its own
/// threshold; fewer keep the measured one.
const MIN_BUCKET: usize = 10;
/// How far, in dB, the room's voices may sit from the person's when they
/// talk over them.
const OVER_DB: (f32, f32) = (-6.0, 12.0);

/// Errors out of trials, with how bad the rate could still be.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Counted {
    pub errors: usize,
    pub trials: usize,
    pub upper: f64,
}

impl From<Rate> for Counted {
    fn from(r: Rate) -> Self {
        Self {
            errors: r.errors,
            trials: r.trials,
            upper: r.upper(),
        }
    }
}

impl Counted {
    pub fn fraction(&self) -> f64 {
        Rate::of(self.errors, self.trials).fraction()
    }
}

/// What Test my room made of a room.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Verdict {
    /// Both rates are at most 1%, on enough trials.
    pub passed: bool,
    /// Something the person said that Desk ignored.
    pub missed: Counted,
    /// Something someone else said that Desk acted on.
    pub accepted: Counted,
    /// Of `missed`, what was under a second long.
    pub missed_short: Counted,
    /// Of `accepted`, what was under a second long.
    pub accepted_short: Counted,
    /// Impostor trials that were people in the room.
    pub room_voices: usize,
    /// Impostor trials that were Desk's reference voices.
    pub reference_voices: usize,
    /// The person read over the room's voices, and was still heard.
    pub overlap: Option<Counted>,
    /// How loud the room was while the person stayed quiet, in dB below
    /// full scale; `None` when it was silent.
    pub room_level: Option<f32>,
    /// How loud the person was above the room, in dB.
    pub speech_above_room: Option<f32>,
    /// What they read that didn't come through a whole listener, the way they
    /// read of which most didn't; `None` where that wasn't tried.
    #[serde(default)]
    pub lost: Option<Counted>,
    /// The words wrong, left out or put in, of all they read, the way they read
    /// with the most of them; `None` where that wasn't tried.
    #[serde(default)]
    pub wrong: Option<Counted>,
}

impl Verdict {
    /// Whether more of what the person says is lost than may be.
    pub fn loses_them(&self) -> bool {
        self.lost.is_some_and(|lost| lost.fraction() > MOST_LOST)
    }

    /// With what `turns` came of each way they read, in as many seconds.
    pub fn with_turns(self, turns: &[(String, f32)]) -> Self {
        let came = turns
            .iter()
            .map(|(heard, seconds)| came_through(&COMMANDS, heard, *seconds));
        let (lost, wrong): (Vec<Rate>, Vec<Rate>) =
            came.map(|Came { lost, wrong }| (lost, wrong)).unzip();
        let worst = |of: Vec<Rate>| {
            let all = of.into_iter();
            let worst = all.max_by(|a, b| a.fraction().total_cmp(&b.fraction()));
            worst.map(Counted::from)
        };
        let tried = Self {
            lost: worst(lost),
            wrong: worst(wrong),
            ..self
        };
        Self {
            passed: tried.passed && !tried.loses_them(),
            ..tried
        }
    }

    /// Why it didn't pass, in the person's words; `None` when it did.
    pub fn shortfall(&self) -> Option<String> {
        if self.passed {
            return None;
        }
        if self.missed.trials < MIN_TARGET {
            return Some(format!(
                "Desk heard you in only {} short stretches. It needs {MIN_TARGET} to be sure.",
                self.missed.trials
            ));
        }
        None
    }
}

/// What a room was heard as.
#[derive(Debug, Clone, PartialEq)]
pub struct Calibrated {
    /// What Desk listens with in this room, one threshold for each length of
    /// speech.
    pub thresholds: Thresholds,
    pub verdict: Verdict,
}

/// A part of the test: the room without the person, or the person reading in
/// it, as it is or over music.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Part {
    Quiet,
    QuietOverMusic,
    Read,
    ReadOverMusic,
}

impl Part {
    pub const ALL: [Part; 4] = [
        Part::Quiet,
        Part::QuietOverMusic,
        Part::Read,
        Part::ReadOverMusic,
    ];

    /// How long it is heard for, in seconds.
    pub fn seconds(self) -> f32 {
        match self.is_read() {
            true => ROUND_SECONDS,
            false => QUIET_SECONDS,
        }
    }

    /// The person reads in it.
    pub fn is_read(self) -> bool {
        matches!(self, Self::Read | Self::ReadOverMusic)
    }
}

/// Sound at 16 kHz, and where in it is speech.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Heard {
    pub speech: Vec<f32>,
    pub spans: Vec<Range<usize>>,
}

impl Heard {
    /// `samples` at `rate`, as `models` hear speech in them.
    pub fn of(models: &Models, samples: &[f32], rate: u32) -> Result<Self> {
        let speech = Resampler::new(rate, SPEECH_RATE).process(samples);
        let spans = speech_spans(models, &speech)?;
        Ok(Self { speech, spans })
    }

    /// `all` as one recording.
    fn joined<'a>(all: impl Iterator<Item = &'a Heard>) -> Self {
        all.fold(Self::default(), |mut joined, heard| {
            let at = joined.speech.len();
            joined.speech.extend_from_slice(&heard.speech);
            let spans = heard.spans.iter().map(|s| s.start + at..s.end + at);
            joined.spans.extend(spans);
            joined
        })
    }

    /// How many trials it holds.
    fn trials(&self) -> usize {
        clips(&self.speech, &self.spans).len()
    }
}

/// What the test has heard so far, all on one microphone.
#[derive(Debug, Default, Clone)]
pub struct Session {
    device: Option<String>,
    parts: Vec<(Part, Heard)>,
}

/// What a part came to, for the page to say how much is still needed.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartHeard {
    /// Stretches of the person's reading heard so far, over all rounds.
    pub trials: usize,
    /// Stretches of speech the room itself had.
    pub room_voices: usize,
    pub needed: usize,
    /// How many more it takes at the least, of the person reading as `next`.
    pub more: usize,
    pub next: Option<Part>,
}

/// Why a room couldn't be measured.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unmeasured {
    NothingHeard,
    NotRead,
    /// The voiceprint isn't the model's.
    NoVoiceprint,
}

impl Session {
    /// Keeps `heard`: a round of reading with those before it, the room in
    /// place of what it was heard as before. None if it was heard on another
    /// microphone than what is here, which is dropped then.
    pub fn takes(&mut self, device: &str, part: Part, heard: Heard) -> Option<PartHeard> {
        if self.device.as_ref().is_some_and(|d| d != device) {
            *self = Self::default();
            return None;
        }
        self.device = Some(device.to_owned());
        if !part.is_read() {
            self.parts.retain(|(before, _)| *before != part);
        }
        self.parts.push((part, heard));
        let trials = |is_read| self.of(is_read).map(Heard::trials).sum();
        let (heard, read) = (trials(true), self.read());
        let of_each = read
            .iter()
            .map(|(_, heard)| MIN_EACH.saturating_sub(*heard));
        let more = MIN_TARGET.saturating_sub(heard).max(of_each.sum());
        let least = read.iter().min_by_key(|(_, heard)| *heard);
        Some(PartHeard {
            trials: heard,
            room_voices: trials(false),
            needed: MIN_TARGET,
            more,
            next: least.filter(|_| more > 0).map(|(part, _)| *part),
        })
    }

    /// The ways the person read, and how many trials each has.
    pub fn read(&self) -> Vec<(Part, usize)> {
        let heard = |part| self.parts.iter().filter(move |(of, _)| *of == part);
        Part::ALL
            .into_iter()
            .filter(|part| part.is_read() && self.has(*part))
            .map(|part| (part, heard(part).map(|(_, heard)| heard.trials()).sum()))
            .collect()
    }

    /// The last round of each way the person read.
    pub fn last_read(&self) -> impl Iterator<Item = &Heard> {
        let last = move |part| self.parts.iter().rev().find(move |(of, _)| *of == part);
        let read = Part::ALL.into_iter().filter(|part| part.is_read());
        read.filter_map(last).map(|(_, heard)| heard)
    }

    /// The microphone it is heard on.
    pub fn device(&self) -> Option<&str> {
        self.device.as_deref()
    }

    pub fn has(&self, part: Part) -> bool {
        self.parts.iter().any(|(heard, _)| *heard == part)
    }

    fn of(&self, is_read: bool) -> impl Iterator<Item = &Heard> {
        let ours = move |(part, _): &&(Part, Heard)| part.is_read() == is_read;
        self.parts.iter().filter(ours).map(|(_, heard)| heard)
    }

    /// What all of it comes to for the voice of `print`, as made at `made`.
    pub fn measured<S>(
        &self,
        speakers: &S,
        print: Option<&Voiceprint>,
        made: u64,
    ) -> Result<Calibration, Unmeasured>
    where
        S: Speakers + Clone + 'static,
    {
        let device = self.device.clone().ok_or(Unmeasured::NothingHeard)?;
        let (quiet, read) = (Heard::joined(self.of(false)), Heard::joined(self.of(true)));
        if read.spans.is_empty() {
            return Err(Unmeasured::NotRead);
        }
        let print = print.filter(|print| print.model == speakers.model());
        let centroid = print.ok_or(Unmeasured::NoVoiceprint)?.centroid();
        let cohort = Cohort::pinned();
        let make = || {
            Personal::new(
                Box::new(speakers.clone()),
                centroid.clone(),
                cohort.norm.clone(),
                Thresholds::MEASURED,
            )
        };
        let heard = run(
            &Recordings {
                quiet: &quiet.speech,
                quiet_spans: &quiet.spans,
                read: &read.speech,
                read_spans: &read.spans,
            },
            make,
            &Scorer::new(centroid.clone(), cohort.norm.clone()),
            &cohort.reference,
        );
        let is_each_enough = self.read().iter().all(|(_, trials)| *trials >= MIN_EACH);
        Ok(Calibration {
            device,
            made,
            centroid,
            thresholds: heard.thresholds,
            verdict: Verdict {
                passed: heard.verdict.passed && is_each_enough,
                ..heard.verdict
            },
        })
    }
}

/// The audio of Test my room's two parts, 16 kHz, with where Silero heard
/// speech in each.
#[derive(Debug, Clone, Copy)]
pub struct Recordings<'a> {
    pub quiet: &'a [f32],
    pub quiet_spans: &'a [Range<usize>],
    pub read: &'a [f32],
    pub read_spans: &'a [Range<usize>],
}

/// `spans` as trials: each cut at its longest pause while it is too long,
/// and left out when too short to judge.
pub fn clips(samples: &[f32], spans: &[Range<usize>]) -> Vec<Range<usize>> {
    spans
        .iter()
        .flat_map(|s| {
            split(
                samples,
                s.start.min(samples.len())..s.end.min(samples.len()),
            )
        })
        .filter(|s| s.len() >= SHORTEST)
        .collect()
}

fn split(samples: &[f32], span: Range<usize>) -> Vec<Range<usize>> {
    if span.len() <= LONGEST {
        return vec![span];
    }
    let frames = levels(&samples[span.clone()], FRAME);
    let (from, to) = (frames.len() / 4, frames.len() * 3 / 4);
    let quietest = (from..to.max(from + 1))
        .filter_map(|i| frames.get(i).map(|l| (i, *l)))
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map_or(frames.len() / 2, |(i, _)| i);
    let at = span.start + quietest * FRAME;
    let mut halves = split(samples, span.start..at);
    halves.extend(split(samples, at..span.end));
    halves
}

/// One stretch of speech, judged.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Trial {
    /// How like the person it was; not at all when none of it was theirs.
    score: f32,
    /// The seconds of speech the score rests on.
    seconds: f32,
    /// Which half it is calibrated or reported in.
    half: usize,
}

impl Trial {
    fn accepted(&self, t: &Thresholds) -> bool {
        self.score >= t.utterance_for(self.seconds)
    }
}

/// What `personal` makes of each of `clips`, one after another as if they
/// were said in turn. `personal` must not have heard anything yet.
fn judged(personal: &mut Personal, clips: &[&[f32]], frame: f32) -> Vec<Trial> {
    let mut at = 0u64;
    clips
        .iter()
        .enumerate()
        .map(|(i, clip)| {
            personal.hear(clip);
            let (from, to) = (at, at + clip.len() as u64);
            at = to;
            let (score, seconds) = personal.weigh(from, to, None, frame).map_or_else(
                || (f32::NEG_INFINITY, clip.len() as f32 / SPEECH_RATE as f32),
                |w| (w.score, w.seconds),
            );
            Trial {
                score,
                seconds,
                half: i % 2,
            }
        })
        .collect()
}

/// Whether `personal`, listening with `thresholds`, would act on each of
/// `clips`, said one after another. `personal` must not have heard anything.
pub fn accepted(personal: &mut Personal, thresholds: &Thresholds, clips: &[&[f32]]) -> Vec<bool> {
    judged(personal, clips, thresholds.frame())
        .iter()
        .map(|t| t.accepted(thresholds))
        .collect()
}

fn scores_in(bucket_of: usize, targets: &[Trial], impostors: &[Trial]) -> Scores {
    let pick = |trials: &[Trial]| {
        trials
            .iter()
            .filter(|t| bucket(t.seconds) == bucket_of)
            .map(|t| t.score)
            .collect()
    };
    Scores {
        target: pick(targets),
        impostor: pick(impostors),
    }
}

/// The thresholds that make the worse error least for each length of speech
/// the person was heard saying enough. A length they weren't heard saying
/// is not claimed: its threshold sits just above every impostor of that
/// length, so Desk waits for more speech rather than act on it alone.
fn chosen(targets: &[Trial], impostors: &[Trial]) -> Thresholds {
    let mut t = Thresholds::MEASURED;
    for b in 0..t.utterance.len() {
        let scores = scores_in(b, targets, impostors);
        if scores.impostor.len() < MIN_BUCKET {
            continue;
        }
        t.utterance[b] = if scores.target.len() >= MIN_BUCKET {
            scores.best_threshold()
        } else {
            scores
                .impostor
                .iter()
                .copied()
                .filter(|s| s.is_finite())
                .fold(f32::NEG_INFINITY, f32::max)
                .max(Thresholds::MEASURED.utterance[b])
                + 1e-3
        };
    }
    t
}

fn of_half(trials: &[Trial], half: usize) -> Vec<Trial> {
    trials.iter().filter(|t| t.half == half).copied().collect()
}

/// What accepting at `t` gets wrong among the trials in `keep`.
fn errors(
    t: &Thresholds,
    targets: &[Trial],
    impostors: &[Trial],
    keep: impl Fn(&Trial) -> bool,
) -> (Rate, Rate) {
    let (targets, impostors): (Vec<_>, Vec<_>) = (
        targets.iter().filter(|t| keep(t)).collect(),
        impostors.iter().filter(|t| keep(t)).collect(),
    );
    (
        Rate::of(
            targets.iter().filter(|x| !x.accepted(t)).count(),
            targets.len(),
        ),
        Rate::of(
            impostors.iter().filter(|x| x.accepted(t)).count(),
            impostors.len(),
        ),
    )
}

/// How the thresholds chosen on each half do on the other, together: every
/// trial is counted once, by thresholds that never saw it.
fn held_out(targets: &[Trial], impostors: &[Trial], keep: impl Fn(&Trial) -> bool) -> (Rate, Rate) {
    let mut missed = Rate::default();
    let mut accepted = Rate::default();
    for tuned_on in [0, 1] {
        let t = chosen(&of_half(targets, tuned_on), &of_half(impostors, tuned_on));
        let (m, a) = errors(&t, targets, impostors, |x| x.half != tuned_on && keep(x));
        missed = Rate::of(missed.errors + m.errors, missed.trials + m.trials);
        accepted = Rate::of(accepted.errors + a.errors, accepted.trials + a.trials);
    }
    (missed, accepted)
}

/// The reference impostors as trials, never more than one voice to a half.
fn references(reference: &[Reference], scorer: &Scorer) -> Vec<Trial> {
    reference
        .iter()
        .map(|r| Trial {
            score: scorer.score(&r.embedding),
            seconds: f32::from(r.tenths) / 10.0,
            half: usize::from(r.speaker) % 2,
        })
        .collect()
}

/// A level in dB below full scale; `None` for silence.
fn db(level: f32) -> Option<f32> {
    (level > 0.0).then(|| 20.0 * level.log10())
}

/// How loud a room is: the level of its median 25 ms stretch.
fn room_level(samples: &[f32]) -> Option<f32> {
    db(percentile(&levels(samples, RATE / 40), 0.5)?)
}

fn concat(samples: &[f32], spans: &[Range<usize>]) -> Vec<f32> {
    spans
        .iter()
        .flat_map(|s| samples[s.clone()].to_vec())
        .collect()
}

/// Runs the whole procedure on `rec`: `make` gives a [`Personal`] that has
/// heard nothing, for each pass.
pub fn run(
    rec: &Recordings,
    make: impl Fn() -> Personal,
    scorer: &Scorer,
    reference: &[Reference],
) -> Calibrated {
    let target_clips = clips(rec.read, rec.read_spans);
    let room_clips = clips(rec.quiet, rec.quiet_spans);
    let target_audio: Vec<&[f32]> = target_clips.iter().map(|c| &rec.read[c.clone()]).collect();
    let room_audio: Vec<&[f32]> = room_clips.iter().map(|c| &rec.quiet[c.clone()]).collect();
    let reference = references(reference, scorer);

    let overlapped = overlaps(&target_audio, &room_audio);
    let overlapped: Vec<&[f32]> = overlapped.iter().map(Vec::as_slice).collect();

    let measure = |frame: f32| {
        let targets = judged(&mut make(), &target_audio, frame);
        let mut impostors = judged(&mut make(), &room_audio, frame);
        impostors.extend(reference.iter().copied());
        (targets, impostors)
    };
    let (targets, impostors) = measure(Thresholds::MEASURED.frame());
    let (targets, impostors) = measure(chosen(&targets, &impostors).frame());
    let thresholds = chosen(&targets, &impostors);
    let over = judged(&mut make(), &overlapped, thresholds.frame());

    let (missed, accepted) = held_out(&targets, &impostors, |_| true);
    let (missed_short, accepted_short) = held_out(&targets, &impostors, |t| bucket(t.seconds) == 0);
    let overlap = (!over.is_empty()).then(|| {
        let (missed, _) = errors(&thresholds, &over, &[], |_| true);
        missed.into()
    });
    let level_of_speech = ratio_db(&concat(rec.read, rec.read_spans), rec.quiet);
    Calibrated {
        verdict: Verdict {
            passed: missed.trials >= MIN_TARGET
                && accepted.trials >= MIN_IMPOSTOR
                && missed.fraction() <= LIMIT
                && accepted.fraction() <= LIMIT,
            missed: missed.into(),
            accepted: accepted.into(),
            missed_short: missed_short.into(),
            accepted_short: accepted_short.into(),
            room_voices: room_audio.len(),
            reference_voices: reference.len(),
            overlap,
            room_level: room_level(rec.quiet),
            speech_above_room: level_of_speech,
            lost: None,
            wrong: None,
        },
        thresholds,
    }
}

/// What the person said with the room's voices over it, at the level the
/// room's own were heard: one for each of what they said.
fn overlaps(said: &[&[f32]], room: &[&[f32]]) -> Vec<Vec<f32>> {
    if room.is_empty() {
        return Vec::new();
    }
    let voices: Vec<f32> = room.iter().flat_map(|c| c.iter().copied()).collect();
    said.iter()
        .map(|s| {
            let at = ratio_db(s, &voices).unwrap_or(0.0);
            mixed(s, &voices, at.clamp(OVER_DB.0, OVER_DB.1))
        })
        .collect()
}

#[cfg(test)]
#[allow(clippy::single_range_in_vec_init)]
mod tests {
    use super::*;
    use crate::voiceprint::Speakers;
    use crate::voiceprint::tests::{ByLevel, voice};

    fn make() -> Personal {
        Personal::new(
            Box::new(ByLevel),
            ByLevel.embed(&[0.0]).unwrap(),
            Vec::new(),
            Thresholds {
                utterance: [0.9; 4],
                frame_margin: 0.0,
                adapt_margin: 0.05,
            },
        )
    }

    fn scorer() -> Scorer {
        Scorer::new(ByLevel.embed(&[0.0]).unwrap(), Vec::new())
    }

    /// Whatever it hears is one voice, like none that Desk brings.
    #[derive(Clone)]
    struct OneVoice;

    impl Speakers for OneVoice {
        fn model(&self) -> &str {
            "one-voice"
        }
        fn embed(&self, _: &[f32]) -> Option<crate::voiceprint::Embedding> {
            let len = Cohort::pinned().norm[0].values().len();
            let values = (0..len).map(|i| if i % 2 == 0 { 1.0 } else { -1.0 });
            crate::voiceprint::Embedding::new(values.collect())
        }
    }

    fn part(spans: &[Range<usize>], len: usize) -> Heard {
        Heard {
            speech: vec![0.1; len],
            spans: spans.to_vec(),
        }
    }

    #[test]
    fn rounds_are_one_reading_and_each_stretch_counts_once() {
        let mut session = Session::default();
        let first = part(&[0..2 * RATE, 3 * RATE..5 * RATE], 6 * RATE);
        session.takes("USB", Part::Read, first).unwrap();
        let second = part(&[RATE..3 * RATE], 4 * RATE);
        let heard = session.takes("USB", Part::ReadOverMusic, second);
        assert_eq!(heard.map(|h| (h.trials, h.room_voices)), Some((3, 0)));
        let all = Heard::joined(session.of(true));
        assert_eq!(all.speech.len(), 10 * RATE);
        assert_eq!(
            all.spans,
            [0..2 * RATE, 3 * RATE..5 * RATE, 7 * RATE..9 * RATE]
        );
    }

    #[test]
    fn a_room_is_read_in_each_way_often_enough_however_often_it_is_in_the_other() {
        let stretches = |n: usize| {
            let spans: Vec<_> = (0..n).map(|i| 2 * i * RATE..(2 * i + 1) * RATE).collect();
            part(&spans, 2 * n * RATE)
        };
        let mut session = Session::default();
        let mut reads = |part, n| {
            let heard = session.takes("USB", part, stretches(n)).unwrap();
            (heard.trials, heard.more, heard.next)
        };
        let (bare, music) = (Part::Read, Part::ReadOverMusic);
        assert_eq!(reads(bare, 31), (31, 69, Some(bare)));
        assert_eq!(reads(bare, 89), (120, 0, None));
        assert_eq!(reads(music, 5), (125, 35, Some(music)));
        assert_eq!(reads(music, 35), (160, 0, None));
    }

    #[test]
    fn a_room_passes_only_with_enough_of_each_way_of_reading() {
        let centroid = OneVoice.embed(&[]).unwrap();
        let print = Voiceprint {
            version: 1,
            model: OneVoice.model().into(),
            made: 1,
            enrolled: vec![crate::voiceprint::Enrolled {
                step: crate::voiceprint::Step::QuietClose,
                device: None,
                seconds: 10.0,
                embeddings: vec![centroid.clone()],
                centroid,
            }],
            rooms: Vec::new(),
        };
        let mut session = Session::default();
        let mut passes = |part, n: usize| {
            let spans: Vec<_> = (0..n).map(|i| 2 * i * RATE..(2 * i + 1) * RATE).collect();
            let speech = vec![0.0; 2 * n * RATE];
            session.takes("USB", part, Heard { speech, spans }).unwrap();
            let measured = session.measured(&OneVoice, Some(&print), 0).unwrap();
            (measured.verdict.missed.trials, measured.verdict.passed)
        };
        assert_eq!(passes(Part::Read, 110), (110, true));
        assert_eq!(passes(Part::ReadOverMusic, 10), (120, false));
        assert_eq!(passes(Part::ReadOverMusic, 30), (150, true));

        let read = session.last_read().map(|heard| heard.spans.len());
        assert_eq!(read.collect::<Vec<_>>(), [110, 30]);
        let verdict = session
            .measured(&OneVoice, Some(&print), 0)
            .unwrap()
            .verdict;
        let turns = |sentences: usize| (COMMANDS[..sentences].join(" "), 100.0);
        let came = verdict.clone().with_turns(&[turns(16), turns(16)]);
        assert!(came.passed && came.lost.is_some_and(|lost| lost.errors == 0));
        let lost = verdict.with_turns(&[turns(16), turns(4)]);
        assert!(!lost.passed && lost.loses_them());
        assert_eq!(
            lost.lost.map(|lost| (lost.errors, lost.trials)),
            Some((9, 13))
        );
    }

    #[test]
    fn the_room_is_heard_anew_each_time_and_another_microphone_starts_again() {
        let mut session = Session::default();
        let voices = |n: usize| {
            let spans: Vec<_> = (0..n).map(|i| 2 * i * RATE..(2 * i + 1) * RATE).collect();
            part(&spans, 2 * n * RATE)
        };
        let room = |heard: Option<PartHeard>| heard.unwrap().room_voices;
        assert_eq!(room(session.takes("USB", Part::Quiet, voices(3))), 3);
        assert_eq!(room(session.takes("USB", Part::Quiet, voices(1))), 1);
        assert_eq!(
            room(session.takes("USB", Part::QuietOverMusic, voices(2))),
            3
        );
        assert_eq!(session.takes("Built-in", Part::Read, voices(1)), None);
        assert!(!session.has(Part::Quiet));
    }

    #[test]
    fn nothing_is_measured_without_a_reading_or_a_voice() {
        let mut session = Session::default();
        let why = |session: &Session| session.measured(&OneVoice, None, 0).unwrap_err();
        assert_eq!(why(&session), Unmeasured::NothingHeard);
        let quiet = part(&[0..RATE], RATE);
        session.takes("USB", Part::Quiet, quiet.clone()).unwrap();
        assert_eq!(why(&session), Unmeasured::NotRead);
        session.takes("USB", Part::Read, quiet).unwrap();
        assert_eq!(why(&session), Unmeasured::NoVoiceprint);
    }

    fn reference(speaker: u8, level: f32, tenths: u8) -> Reference {
        Reference {
            speaker,
            tenths,
            embedding: ByLevel.embed(&[level]).unwrap(),
        }
    }

    /// `n` stretches of speech at `level`, each 2 s, a second apart.
    fn said(level: f32, n: usize) -> (Vec<f32>, Vec<Range<usize>>) {
        let mut audio = Vec::new();
        let mut spans = Vec::new();
        for _ in 0..n {
            audio.extend(voice(0.0, 1.0));
            let from = audio.len();
            audio.extend(voice(level, 2.0));
            spans.push(from..audio.len());
        }
        (audio, spans)
    }

    #[test]
    fn long_speech_is_split_at_its_pause_and_never_into_overlapping_windows() {
        let mut audio = voice(0.5, 6.0);
        audio.extend(voice(0.0, 0.5));
        audio.extend(voice(0.5, 6.0));
        let cut = clips(&audio, &[0..audio.len()]);
        assert_eq!(cut.len(), 2);
        assert_eq!(cut[0].end, cut[1].start);
        assert!(cut[0].end.abs_diff(6 * RATE + RATE / 4) <= RATE / 2);
        assert!(cut.iter().all(|c| c.len() <= LONGEST));
        assert_eq!(cut.iter().map(|c| c.len()).sum::<usize>(), audio.len());
    }

    #[test]
    fn speech_too_short_to_judge_is_no_trial() {
        let audio = voice(0.1, 2.0);
        assert!(clips(&audio, &[0..RATE / 10, RATE..2 * RATE]).len() == 1);
    }

    #[test]
    fn the_room_decides_the_way_listening_does() {
        let mut p = make();
        let me = voice(0.0, 2.0);
        let other = voice(0.8, 2.0);
        p.hear(&me);
        let w = p.weigh(0, me.len() as u64, None, 0.0).unwrap();
        let trial = judged(&mut make(), &[&me], 0.0)[0];
        assert_eq!(trial.score, w.score);
        assert_eq!(
            trial.accepted(&thresholds()),
            matches!(
                p.verify(0, me.len() as u64, None, false),
                crate::personal::Judged::You { .. }
            )
        );
        let trial = judged(&mut make(), &[&other], 0.0)[0];
        assert!(!trial.accepted(&thresholds()));
    }

    fn thresholds() -> Thresholds {
        Thresholds {
            utterance: [0.9; 4],
            frame_margin: 0.0,
            adapt_margin: 0.05,
        }
    }

    #[test]
    fn a_stretch_none_of_which_is_theirs_scores_nothing() {
        let other = voice(0.8, 2.0);
        let t = judged(&mut make(), &[&other], 0.9)[0];
        assert_eq!(t.score, f32::NEG_INFINITY);
        assert!(!t.accepted(&Thresholds::MEASURED));
    }

    #[test]
    fn a_room_that_tells_voices_apart_passes_on_enough_trials() {
        let (read, read_spans) = said(0.0, 120);
        let (quiet, quiet_spans) = said(0.8, 12);
        let refs: Vec<Reference> = (0..400)
            .map(|i| {
                reference(
                    (i % 20) as u8,
                    0.6 + (i % 7) as f32 * 0.05,
                    20 + (i % 30) as u8,
                )
            })
            .collect();
        let rec = Recordings {
            quiet: &quiet,
            quiet_spans: &quiet_spans,
            read: &read,
            read_spans: &read_spans,
        };
        let c = run(&rec, make, &scorer(), &refs);
        assert!(c.verdict.passed, "{:?}", c.verdict);
        assert_eq!(c.verdict.missed, Counted::from(Rate::of(0, 120)));
        assert_eq!(c.verdict.room_voices, 12);
        assert_eq!(c.verdict.reference_voices, 400);
        assert_eq!(c.verdict.accepted.trials, 412);
        assert_eq!(c.verdict.overlap.map(|o| o.trials), Some(120));
        assert!(c.verdict.room_level.is_some());
    }

    #[test]
    fn a_length_the_person_was_not_heard_saying_is_not_claimed() {
        let trial = |score: f32, seconds: f32, i: usize| Trial {
            score,
            seconds,
            half: i % 2,
        };
        let impostors: Vec<Trial> = (0..20)
            .map(|i| trial(0.4 + i as f32 * 0.05, 0.8, i))
            .collect();
        let targets: Vec<Trial> = (0..20).map(|i| trial(5.0, 3.0, i)).collect();
        let t = chosen(&targets, &impostors);
        assert!(t.utterance[0] > 1.35, "above every impostor of that length");
        assert_eq!(t.utterance[2..], Thresholds::MEASURED.utterance[2..]);
    }

    #[test]
    fn too_few_trials_of_the_person_never_pass() {
        let (read, read_spans) = said(0.0, 30);
        let (quiet, quiet_spans) = said(0.8, 5);
        let refs: Vec<Reference> = (0..400)
            .map(|i| reference((i % 20) as u8, 0.8, 20))
            .collect();
        let rec = Recordings {
            quiet: &quiet,
            quiet_spans: &quiet_spans,
            read: &read,
            read_spans: &read_spans,
        };
        let c = run(&rec, make, &scorer(), &refs);
        assert!(!c.verdict.passed);
        assert!(c.verdict.shortfall().unwrap().contains("30"));
    }

    #[test]
    fn someone_who_sounds_like_the_person_fails_on_false_accepts() {
        let (read, read_spans) = said(0.0, 120);
        let (quiet, quiet_spans) = said(0.0, 12);
        let refs: Vec<Reference> = (0..400)
            .map(|i| reference((i % 20) as u8, 0.8, 20))
            .collect();
        let rec = Recordings {
            quiet: &quiet,
            quiet_spans: &quiet_spans,
            read: &read,
            read_spans: &read_spans,
        };
        let c = run(&rec, make, &scorer(), &refs);
        assert!(!c.verdict.passed);
        assert!(c.verdict.accepted.errors > 0 || c.verdict.missed.errors > 0);
    }

    #[test]
    fn reference_voices_split_between_the_halves_by_voice() {
        let refs = [
            reference(2, 0.5, 20),
            reference(3, 0.5, 20),
            reference(4, 0.5, 20),
        ];
        let t = references(&refs, &scorer());
        assert_eq!(t.iter().map(|t| t.half).collect::<Vec<_>>(), [0, 1, 0]);
    }

    #[test]
    fn a_silent_room_has_no_level_and_no_voices() {
        let (read, read_spans) = said(0.0, 4);
        let quiet = vec![0.0; RATE];
        let rec = Recordings {
            quiet: &quiet,
            quiet_spans: &[],
            read: &read,
            read_spans: &read_spans,
        };
        let c = run(&rec, make, &scorer(), &[]);
        assert_eq!(c.verdict.room_voices, 0);
        assert_eq!(c.verdict.room_level, None);
        assert_eq!(c.verdict.overlap, None);
    }
}
