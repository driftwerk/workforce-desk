//! Only my voice, while listening: whether a stretch of speech is the person
//! who taught Desk their voice, and which parts of it are theirs.
//!
//! The raw microphone audio is embedded in 1.5 s windows every 0.5 s as the
//! speech goes on. When it ends, personal VAD cuts out what isn't theirs and
//! the kept audio, joined, is verified whole. The decisions are pure
//! functions over scores; [`Personal`] owns the models and the audio.

use std::collections::BTreeMap;
use std::ops::Range;

use serde::{Deserialize, Serialize};

use crate::extract::{Extractor, WAIT, WAIT_NEEDED};
use crate::pace::{Pace, samples};
use crate::resample::SPEECH_RATE;
use crate::speech::{ONSET_LATE, REPORT, Recent};
use crate::voiceprint::enrol::SAME_VOICE;
use crate::voiceprint::{Embedding, Scorer, Speakers};

const RATE: u64 = SPEECH_RATE as u64;
/// What personal VAD decides in: half a second.
const FRAME: usize = SPEECH_RATE as usize / 2;
/// What a stretch is embedded in: 1.5 s, every [`HOP`].
const WINDOW: usize = SPEECH_RATE as usize * 3 / 2;
const HOP: usize = FRAME;
/// What is kept around the speech that is theirs, so word edges survive.
const PAD: usize = SPEECH_RATE as usize / 5;
/// Less kept speech than this is too little to verify on its own.
const SHORT: usize = SPEECH_RATE as usize * 3 / 5;
/// How much of what came before a turn is around it too.
const BEFORE: u64 = RATE * 3;
/// Less than this around what is theirs doesn't tell that nobody else talks.
const TELLING: usize = SPEECH_RATE as usize;
/// The furthest back what a short utterance is verified with may reach.
const CONTEXT: u64 = RATE * 3;
/// How far before the voice model reports speech extraction starts: what it
/// is late by (0.28 s) and half a second more, for it to warm up on.
const EXTRACT_LEAD: u64 = RATE * 39 / 50;
/// How long extraction goes on after a segment, in case speech resumes.
const EXTRACT_TAIL: u64 = RATE;
/// The same where what can't be extracted isn't heard: for as long as speech may
/// still go on in one turn, and is only then reported.
const EXTRACT_TAIL_NEEDED: u64 = samples(Pace::TALK.unfinished) + REPORT + ONSET_LATE;
/// How much audio is held to cut windows and context from.
const MEMORY: usize = SPEECH_RATE as usize * 40;
/// The least an utterance adapts the voiceprint from, in samples.
const ADAPT_LEAST: usize = SPEECH_RATE as usize * 2;
/// How many adapted embeddings are kept, oldest dropped first.
const ADAPT_CAP: usize = 40;
/// How far adaptation may move the voiceprint's centroid, as its cosine to
/// where it was when a room was calibrated, before the calibration is stale:
/// the harness's reported speakers moved it to 0.977 at most.
pub const DRIFT_BOUND: f32 = 0.95;
/// The most adapted embeddings pull the voiceprint's centroid, as a share of
/// the enrolled one: never as much as what the person taught Desk.
const ADAPT_PULL: f32 = 0.5;

/// What each length of kept speech needs to score to be the person, and how
/// much lower a window may score to keep its frames.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Thresholds {
    /// By kept speech under 1 s, to 2 s, to 4 s, and longer.
    pub utterance: [f32; 4],
    /// How far below the 1–2 s utterance threshold a window may score and
    /// still be the person's.
    pub frame_margin: f32,
    /// How far above its threshold an utterance must score to adapt the
    /// voiceprint.
    pub adapt_margin: f32,
}

/// The seconds of kept speech each bucket of [`Thresholds::utterance`] ends at.
pub const BUCKET_ENDS: [f32; 3] = [1.0, 2.0, 4.0];

pub fn bucket(seconds: f32) -> usize {
    BUCKET_ENDS.iter().filter(|end| seconds >= **end).count()
}

impl Thresholds {
    /// What the harness measured on LibriSpeech speakers (see PR 2): before
    /// Test my room calibrates a person's own room, these are all there is.
    pub const MEASURED: Thresholds = Thresholds {
        utterance: [0.545, 1.444, 2.539, 4.048],
        frame_margin: 0.94,
        adapt_margin: 3.0,
    };

    pub fn utterance_for(&self, seconds: f32) -> f32 {
        self.utterance[bucket(seconds)]
    }

    /// What a window of speech must score to keep its frames.
    pub fn frame(&self) -> f32 {
        self.utterance[1] - self.frame_margin
    }
}

/// What personal verification made of a stretch of speech.
#[derive(Debug, Clone, PartialEq)]
pub enum Judged {
    /// The person, and the audio that is theirs, to be heard. The first of it
    /// began at `from`: up to a second and a half early for a word by itself.
    You { audio: Vec<f32>, from: u64 },
    /// Someone else, or too little to say.
    Someone,
    /// The person, but not what is theirs of the audio: it wasn't separated
    /// from what others said, as separating has fallen `behind` or was cut
    /// off.
    Mixed { behind: bool },
}

/// A stretch of speech, weighed but not yet decided.
#[derive(Debug, Clone, PartialEq)]
pub struct Weighed {
    /// The audio that is theirs, and where in the stretch it was: all that may
    /// be, or where only what is extracted is heard, what surely is, if that is
    /// enough to say. The score is of all that may be: by what surely is, others
    /// are taken for the person more often.
    pub audio: Vec<f32>,
    pub spans: Vec<Range<usize>>,
    /// How like the person it is, AS-normalised.
    pub score: f32,
    /// The seconds of speech that may be theirs, with any that belongs before
    /// it, which say how much the score must be.
    pub seconds: f32,
    /// Every frame of the stretch was theirs.
    pub all_theirs: bool,
    pub embedding: Embedding,
}

/// Who a stretch of speech was, for a listener to act on. A trait so
/// listening can be tested without models.
pub trait Judge: Send {
    /// Microphone audio, as it arrives and on the same clock as `verify`'s
    /// positions: samples since the microphone opened.
    fn hear(&mut self, samples: &[f32]);
    /// Speech is going on (or has ended).
    fn speaking(&mut self, on: bool);
    /// Whether the speech in `[from, to)` is the person's. `lead` is where
    /// what belongs with it began, if before: a name said just ahead.
    /// `commit` records it as heard, so it can adapt the voiceprint and be
    /// what a short word that follows is verified with.
    fn verify(&mut self, from: u64, to: u64, lead: Option<u64>, commit: bool) -> Judged;
    /// Records it as heard, as `verify` does, for a caller with no use for the
    /// audio: nothing is waited for.
    fn admits(&mut self, from: u64, to: u64, lead: Option<u64>) -> bool {
        matches!(self.verify(from, to, lead, true), Judged::You { .. })
    }
    /// Where the last speech like the person's ended that began at `since` or
    /// after, while speech goes on: known a second and a half after it began.
    fn heard_you(&self, _since: u64) -> Option<u64> {
        None
    }
    /// Judges at `thresholds` from now on.
    fn retune(&mut self, _thresholds: Thresholds) {}
    /// Something the person should hear about, once: what is no longer
    /// working.
    fn notice(&mut self) -> Option<String> {
        None
    }
}

/// The 1.5 s windows a stretch `[from, to)` is judged in: its first and last,
/// and every one on the half-second grid between. A stretch no longer than a
/// window is one.
#[allow(clippy::single_range_in_vec_init)]
pub fn window_ranges(from: u64, to: u64) -> Vec<Range<u64>> {
    let (window, hop) = (WINDOW as u64, HOP as u64);
    if to.saturating_sub(from) <= window {
        return vec![from..to];
    }
    let mut all = vec![from..from + window];
    let mut start = from.next_multiple_of(hop);
    while start + window <= to {
        all.push(start..start + window);
        start += hop;
    }
    all.push(to - window..to);
    all.sort_by_key(|r| (r.start, r.end));
    all.dedup();
    all
}

/// Which half-second frames of a stretch of `len` samples are the person's:
/// those any scored window over them scores at or above `threshold`.
/// Windows are positions within the stretch, `None` when too short to score.
pub fn theirs(len: usize, windows: &[(Range<usize>, Option<f32>)], threshold: f32) -> Vec<bool> {
    (0..len.div_ceil(FRAME))
        .map(|i| {
            let frame = i * FRAME..((i + 1) * FRAME).min(len);
            windows.iter().any(|(w, score)| {
                score.is_some_and(|s| s >= threshold) && w.start < frame.end && frame.start < w.end
            })
        })
        .collect()
}

/// Those of them that most of the scored windows over their middle say are the
/// person's. Where others go on around what they say, the first and the last
/// window that has some of it is mostly others.
pub fn surely_theirs(
    len: usize,
    windows: &[(Range<usize>, Option<f32>)],
    threshold: f32,
) -> Vec<bool> {
    (0..len.div_ceil(FRAME))
        .map(|i| {
            let start = i * FRAME;
            let middle = (start + (start + FRAME).min(len)) / 2;
            let over = windows.iter().filter(|(w, _)| w.contains(&middle));
            let scores: Vec<f32> = over.filter_map(|(_, score)| *score).collect();
            let agree = scores.iter().filter(|s| **s >= threshold).count();
            agree * 2 > scores.len()
        })
        .collect()
}

/// What of `samples` is in none of `spans`.
fn outside(samples: &[f32], spans: &[Range<usize>]) -> Vec<f32> {
    let is_in = |at: usize| spans.iter().any(|s| s.contains(&at));
    let all = samples.iter().enumerate();
    all.filter(|(at, _)| !is_in(*at))
        .map(|(_, sample)| *sample)
        .collect()
}

/// The stretches of `len` samples worth keeping: runs of frames that aren't
/// theirs and last longer than half a second are cut out, what's left is
/// padded, and a stretch without a frame that is theirs is dropped.
pub fn kept(len: usize, theirs: &[bool]) -> Vec<Range<usize>> {
    let end_of = |i: usize| ((i + 1) * FRAME).min(len);
    let mut cuts: Vec<Range<usize>> = Vec::new();
    let mut i = 0;
    while i < theirs.len() {
        if theirs[i] {
            i += 1;
            continue;
        }
        let next = (i..theirs.len())
            .find(|j| theirs[*j])
            .unwrap_or(theirs.len());
        let run = i * FRAME..end_of(next - 1);
        if run.len() > FRAME {
            cuts.push(run);
        }
        i = next;
    }
    let mut at = 0;
    let mut spans = Vec::new();
    for cut in cuts.iter().chain(std::iter::once(&(len..len))) {
        if cut.start > at {
            spans.push(at..cut.start);
        }
        at = cut.end;
    }
    let mut padded: Vec<Range<usize>> = Vec::new();
    for span in spans {
        if !(span.start / FRAME..span.end.div_ceil(FRAME)).any(|i| theirs[i]) {
            continue;
        }
        let wider = span.start.saturating_sub(PAD)..(span.end + PAD).min(len);
        match padded.last_mut() {
            Some(prev) if wider.start <= prev.end => prev.end = wider.end,
            _ => padded.push(wider),
        }
    }
    padded
}

/// Whether an utterance may adapt the voiceprint: long enough, every frame
/// the person's, and far enough above the threshold; and still like what
/// they taught Desk.
pub fn adapts(
    samples: usize,
    every_frame_theirs: bool,
    score: f32,
    threshold: f32,
    margin: f32,
    like_enrolled: f32,
) -> bool {
    samples >= ADAPT_LEAST
        && every_frame_theirs
        && score >= threshold + margin
        && like_enrolled >= SAME_VOICE
}

/// The voiceprint's centroid pulled towards what was heard since: `adapted`
/// weighs up to [`ADAPT_PULL`] of the enrolled one, by how many there are.
pub fn adapted_centroid(enrolled: &Embedding, adapted: &[Embedding]) -> Embedding {
    let Some(heard) = Embedding::centroid(adapted) else {
        return enrolled.clone();
    };
    let pull = ADAPT_PULL * adapted.len().min(ADAPT_CAP) as f32 / ADAPT_CAP as f32;
    let values = enrolled
        .values()
        .iter()
        .zip(heard.values())
        .map(|(e, h)| e + pull * h)
        .collect();
    Embedding::new(values).unwrap_or_else(|| enrolled.clone())
}

/// Whether adaptation has moved the voiceprint's centroid from `calibrated`
/// to `now` far enough that the room should be measured again.
pub fn drifted(calibrated: &Embedding, now: &Embedding) -> bool {
    calibrated.cosine(now) < DRIFT_BOUND
}

/// Whether target-speaker extraction is running over the speech going on.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Running {
    Idle,
    Speaking,
    /// Until this point in the audio, in case speech resumes.
    Tail(u64),
}

/// Whether there is speech in a sound.
pub type HasSpeech = Box<dyn Fn(&[f32]) -> bool + Send>;

struct Extraction {
    extractor: Extractor,
    running: Running,
    told: bool,
    /// Set, what it hasn't made is told to be missing, not taken as it was
    /// heard, and this is asked what is around it.
    has_speech: Option<HasSpeech>,
}

impl Extraction {
    fn is_needed(&self) -> bool {
        self.has_speech.is_some()
    }
}

pub struct Personal {
    speakers: Box<dyn Speakers>,
    enrolled: Embedding,
    cohort: Vec<Embedding>,
    scorer: Scorer,
    thresholds: Thresholds,
    heard: Recent,
    /// Scores of whole windows on the half-second grid, by where they start.
    windows: BTreeMap<u64, Option<f32>>,
    /// Where the next window to score as the speech goes on starts.
    next: Option<u64>,
    /// Where the last stretch verified as the person's began and ended.
    last_theirs: Option<Range<u64>>,
    adapted: Vec<Embedding>,
    extraction: Option<Extraction>,
}

impl Personal {
    pub fn new(
        speakers: Box<dyn Speakers>,
        centroid: Embedding,
        cohort: Vec<Embedding>,
        thresholds: Thresholds,
    ) -> Self {
        Self {
            scorer: Scorer::new(centroid.clone(), cohort.clone()),
            speakers,
            enrolled: centroid,
            cohort,
            thresholds,
            heard: Recent::new(MEMORY),
            windows: BTreeMap::new(),
            next: None,
            last_theirs: None,
            adapted: Vec::new(),
            extraction: None,
        }
    }

    /// Transcribes what `extractor` makes of the person's speech, instead of
    /// the raw audio; who is speaking is still judged on the raw audio.
    pub fn with_extractor(self, extractor: Extractor) -> Self {
        self.extracting(extractor, None)
    }

    /// [`with_extractor`](Self::with_extractor), and never the raw audio: what
    /// can't be extracted is [`Judged::Mixed`]. Where nobody else talks or sings
    /// around it, as `has_speech` tells, it is half raw: an engine's noise is
    /// easier to understand speech in than what extraction leaves of both.
    pub fn only_extracted(self, extractor: Extractor, has_speech: HasSpeech) -> Self {
        self.extracting(extractor, Some(has_speech))
    }

    fn extracting(mut self, extractor: Extractor, has_speech: Option<HasSpeech>) -> Self {
        self.extraction = Some(Extraction {
            extractor,
            running: Running::Idle,
            told: false,
            has_speech,
        });
        self
    }

    /// The audio of `w`, which is of `[from, to)`, as extraction made it, if it
    /// did.
    fn extracted(&self, from: u64, to: u64, w: &Weighed) -> Option<Vec<f32>> {
        let e = self.extraction.as_ref()?;
        let wait = if e.is_needed() { WAIT_NEEDED } else { WAIT };
        let made = e.extractor.extracted(from, to, wait)?;
        let made = w.spans.iter().flat_map(|s| made[s.clone()].to_vec());
        let around = self.around(from, to, &w.spans);
        let is_quiet = |has_speech: &HasSpeech| around.len() >= TELLING && !has_speech(&around);
        Some(if e.has_speech.as_ref().is_some_and(is_quiet) {
            made.zip(&w.audio).map(|(a, b)| (a + b) / 2.0).collect()
        } else {
            made.collect()
        })
    }

    /// What was heard just before `[from, to)`, and in it but in none of `spans`.
    pub fn around(&self, from: u64, to: u64, spans: &[Range<usize>]) -> Vec<f32> {
        let before = self.heard.slice(from.saturating_sub(BEFORE), from);
        [before, outside(&self.heard.slice(from, to), spans)].concat()
    }

    fn extract_audio(&mut self, samples: &[f32]) {
        let end = self.heard.end();
        let Some(e) = self.extraction.as_mut() else {
            return;
        };
        match e.running {
            Running::Idle => {}
            Running::Speaking => e.extractor.feed(samples),
            Running::Tail(until) => {
                e.extractor.feed(samples);
                if end >= until {
                    e.extractor.end();
                    e.running = Running::Idle;
                }
            }
        }
        if e.running != Running::Idle && e.extractor.behind() {
            e.extractor.end();
            e.running = Running::Idle;
        }
    }

    fn extract_speech(&mut self, on: bool) {
        let end = self.heard.end();
        let at = end.saturating_sub(EXTRACT_LEAD);
        let before = self.heard.slice(at, end);
        let Some(e) = self.extraction.as_mut() else {
            return;
        };
        e.running = match (on, e.running) {
            (true, Running::Idle) if e.extractor.begin(at, before) => Running::Speaking,
            (true, Running::Idle) => Running::Idle,
            (true, _) => Running::Speaking,
            (false, Running::Speaking) => {
                e.extractor.flush();
                let tail = match e.is_needed() {
                    true => EXTRACT_TAIL_NEEDED,
                    false => EXTRACT_TAIL,
                };
                Running::Tail(end + tail)
            }
            (false, running) => running,
        };
    }

    /// The embeddings of utterances that adapted the voiceprint.
    pub fn adapted(&self) -> &[Embedding] {
        &self.adapted
    }

    /// How like `from` the voiceprint is now, after adapting.
    pub fn like(&self, from: &Embedding) -> f32 {
        self.scorer.centroid().cosine(from)
    }

    /// Whether adaptation has moved the voiceprint far from `calibrated`.
    pub fn drifted(&self, calibrated: &Embedding) -> bool {
        drifted(calibrated, self.scorer.centroid())
    }

    fn score(&self, samples: &[f32]) -> Option<f32> {
        self.speakers.embed(samples).map(|e| self.scorer.score(&e))
    }

    fn window_score(&mut self, range: &Range<u64>) -> Option<f32> {
        let whole =
            range.end - range.start == WINDOW as u64 && range.start.is_multiple_of(HOP as u64);
        if whole && let Some(s) = self.windows.get(&range.start) {
            return *s;
        }
        let score = self.score(&self.heard.slice(range.start, range.end));
        if whole {
            self.windows.insert(range.start, score);
        }
        score
    }

    fn adapt(&mut self, w: &Weighed, threshold: f32) {
        if !adapts(
            w.audio.len(),
            w.all_theirs,
            w.score,
            threshold,
            self.thresholds.adapt_margin,
            self.enrolled.cosine(&w.embedding),
        ) {
            return;
        }
        if self.adapted.len() == ADAPT_CAP {
            self.adapted.remove(0);
        }
        self.adapted.push(w.embedding.clone());
        self.scorer = Scorer::new(
            adapted_centroid(&self.enrolled, &self.adapted),
            self.cohort.clone(),
        );
    }

    /// `[from, to)` weighed, if it is the person's; recorded as heard if
    /// `commit`.
    fn judge(&mut self, from: u64, to: u64, lead: Option<u64>, commit: bool) -> Option<Weighed> {
        let w = self.weigh(from, to, lead, self.thresholds.frame())?;
        let threshold = self.thresholds.utterance_for(w.seconds);
        if w.score < threshold {
            return None;
        }
        if commit {
            self.last_theirs = Some(from..to);
            self.adapt(&w, threshold);
        }
        Some(w)
    }

    /// What `[from, to)` comes to, before any threshold decides it: personal
    /// VAD at `frame`, then the kept audio (with what belongs before it, if
    /// too short alone) embedded whole. `None` when none of it is theirs or
    /// it can't be embedded.
    pub fn weigh(&mut self, from: u64, to: u64, lead: Option<u64>, frame: f32) -> Option<Weighed> {
        let raw = self.heard.slice(from, to);
        if raw.is_empty() {
            return None;
        }
        let len = raw.len();
        let early = if len < SHORT {
            self.context(from, lead)
        } else {
            Vec::new()
        };
        let scored: Vec<(Range<usize>, Option<f32>)> = if early.is_empty() {
            window_ranges(from, to)
                .into_iter()
                .map(|r| {
                    let score = self.window_score(&r);
                    ((r.start - from) as usize..(r.end - from) as usize, score)
                })
                .collect()
        } else {
            vec![(
                0..len,
                self.score(&[early.as_slice(), raw.as_slice()].concat()),
            )]
        };
        let frames = theirs(len, &scored, frame);
        let of = |spans: &[Range<usize>]| -> Vec<f32> {
            spans.iter().flat_map(|s| raw[s.clone()].to_vec()).collect()
        };
        let maybe = kept(len, &frames);
        let all = of(&maybe);
        if all.is_empty() {
            return None;
        }
        let before = match (all.len() < SHORT, early.is_empty()) {
            (false, _) => Vec::new(),
            (true, false) => early,
            (true, true) => self.context(from, lead),
        };
        let whole = [before.as_slice(), all.as_slice()].concat();
        let seconds = whole.len() as f32 / SPEECH_RATE as f32;
        let embedding = self.speakers.embed(&whole)?;

        // Less than a window says no more than the one window did.
        let is_enough = |s: &Vec<Range<usize>>| s.iter().map(Range::len).sum::<usize>() >= WINDOW;
        let is_cut = self.extraction.as_ref().is_some_and(Extraction::is_needed);
        let surely = is_cut.then(|| kept(len, &surely_theirs(len, &scored, frame)));
        let (spans, audio) = match surely.filter(is_enough) {
            Some(surely) => {
                let audio = of(&surely);
                (surely, audio)
            }
            None => (maybe, all),
        };
        Some(Weighed {
            score: self.scorer.score(&embedding),
            seconds,
            all_theirs: frames.iter().all(|f| *f),
            audio,
            spans,
            embedding,
        })
    }

    /// What came before `from` that belongs with it: from `lead`, or the
    /// last stretch that was the person's, within [`CONTEXT`].
    fn context(&self, from: u64, lead: Option<u64>) -> Vec<f32> {
        lead.or(self.last_theirs.as_ref().map(|t| t.start))
            .map(|at| at.max(from.saturating_sub(CONTEXT)))
            .filter(|at| *at < from)
            .map_or_else(Vec::new, |at| self.heard.slice(at, from))
    }
}

impl Judge for Personal {
    fn hear(&mut self, samples: &[f32]) {
        self.heard.push(samples);
        self.extract_audio(samples);
        let Some(mut at) = self.next else { return };
        while at + WINDOW as u64 <= self.heard.end() {
            let score = self.score(&self.heard.slice(at, at + WINDOW as u64));
            self.windows.insert(at, score);
            at += HOP as u64;
        }
        self.next = Some(at);
        let oldest = self.heard.end().saturating_sub(MEMORY as u64);
        self.windows = self.windows.split_off(&oldest);
    }

    fn speaking(&mut self, on: bool) {
        self.extract_speech(on);
        self.next = on.then(|| {
            self.heard
                .end()
                .saturating_sub(RATE)
                .next_multiple_of(HOP as u64)
        });
    }

    fn verify(&mut self, from: u64, to: u64, lead: Option<u64>, commit: bool) -> Judged {
        let Some(w) = self.judge(from, to, lead, commit) else {
            return Judged::Someone;
        };
        let extracted = commit.then(|| self.extracted(from, to, &w)).flatten();
        let began = from + w.spans.first().map_or(0, |first| first.start as u64);
        let you = |audio| Judged::You { audio, from: began };
        match (extracted, &self.extraction) {
            _ if !commit => you(w.audio),
            (Some(audio), _) => you(audio),
            (None, Some(e)) if e.is_needed() => Judged::Mixed {
                behind: e.extractor.behind(),
            },
            (None, _) => you(w.audio),
        }
    }

    fn heard_you(&self, since: u64) -> Option<u64> {
        let theirs = |score: &Option<f32>| score.is_some_and(|s| s >= self.thresholds.frame());
        let mut scored = self.windows.range(since..).rev();
        scored
            .find(|(_, score)| theirs(score))
            .map(|(at, _)| at + WINDOW as u64)
    }

    fn retune(&mut self, thresholds: Thresholds) {
        // Every stretch is weighed anew: windows keep their scores.
        self.thresholds = thresholds;
    }

    fn admits(&mut self, from: u64, to: u64, lead: Option<u64>) -> bool {
        self.judge(from, to, lead, true).is_some()
    }

    fn notice(&mut self) -> Option<String> {
        let e = self.extraction.as_mut().filter(|e| !e.is_needed())?;
        (e.extractor.has_given_up() && !std::mem::replace(&mut e.told, true)).then(|| {
            "Only my voice couldn't keep up with separating voices, so it is listening without for now."
                .to_string()
        })
    }
}

#[cfg(test)]
#[allow(clippy::single_range_in_vec_init)]
mod tests {
    use super::*;
    use crate::voiceprint::tests::ByLevel;

    const SECOND: usize = SPEECH_RATE as usize;

    fn half(i: usize) -> usize {
        i * FRAME
    }

    #[test]
    fn a_stretch_is_judged_in_its_ends_and_every_window_between() {
        assert_eq!(window_ranges(100, 100 + 8_000), [100..8_100]);
        assert_eq!(window_ranges(0, 24_000), [0..24_000]);
        let from = 1_000;
        let to = from + 4 * SECOND as u64;
        let all = window_ranges(from, to);
        assert_eq!(all.first(), Some(&(from..from + WINDOW as u64)));
        assert_eq!(all.last(), Some(&(to - WINDOW as u64..to)));
        assert!(all.iter().all(|r| r.end - r.start == WINDOW as u64));
        assert!(
            all.iter()
                .filter(|r| r.start != from && r.end != to)
                .all(|r| r.start % HOP as u64 == 0)
        );
        assert!(all.windows(2).all(|w| w[0].start < w[1].start));
        let mut covered = vec![false; 4 * SECOND];
        all.iter()
            .for_each(|r| (r.start..r.end).for_each(|i| covered[(i - from) as usize] = true));
        assert!(covered.iter().all(|c| *c));
    }

    #[test]
    fn a_frame_is_theirs_when_a_window_over_it_scores_enough() {
        let len = 4 * SECOND;
        let windows = vec![
            (0..WINDOW, Some(2.0)),
            (half(2)..half(2) + WINDOW, Some(0.1)),
            (half(5)..len, None),
        ];
        let mine = theirs(len, &windows, 1.0);
        assert_eq!(mine.len(), 8);
        assert_eq!(mine, [true, true, true, false, false, false, false, false]);
    }

    #[test]
    fn a_frame_is_surely_theirs_when_most_windows_over_it_score_enough() {
        let len = 6 * SECOND;
        let windows = |theirs: Range<usize>| -> Vec<_> {
            (0..=9)
                .map(|i| {
                    (
                        half(i)..half(i) + WINDOW,
                        Some(if theirs.contains(&i) { 2.0 } else { 0.1 }),
                    )
                })
                .collect()
        };
        let runs = |frames: Vec<bool>| -> Vec<usize> {
            (0..frames.len()).filter(|i| frames[*i]).collect()
        };
        let some = windows(2..6);
        assert_eq!(runs(theirs(len, &some, 1.0)), [2, 3, 4, 5, 6, 7]);
        assert_eq!(runs(surely_theirs(len, &some, 1.0)), [3, 4, 5, 6]);
        let one = windows(4..5);
        assert!(runs(surely_theirs(len, &one, 1.0)).is_empty());
        let all = windows(0..10);
        assert_eq!(runs(surely_theirs(len, &all, 1.0)).len(), 12);
        assert_eq!(surely_theirs(FRAME, &[(0..FRAME, Some(2.0))], 1.0), [true]);
        assert_eq!(surely_theirs(FRAME, &[(0..FRAME, None)], 1.0), [false]);
    }

    #[test]
    fn what_isnt_theirs_is_cut_when_longer_than_half_a_second_and_the_rest_padded() {
        let len = 8 * FRAME;
        let spans = kept(len, &[true, true, false, false, true, true, false, true]);
        assert_eq!(spans, [0..half(2) + PAD, half(4) - PAD..len]);
        let one_frame = kept(len, &[true, true, false, true, true, true, true, true]);
        assert_eq!(one_frame, [0..len], "half a second of someone else stays");
        assert!(kept(len, &[false; 8]).is_empty());
        assert!(kept(0, &[]).is_empty());
        let lead = kept(len, &[false, false, true, true, true, true, true, true]);
        assert_eq!(lead, [half(2) - PAD..len]);
        let partial = kept(FRAME + 100, &[false, true]);
        assert_eq!(partial, [0..FRAME + 100]);
    }

    #[test]
    fn a_stretch_with_nothing_theirs_has_nothing_kept_even_if_short_runs_remain() {
        assert!(kept(2 * FRAME, &[false, false]).is_empty());
        assert!(kept(FRAME, &[false]).is_empty());
    }

    #[test]
    fn utterances_are_bucketed_by_kept_speech() {
        assert_eq!(
            [0.2, 0.99, 1.0, 1.9, 2.0, 3.9, 4.0, 9.0].map(bucket),
            [0, 0, 1, 1, 2, 2, 3, 3]
        );
        let t = Thresholds {
            utterance: [1.0, 2.0, 3.0, 4.0],
            frame_margin: 0.5,
            adapt_margin: 1.0,
        };
        assert_eq!((t.utterance_for(0.5), t.utterance_for(5.0)), (1.0, 4.0));
        assert_eq!(t.frame(), 1.5);
    }

    #[test]
    fn only_a_long_clear_utterance_like_the_person_adapts_the_voiceprint() {
        let long = 3 * SECOND;
        assert!(adapts(long, true, 3.0, 1.0, 1.0, 0.9));
        assert!(!adapts(SECOND, true, 3.0, 1.0, 1.0, 0.9));
        assert!(!adapts(long, false, 3.0, 1.0, 1.0, 0.9));
        assert!(!adapts(long, true, 1.5, 1.0, 1.0, 0.9));
        assert!(!adapts(long, true, 3.0, 1.0, 1.0, SAME_VOICE - 0.01));
    }

    #[test]
    fn adapted_embeddings_pull_the_centroid_less_than_the_enrolled_voice() {
        let enrolled = Embedding::new(vec![1.0, 0.0]).unwrap();
        let heard = Embedding::new(vec![0.0, 1.0]).unwrap();
        assert_eq!(adapted_centroid(&enrolled, &[]), enrolled);
        let few = adapted_centroid(&enrolled, std::slice::from_ref(&heard));
        let many = adapted_centroid(&enrolled, &vec![heard.clone(); 100]);
        assert!(few.cosine(&enrolled) > many.cosine(&enrolled));
        assert!(!drifted(&enrolled, &enrolled));
        assert!(drifted(&enrolled, &heard));
        assert!(
            many.cosine(&enrolled) > many.cosine(&heard),
            "never past the enrolled"
        );
    }

    /// The person is a voice at level 0.0 and others elsewhere; a stretch is
    /// scored by its mean, so a window of anyone else sits well away.
    fn personal() -> Personal {
        let enrolled = ByLevel.embed(&[0.0]).unwrap();
        Personal::new(
            Box::new(ByLevel),
            enrolled,
            Vec::new(),
            Thresholds {
                utterance: [0.9; 4],
                frame_margin: 0.0,
                adapt_margin: 0.05,
            },
        )
    }

    fn needing_extraction() -> Personal {
        personal().only_extracted(Extractor::start(Box::new(Marks)), Box::new(|_| true))
    }

    fn feed(p: &mut Personal, level: f32, seconds: f32) {
        p.hear(&vec![level; (seconds * SECOND as f32) as usize]);
    }

    #[test]
    fn the_person_is_heard_and_someone_else_is_not() {
        let mut me = personal();
        feed(&mut me, 0.0, 3.0);
        assert!(
            matches!(me.verify(0, 3 * SECOND as u64, None, true), Judged::You { audio, .. } if audio.len() == 3 * SECOND)
        );
        let mut other = personal();
        feed(&mut other, 0.8, 3.0);
        assert_eq!(
            other.verify(0, 3 * SECOND as u64, None, true),
            Judged::Someone
        );
        assert_eq!(other.verify(5, 5, None, true), Judged::Someone);
    }

    #[test]
    fn others_around_the_person_are_cut_and_still_count_against_them() {
        let mut p = needing_extraction();
        for (level, seconds) in [(0.8, 4.0), (0.0, 2.0), (0.8, 4.0)] {
            feed(&mut p, level, seconds);
        }
        let w = p.weigh(0, 10 * SECOND as u64, None, 0.9).unwrap();
        assert_eq!(w.spans, [half(8) - PAD..half(12) + PAD]);
        assert_eq!(w.audio.len(), w.spans[0].len());
        let all = (half(7) - PAD) as u64..(half(13) + PAD) as u64;
        assert_eq!(w.seconds, (all.end - all.start) as f32 / SPEECH_RATE as f32);
        let all = p.heard.slice(all.start, all.end);
        assert_eq!(p.score(&all), Some(w.score));
    }

    #[test]
    fn all_that_may_be_theirs_is_heard_where_it_is_heard_raw_too() {
        let without = personal();
        let with = personal().with_extractor(Extractor::start(Box::new(Marks)));
        for mut p in [without, with] {
            for (level, seconds) in [(0.8, 4.0), (0.0, 2.0), (0.8, 4.0)] {
                feed(&mut p, level, seconds);
            }
            let w = p.weigh(0, 10 * SECOND as u64, None, 0.9).unwrap();
            assert_eq!(w.spans, [half(7) - PAD..half(13) + PAD]);
            assert_eq!(w.seconds, w.audio.len() as f32 / SPEECH_RATE as f32);
        }
    }

    /// What the person said is known to have begun when they did, however long
    /// others talked before and after.
    #[test]
    fn where_the_persons_part_began_is_told() {
        let mut p = needing_extraction();
        for (level, seconds) in [(0.8, 3.0), (0.0, 2.0), (0.8, 6.0)] {
            feed(&mut p, level, seconds);
        }
        let to = 11 * SECOND as u64;
        let Judged::You { from, .. } = p.verify(0, to, None, false) else {
            panic!("not the person's");
        };
        assert_eq!(from, (half(6) - PAD) as u64);
        let part = 2 * SECOND as u64;
        assert!(matches!(
            p.verify(part, to, None, false),
            Judged::You { from: same, .. } if same == from
        ));
    }

    /// One window like the person's at an edge, which nothing else is over, is
    /// no surer than it was: all that may be theirs is kept.
    #[test]
    fn less_than_a_window_that_is_surely_theirs_decides_nothing() {
        let mut p = needing_extraction();
        for (level, seconds) in [(0.0, 1.0), (0.8, 5.0)] {
            feed(&mut p, level, seconds);
        }
        let w = p.weigh(0, 6 * SECOND as u64, None, 0.95).unwrap();
        assert_eq!(w.spans, [0..half(3) + PAD]);
        assert_eq!(w.seconds, 1.7);
    }

    #[test]
    fn someone_talking_over_the_start_is_cut_and_the_person_kept() {
        let mut p = personal();
        feed(&mut p, 0.8, 2.0);
        feed(&mut p, 0.0, 4.0);
        let Judged::You { audio, .. } = p.verify(0, 6 * SECOND as u64, None, true) else {
            panic!("the person talking after someone else is heard");
        };
        assert!(audio.len() < 5 * SECOND && audio.len() > 3 * SECOND);
        assert!(audio.iter().rev().take(3 * SECOND).all(|s| *s == 0.0));
    }

    /// Makes everything it is given 9.0, as far as it can be told apart.
    struct Marks;
    impl crate::extract::Denoiser for Marks {
        fn run(&mut self, samples: &[f32]) -> Vec<f32> {
            vec![9.0; samples.len()]
        }
        fn reset(&mut self) {}
    }

    #[test]
    fn what_is_transcribed_is_what_extraction_made_of_the_speech_the_person_was_judged_on() {
        let mut p = personal().with_extractor(Extractor::start(Box::new(Marks)));
        p.speaking(true);
        (0..30).for_each(|_| {
            feed(&mut p, 0.0, 0.1);
            std::thread::sleep(std::time::Duration::from_millis(5));
        });
        p.speaking(false);
        let Judged::You { audio, .. } = p.verify(0, 3 * SECOND as u64, None, true) else {
            panic!("the person is heard");
        };
        assert_eq!(audio.len(), 3 * SECOND);
        let nines = audio.iter().filter(|s| **s == 9.0).count();
        assert_eq!(nines, audio.len(), "extracted, not raw");
        assert_eq!(p.notice(), None);
    }

    /// The person for two seconds with `before` of something else ahead of
    /// them, as extraction of it all as 9.0 makes it.
    fn beside(before: f32, has_speech: bool) -> Vec<f32> {
        let extractor = Extractor::start(Box::new(Marks));
        let mut p = personal().only_extracted(extractor, Box::new(move |_| has_speech));
        feed(&mut p, 0.8, before);
        let Judged::You { audio, .. } = says(&mut p, 0.0) else {
            panic!("the person is heard");
        };
        audio
    }

    #[test]
    fn they_are_heard_half_raw_only_where_enough_around_them_has_no_speech() {
        let extracted = |audio: Vec<f32>| audio.iter().all(|s| *s == 9.0);
        assert!(extracted(beside(3.0, true)), "someone else talks");
        assert!(extracted(beside(0.5, false)), "too little to tell");
        let half_raw = beside(3.0, false);
        assert!(half_raw.iter().all(|s| *s == 4.5));
    }

    #[test]
    fn what_is_outside_is_all_that_is_in_no_span() {
        let samples = [0.0, 1.0, 2.0, 3.0, 4.0];
        assert_eq!(outside(&samples, &[1..2, 3..4]), [0.0, 2.0, 4.0]);
        assert!(outside(&samples, &[0..5]).is_empty());
    }

    #[test]
    fn what_must_be_extracted_and_wasnt_is_never_taken_as_it_was_heard() {
        let mut p = needing_extraction();
        assert!(marked(says(&mut p, 0.0)));
        feed(&mut p, 0.0, 2.0);
        let end = p.heard.end();
        let unseparated = p.verify(end - SECOND as u64, end, None, true);
        assert_eq!(unseparated, Judged::Mixed { behind: false });

        p.speaking(true);
        feed(&mut p, 0.0, 11.0);
        let end = p.heard.end();
        let behind = p.verify(end - 3 * SECOND as u64, end, None, true);
        assert_eq!(behind, Judged::Mixed { behind: true });
        assert_eq!(p.notice(), None, "it isn't listening without");
        feed(&mut p, 0.8, 3.0);
        let end = p.heard.end();
        let someone = p.verify(end - 3 * SECOND as u64, end, None, true);
        assert_eq!(someone, Judged::Someone);
    }

    /// `pause` seconds, of which the voice model waits 0.3 to say that speech is
    /// over, in what they say.
    fn says_with(pause: f32) -> Judged {
        let mut p = needing_extraction();
        let mut goes = |on: bool, seconds: f32| {
            p.speaking(on);
            for _ in 0..(seconds * 10.0).round() as usize {
                feed(&mut p, 0.0, 0.1);
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
        };
        let is_known_after = ONSET_LATE as f32 / SPEECH_RATE as f32;
        goes(true, 2.3);
        goes(false, pause - 0.3 + is_known_after);
        goes(true, 2.0);
        p.speaking(false);
        p.verify(0, p.heard.end(), None, true)
    }

    #[test]
    fn a_sentence_with_as_long_a_pause_in_it_as_a_turn_has_is_extracted_whole() {
        for pause in [0.5, 1.1, 1.2] {
            assert!(marked(says_with(pause)), "{pause} s");
        }
    }

    #[test]
    fn where_the_person_last_talked_is_known_while_someone_else_goes_on() {
        let mut p = personal();
        p.speaking(true);
        feed(&mut p, 0.8, 3.0);
        assert_eq!(p.heard_you(0), None);
        feed(&mut p, 0.0, 3.0);
        assert_eq!(p.heard_you(0), Some(6 * SECOND as u64));
        feed(&mut p, 0.8, 5.0);
        let ended = p.heard_you(0).unwrap();
        assert!((6 * SECOND as u64..7 * SECOND as u64).contains(&ended));
        assert_eq!(p.heard_you(ended), None);
    }

    #[test]
    fn it_judges_at_the_thresholds_it_was_last_given() {
        let mut p = personal();
        feed(&mut p, 0.3, 3.0);
        let to = 3 * SECOND as u64;
        assert!(matches!(p.verify(0, to, None, false), Judged::You { .. }));
        p.retune(Thresholds {
            utterance: [0.99; 4],
            ..p.thresholds
        });
        assert_eq!(p.verify(0, to, None, false), Judged::Someone);
    }

    #[test]
    fn speech_extraction_never_ran_over_is_transcribed_as_it_was_heard() {
        let mut p = personal().with_extractor(Extractor::start(Box::new(Marks)));
        feed(&mut p, 0.0, 3.0);
        let Judged::You { audio, .. } = p.verify(0, 3 * SECOND as u64, None, true) else {
            panic!("the person is heard");
        };
        assert!(audio.iter().all(|s| *s == 0.0));
    }

    #[test]
    fn falling_behind_is_said_once_and_listening_goes_on_without_extraction() {
        struct Slow;
        impl crate::extract::Denoiser for Slow {
            fn run(&mut self, _: &[f32]) -> Vec<f32> {
                Vec::new()
            }
            fn reset(&mut self) {}
            fn timed_run(&mut self, _: &[f32]) -> (Vec<f32>, std::time::Duration) {
                (Vec::new(), std::time::Duration::from_secs(5))
            }
        }
        let mut p = personal().with_extractor(Extractor::start(Box::new(Slow)));
        p.speaking(true);
        feed(&mut p, 0.0, 3.0);
        let told = (0..500).any(|_| {
            std::thread::sleep(std::time::Duration::from_millis(10));
            p.notice().is_some()
        });
        assert!(told);
        assert_eq!(p.notice(), None, "once");
        p.speaking(false);
        let Judged::You { audio, .. } = p.verify(0, 3 * SECOND as u64, None, true) else {
            panic!("the person is heard");
        };
        assert!(audio.iter().all(|s| *s == 0.0), "raw");
    }

    /// Speech of `level`, two seconds long, begun in the tail of what came
    /// before if it is still going, and what it is judged to be.
    fn says(p: &mut Personal, level: f32) -> Judged {
        let from = p.heard.end();
        p.speaking(true);
        for _ in 0..20 {
            feed(p, level, 0.1);
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        p.speaking(false);
        p.verify(from, p.heard.end(), None, true)
    }

    fn marked(judged: Judged) -> bool {
        let Judged::You { audio, .. } = judged else {
            panic!("the person is heard");
        };
        audio.iter().all(|s| *s == 9.0)
    }

    #[test]
    fn extraction_that_gave_up_starts_again_later_and_is_told_of_once() {
        let mut p = personal().with_extractor(Extractor::start(Box::new(Marks)));
        for round in 0..2 {
            p.speaking(true);
            feed(&mut p, 0.0, 11.0);
            assert_eq!(p.notice().is_some(), round == 0, "told the first time");
            assert_eq!(p.notice(), None);
            p.speaking(false);
            assert!(!marked(says(&mut p, 0.0)), "raw while it waits");
            assert_eq!(says(&mut p, 0.8), Judged::Someone);
            feed(&mut p, 0.0, 30.0 * f32::from(1u8 << round));
            assert!(marked(says(&mut p, 0.0)), "extracted again, round {round}");
            assert_eq!(says(&mut p, 0.8), Judged::Someone);
            assert_eq!(p.notice(), None);
            feed(&mut p, 0.0, 2.0);
        }
    }

    #[test]
    fn the_end_of_speech_has_what_is_gathered_run() {
        struct Counting(std::sync::Arc<std::sync::atomic::AtomicUsize>);
        impl crate::extract::Denoiser for Counting {
            fn run(&mut self, samples: &[f32]) -> Vec<f32> {
                self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                samples.to_vec()
            }
            fn reset(&mut self) {}
        }
        let calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let mut p = personal().with_extractor(Extractor::start(Box::new(Counting(calls.clone()))));
        p.speaking(true);
        feed(&mut p, 0.0, 0.05);
        p.speaking(false);
        let run = (0..500).any(|_| {
            std::thread::sleep(std::time::Duration::from_millis(5));
            calls.load(std::sync::atomic::Ordering::SeqCst) == 1
        });
        assert!(run);
    }

    #[test]
    fn admitting_speech_waits_for_no_extraction() {
        struct Held(std::sync::mpsc::Receiver<()>);
        impl crate::extract::Denoiser for Held {
            fn run(&mut self, samples: &[f32]) -> Vec<f32> {
                let _ = self.0.recv_timeout(std::time::Duration::from_secs(5));
                samples.to_vec()
            }
            fn reset(&mut self) {}
        }
        let (release, held) = std::sync::mpsc::channel();
        let mut p = personal().with_extractor(Extractor::start(Box::new(Held(held))));
        p.speaking(true);
        feed(&mut p, 0.0, 3.0);
        let asked = std::time::Instant::now();
        assert!(p.admits(0, 3 * SECOND as u64, None));
        assert!(asked.elapsed() < crate::extract::WAIT);
        assert_eq!(p.adapted().len(), 1, "heard all the same");
        drop(release);
    }

    #[test]
    fn windows_scored_while_speech_goes_on_are_reused_at_its_end() {
        struct Counting(std::sync::Arc<std::sync::atomic::AtomicUsize>);
        impl Speakers for Counting {
            fn model(&self) -> &str {
                "counting"
            }
            fn embed(&self, samples: &[f32]) -> Option<Embedding> {
                self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                ByLevel.embed(samples)
            }
        }
        let count = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let enrolled = ByLevel.embed(&[0.0]).unwrap();
        let mut p = Personal::new(
            Box::new(Counting(count.clone())),
            enrolled,
            Vec::new(),
            personal().thresholds,
        );
        p.speaking(true);
        (0..40).for_each(|_| feed(&mut p, 0.0, 0.25));
        let during = count.load(std::sync::atomic::Ordering::SeqCst);
        assert!(during >= 14, "{during} windows embedded as it went on");
        p.speaking(false);
        assert!(matches!(
            p.verify(0, 10 * SECOND as u64, None, true),
            Judged::You { .. }
        ));
        let at_end = count.load(std::sync::atomic::Ordering::SeqCst) - during;
        assert!(
            at_end <= 4,
            "{at_end} left for the end: its ends and the whole"
        );
    }

    #[test]
    fn a_word_too_short_to_verify_is_verified_with_what_came_before_it() {
        let word = 6_400;
        let mut after_them = personal();
        feed(&mut after_them, 0.0, 2.0);
        assert!(matches!(
            after_them.verify(0, 2 * SECOND as u64, None, true),
            Judged::You { .. }
        ));
        feed(&mut after_them, 0.5, 0.4);
        let at = 2 * SECOND as u64;
        assert!(matches!(
            after_them.verify(at, at + word, None, true),
            Judged::You { audio, .. } if audio.len() == word as usize
        ));
        let mut alone = personal();
        feed(&mut alone, 0.0, 2.0);
        feed(&mut alone, 0.5, 0.4);
        assert_eq!(alone.verify(at, at + word, None, true), Judged::Someone);
        let mut named = personal();
        feed(&mut named, 0.0, 1.0);
        feed(&mut named, 0.5, 0.4);
        let at = SECOND as u64;
        assert!(matches!(
            named.verify(at, at + word, Some(0), true),
            Judged::You { .. }
        ));
        assert_eq!(named.verify(at, at + word, None, true), Judged::Someone);
    }

    #[test]
    fn what_the_model_cant_embed_is_someone_else_not_the_person() {
        struct Deaf;
        impl Speakers for Deaf {
            fn model(&self) -> &str {
                "deaf"
            }
            fn embed(&self, _: &[f32]) -> Option<Embedding> {
                None
            }
        }
        let mut p = Personal::new(
            Box::new(Deaf),
            ByLevel.embed(&[0.0]).unwrap(),
            Vec::new(),
            personal().thresholds,
        );
        feed(&mut p, 0.0, 2.0);
        assert_eq!(p.verify(0, 2 * SECOND as u64, None, true), Judged::Someone);
    }

    #[test]
    fn a_long_clear_utterance_adapts_the_voiceprint_and_looking_does_not() {
        let mut p = personal();
        feed(&mut p, 0.0, 3.0);
        p.verify(0, 3 * SECOND as u64, None, false);
        assert!(p.adapted().is_empty());
        p.verify(0, 3 * SECOND as u64, None, true);
        assert_eq!(p.adapted().len(), 1);
        for _ in 0..ADAPT_CAP + 5 {
            p.verify(0, 3 * SECOND as u64, None, true);
        }
        assert_eq!(p.adapted().len(), ADAPT_CAP);
        assert!(p.like(&ByLevel.embed(&[0.0]).unwrap()) > 0.99);
    }
}
