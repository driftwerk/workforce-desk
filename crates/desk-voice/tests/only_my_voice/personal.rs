//! Phase 2, measured: personal VAD and end-of-utterance verification, through
//! the real `Personal`, on segments of the person alone, of someone else
//! alone, and of the two together. The speakers are split in the halves
//! phase 1 uses: one chooses the thresholds and the other is reported.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::ops::Range;

use desk_voice::mix::mixed;
use desk_voice::personal::{BUCKET_ENDS, Judge, Personal, Thresholds, adapts, bucket};

use super::*;

const BUCKETS: usize = BUCKET_ENDS.len() + 1;
/// The frame thresholds tried, in AS-norm score units.
const FRAMES: [f32; 8] = [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 4.0, 5.0];
/// The margins above its threshold an utterance may adapt the voiceprint at.
const ADAPT_MARGINS: [f32; 6] = [0.0, 0.5, 1.0, 1.5, 2.0, 3.0];
/// The lengths and trials per speaker the frame threshold is chosen on.
const SWEEP_LENGTHS: [f32; 2] = [1.5, 3.0];
const SWEEP_TRIALS: (usize, usize) = (8, 12);
/// What a segment with nothing the person's in it scores.
const NO_SCORE: f32 = -100.0;
const MIXES: usize = 6;
const GAP: usize = SPEECH_RATE as usize * 3 / 10;

struct Segment {
    target: bool,
    bucket: usize,
    condition: String,
    score: f32,
    /// How much of the segment was kept.
    recall: f32,
    all_theirs: bool,
    like: f32,
    samples: usize,
}

fn personal(corpus: &Corpus, enrolled: &Enrolled, cohort: &[Embedding], t: Thresholds) -> Personal {
    Personal::new(
        Box::new(Embedder::with(&corpus.embeddings, &SPEAKER).unwrap()),
        enrolled.print.centroid(),
        cohort.to_vec(),
        t,
    )
}

fn stub() -> Thresholds {
    Thresholds {
        utterance: [0.0; BUCKETS],
        frame_margin: 0.0,
        adapt_margin: 0.0,
    }
}

/// Every trial of `half` through `Personal`, one after another, with
/// personal VAD at `frame`.
fn measure(
    corpus: &Corpus,
    half: &Half,
    cohort: &[Embedding],
    frame: f32,
    (lengths, conditions): (&[f32], &[Condition]),
    trials: (usize, usize),
) -> Vec<Segment> {
    parallel(
        &corpus.embeddings,
        &SPEAKER,
        &half.group,
        |_, index, enrolled| {
            let mut p = personal(corpus, enrolled, cohort, stub());
            let centroid = enrolled.print.centroid();
            let mut clock = 0u64;
            let mut all = Vec::new();
            heard_trials(
                index,
                half,
                &corpus.rooms,
                lengths,
                conditions,
                trials,
                &mut |audio, length, condition, target| {
                    let quiet = vec![0.0; SPEECH_RATE as usize / 2];
                    p.hear(&quiet);
                    p.hear(audio);
                    clock += (quiet.len() + audio.len()) as u64;
                    let from = clock - audio.len() as u64;
                    let weighed = p.weigh(from, clock, None, frame);
                    all.push(Segment {
                        target,
                        bucket: weighed
                            .as_ref()
                            .map_or(bucket(length), |w| bucket(w.seconds)),
                        condition: condition.name(),
                        score: weighed.as_ref().map_or(NO_SCORE, |w| w.score),
                        recall: weighed
                            .as_ref()
                            .map_or(0.0, |w| w.audio.len() as f32 / audio.len() as f32),
                        all_theirs: weighed.as_ref().is_some_and(|w| w.all_theirs),
                        like: weighed
                            .as_ref()
                            .map_or(0.0, |w| centroid.cosine(&w.embedding)),
                        samples: weighed.as_ref().map_or(0, |w| w.audio.len()),
                    });
                },
            );
            all
        },
    )
    .into_iter()
    .flatten()
    .collect()
}

fn by_bucket(segments: &[Segment]) -> [Scores; BUCKETS] {
    let mut scores: [Scores; BUCKETS] = Default::default();
    for s in segments {
        let b = &mut scores[s.bucket];
        if s.target {
            b.target.push(s.score);
        } else {
            b.impostor.push(s.score);
        }
    }
    scores
}

/// The errors of the best threshold for each bucket, summed.
fn cost(segments: &[Segment]) -> f64 {
    by_bucket(segments)
        .iter()
        .filter(|s| !s.target.is_empty() && !s.impostor.is_empty())
        .map(|s| s.at(s.best_threshold()).worst())
        .sum()
}

fn thresholds_of(segments: &[Segment]) -> [f32; BUCKETS] {
    let scores = by_bucket(segments);
    std::array::from_fn(|b| scores[b].best_threshold())
}

/// How often `segments` that are the person's (`target`) or aren't are taken
/// for the other at `thresholds`.
fn rate_at(thresholds: &Thresholds, segments: &[&Segment], target: bool) -> Rate {
    let scored: Vec<&&Segment> = segments.iter().filter(|s| s.target == target).collect();
    let errors = scored
        .iter()
        .filter(|s| (s.score >= thresholds.utterance[s.bucket]) != target)
        .count();
    Rate::of(errors, scored.len())
}

fn recall_of(segments: &[&Segment]) -> String {
    let mut r: Vec<f32> = segments.iter().map(|s| s.recall).collect();
    r.sort_by(f32::total_cmp);
    let mean = r.iter().sum::<f32>() / r.len().max(1) as f32;
    let p5 = r.get(r.len() / 20).copied().unwrap_or(0.0);
    format!("{:.1}% (5th percentile {:.1}%)", 100.0 * mean, 100.0 * p5)
}

/// How a mix of two people is heard: whether it is the person, how much of
/// their words are kept, and how much of the other's.
struct Mixed {
    name: &'static str,
    heard: Rate,
    kept_of_person: f32,
    kept_of_other: f32,
}

#[test]
#[ignore = "downloads the corpus and models; run by hand with DESK_VOICE_EVAL"]
fn personal_is_measured() {
    let corpus = load_corpus();
    let started = Instant::now();
    let (enrolled, readings) = corpus.enrolled(&SPEAKER);
    let halves = halves(&enrolled, &corpus.outsiders);
    assert_apart(&halves);
    let [tune, report] = &halves;
    let cohort_speakers = corpus::speakers(&corpus.home, &DEV_CLEAN, COHORT_RECORDINGS);
    assert_unheard(&corpus, &[&cohort_speakers]);
    let cohort: Vec<Embedding> = parallel(
        &corpus.embeddings,
        &SPEAKER,
        &cohort_recordings(
            &corpus,
            &cohort_speakers,
            9_000_000,
            &NORM_LENGTHS,
            &Condition::REPORTED,
        ),
        |e, _, r| e.embed(&r.audio),
    )
    .into_iter()
    .flatten()
    .collect();

    let swept: Vec<(f32, f64)> = FRAMES
        .iter()
        .map(|&frame| {
            let segments = measure(
                &corpus,
                tune,
                &cohort,
                frame,
                (&SWEEP_LENGTHS, &Condition::REPORTED),
                SWEEP_TRIALS,
            );
            (frame, cost(&segments))
        })
        .collect();
    let frame = swept
        .iter()
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(f, _)| *f)
        .unwrap();
    let chosen = measure(
        &corpus,
        tune,
        &cohort,
        frame,
        (&LENGTHS, &Condition::REPORTED),
        (OWN_TRIALS, usize::MAX),
    );
    let utterance = thresholds_of(&chosen);
    let adapt_margin = ADAPT_MARGINS
        .into_iter()
        .find(|m| {
            !chosen.iter().any(|s| {
                !s.target
                    && adapts(
                        s.samples,
                        s.all_theirs,
                        s.score,
                        utterance[s.bucket],
                        *m,
                        s.like,
                    )
            })
        })
        .unwrap_or(*ADAPT_MARGINS.last().unwrap());
    let thresholds = Thresholds {
        utterance,
        frame_margin: utterance[1] - frame,
        adapt_margin,
    };

    let reported = measure(
        &corpus,
        report,
        &cohort,
        frame,
        (&LENGTHS, &Condition::REPORTED),
        (OWN_TRIALS, usize::MAX),
    );
    let mut out = String::new();
    writeln!(
        out,
        "## Only my voice: personal VAD and verification, measured\n"
    )
    .unwrap();
    writeln!(
        out,
        "Model `{}`, AS-norm over {} cohort recordings. {} of {} speakers enrolled ({} readings, {} read again). \
         {} choose the thresholds and {} are reported, each against the other people of its own half. \
         Segments are one utterance cropped to {LENGTHS:?} s and heard in nine conditions, through the real \
         `Personal`: window scores, personal VAD, then the kept audio verified whole. Buckets are by kept \
         speech: <1 s, 1–2 s, 2–4 s, ≥4 s. Pooled counts carry no bound (one utterance is heard at several \
         lengths and in every condition).\n",
        SPEAKER.id,
        cohort.len(),
        enrolled.len(),
        corpus.speakers.len(),
        readings.read,
        readings.refused.len(),
        tune.group.len(),
        report.group.len(),
    )
    .unwrap();
    writeln!(
        out,
        "Frame threshold, by total errors at each bucket's best threshold on the sweep:\n"
    )
    .unwrap();
    writeln!(
        out,
        "| Frame threshold | Summed worst error over the buckets |\n|---|---|"
    )
    .unwrap();
    for (f, c) in &swept {
        writeln!(
            out,
            "| {f}{} | {c:.3} |",
            if *f == frame { " (chosen)" } else { "" }
        )
        .unwrap();
    }
    writeln!(
        out,
        "\nChosen on the tune half: utterance thresholds {utterance:?} (1 s, 2 s, 4 s buckets), frame threshold {frame}, \
         frame margin {:.3}, adapt margin {adapt_margin}.\n\n```rust\nThresholds {{ utterance: {utterance:?}, frame_margin: {:.2}, adapt_margin: {adapt_margin:?} }}\n```\n",
        thresholds.frame_margin, thresholds.frame_margin
    )
    .unwrap();

    writeln!(out, "| Kept speech | Condition | Missed the person | Accepted someone else | Person's speech kept |").unwrap();
    writeln!(out, "|---|---|---|---|---|").unwrap();
    let mut cells: BTreeMap<(usize, String), Vec<&Segment>> = BTreeMap::new();
    for s in &reported {
        cells
            .entry((s.bucket, s.condition.clone()))
            .or_default()
            .push(s);
    }
    let rate_of = |segments: &[&Segment], target| rate_at(&thresholds, segments, target);
    for ((b, condition), segments) in &cells {
        let people: Vec<&Segment> = segments.iter().copied().filter(|s| s.target).collect();
        writeln!(
            out,
            "| {} | {condition} | {} | {} | {} |",
            bucket_name(*b),
            count(rate_of(segments, true)),
            count(rate_of(segments, false)),
            recall_of(&people)
        )
        .unwrap();
    }
    let all: Vec<&Segment> = reported.iter().collect();
    let people: Vec<&Segment> = all.iter().copied().filter(|s| s.target).collect();
    writeln!(
        out,
        "\nAll conditions and lengths: missed {}, accepted someone else {}. Person's speech kept: {}.\n",
        count(rate_of(&all, true)),
        count(rate_of(&all, false)),
        recall_of(&people)
    )
    .unwrap();
    for b in 0..BUCKETS {
        let here: Vec<&Segment> = all.iter().copied().filter(|s| s.bucket == b).collect();
        writeln!(
            out,
            "- {}: missed {}, accepted {}",
            bucket_name(b),
            count(rate_of(&here, true)),
            count(rate_of(&here, false))
        )
        .unwrap();
    }

    let mixes = mixes(&corpus, report, &cohort, thresholds);
    out += &mixes_table(&mixes);

    let (adapted, drift) = adaptation(&corpus, report, &cohort, thresholds);
    let leaked = adaptation_by_others(&corpus, report, &cohort, thresholds);
    writeln!(
        out,
        "\n### Adaptation (margin {adapt_margin})\n\nThe reported speakers' own long utterances adapted {} embeddings in all \
         (up to 40 each); the voiceprint's centroid stayed at cosine {:.3} at lowest, {:.3} on average, to the one enrolled. \
         Someone else's utterances adapted {leaked} embeddings.",
        adapted.iter().sum::<usize>(),
        drift.iter().copied().fold(f32::INFINITY, f32::min),
        drift.iter().sum::<f32>() / drift.len().max(1) as f32,
    )
    .unwrap();
    writeln!(out, "\nTook {:.0} s.", started.elapsed().as_secs_f64()).unwrap();
    println!("{out}");
    std::fs::write(corpus.home.join("report-phase-2.md"), &out).unwrap();
}

#[test]
#[ignore = "downloads the corpus and models; run by hand with DESK_VOICE_EVAL"]
fn who_gets_in_is_measured() {
    let corpus = load_corpus();
    let enrolled = corpus.some_enrolled();
    let halves = halves(&enrolled, &corpus.outsiders);
    let thresholds = Thresholds::MEASURED;
    let cohort = Cohort::pinned().norm;
    let conditions = [
        Condition::Clean,
        Condition::Noise { db: 10.0 },
        Condition::Over { db: 5.0 },
        Condition::Babble { db: 5.0 },
        Condition::Song { db: 5.0 },
        Condition::Car { db: 0.0 },
        Condition::CarRadio { db: 5.0 },
    ];
    let mut out = format!(
        "## Who gets in, at the measured thresholds\n\n{} speakers{}. One utterance is heard at several lengths, so pooled counts carry no bound.\n\n| Condition | Kept speech | Missed the person | Accepted someone else |\n|---|---|---|---|\n",
        enrolled.len(),
        if is_untouched() { ", untouched" } else { "" }
    );
    let mut all = Vec::new();
    for half in &halves {
        let trials = (&LENGTHS[..], &conditions[..]);
        let frame = thresholds.frame();
        all.extend(measure(&corpus, half, &cohort, frame, trials, SWEEP_TRIALS));
    }
    let names: Vec<String> = conditions.iter().map(|c| c.name()).collect();
    let each = names.iter().map(|name| (name.as_str(), Some(name)));
    for (name, only) in each.chain([("all of them", None)]) {
        for b in 0..BUCKETS {
            let is_here =
                |s: &&Segment| s.bucket == b && only.is_none_or(|only| s.condition == *only);
            let here: Vec<&Segment> = all.iter().filter(is_here).collect();
            let [missed, accepted] =
                [true, false].map(|target| count(rate_at(&thresholds, &here, target)));
            let length = bucket_name(b);
            writeln!(out, "| {name} | {length} | {missed} | {accepted} |").unwrap();
        }
    }
    let both = halves
        .each_ref()
        .map(|half| mixes(&corpus, half, &cohort, thresholds));
    out += &mixes_table(both.iter().flatten());
    println!("{out}");
    std::fs::write(corpus.home.join("report-who-gets-in.md"), &out).unwrap();
}

fn mixes_table<'a>(mixes: impl IntoIterator<Item = &'a Mixed>) -> String {
    let rows = mixes.into_iter().map(|m| {
        format!(
            "| {} | {} | {:.1}% | {:.1}% |\n",
            m.name,
            count(m.heard),
            100.0 * m.kept_of_person,
            100.0 * m.kept_of_other
        )
    });
    let head = "\n### The person and someone else in one segment (clean, room noise 10 dB, babble 5 dB)\n\n| Segment | Heard as the person | Person's words kept | Other's words kept |\n|---|---|---|---|\n";
    [head.to_owned()].into_iter().chain(rows).collect()
}

fn bucket_name(b: usize) -> String {
    match b {
        0 => format!("<{} s", BUCKET_ENDS[0]),
        n if n == BUCKETS - 1 => format!("≥{} s", BUCKET_ENDS[n - 1]),
        n => format!("{}–{} s", BUCKET_ENDS[n - 1], BUCKET_ENDS[n]),
    }
}

/// The person and someone else in one segment, three ways, in three rooms.
fn mixes(corpus: &Corpus, half: &Half, cohort: &[Embedding], t: Thresholds) -> Vec<Mixed> {
    let seconds = |s: f32| (s * SPEECH_RATE as f32) as usize;
    type Layout = fn(&[f32], &[f32]) -> (Vec<f32>, Range<usize>, Range<usize>);
    let layouts: [(&'static str, Layout); 3] = [
        ("someone else, then the person", |me, other| {
            let audio = [other, &vec![0.0; GAP], me].concat();
            let (o, m) = (0..other.len(), other.len() + GAP..audio.len());
            (audio, m, o)
        }),
        ("the person, then someone else", |me, other| {
            let audio = [me, &vec![0.0; GAP], other].concat();
            let (m, o) = (0..me.len(), me.len() + GAP..audio.len());
            (audio, m, o)
        }),
        ("the person with someone talking over, 5 dB", |me, other| {
            let n = me.len().min(other.len());
            (mixed(&me[..n], &other[..n], 5.0), 0..n, 0..0)
        }),
    ];
    let each: Vec<Vec<(usize, bool, f32, f32)>> = parallel(
        &corpus.embeddings,
        &SPEAKER,
        &half.group,
        |_, index, enrolled| {
            let mut p = personal(corpus, enrolled, cohort, t);
            let others: Vec<&[f32]> = half
                .group
                .iter()
                .filter(|g| g.tests.id != enrolled.tests.id)
                .map(|g| &g.tests)
                .chain(half.outsiders.iter().copied())
                .flat_map(|v| v.utterances.iter().map(Vec::as_slice))
                .collect();
            let around = Surroundings {
                rooms: &corpus.rooms,
                others: &others,
            };
            let mut clock = 0u64;
            let mut all = Vec::new();
            for n in 0..MIXES {
                let me = &enrolled.tests.utterances[n % enrolled.tests.utterances.len()];
                let other = others[(index * 7 + n * 13) % others.len()];
                let (me, other) = (
                    &me[..me.len().min(seconds(3.0))],
                    &other[..other.len().min(seconds(2.0))],
                );
                for (l, (_, layout)) in layouts.iter().enumerate() {
                    let (audio, person, theirs) = layout(me, other);
                    for (c, condition) in [
                        Condition::Clean,
                        Condition::Noise { db: 10.0 },
                        Condition::Babble { db: 5.0 },
                    ]
                    .into_iter()
                    .enumerate()
                    {
                        let heard = heard(
                            &audio,
                            condition,
                            &around,
                            77_000 + (index * 100 + n * 10 + l * 3 + c) as u64,
                        );
                        p.hear(&vec![0.0; SPEECH_RATE as usize / 2]);
                        p.hear(&heard);
                        clock += (SPEECH_RATE as usize / 2 + heard.len()) as u64;
                        let from = clock - heard.len() as u64;
                        let weighed = p.weigh(from, clock, None, t.frame());
                        let overlap = |spans: &[Range<usize>], region: &Range<usize>| {
                            let kept: usize = spans
                                .iter()
                                .map(|s| {
                                    s.end
                                        .min(region.end)
                                        .saturating_sub(s.start.max(region.start))
                                })
                                .sum();
                            kept as f32 / region.len().max(1) as f32
                        };
                        let (is_me, of_person, of_other) = match &weighed {
                            Some(w) if w.score >= t.utterance_for(w.seconds) => {
                                (true, overlap(&w.spans, &person), overlap(&w.spans, &theirs))
                            }
                            _ => (false, 0.0, 0.0),
                        };
                        all.push((l, is_me, of_person, of_other));
                    }
                }
            }
            all
        },
    );
    let flat: Vec<(usize, bool, f32, f32)> = each.into_iter().flatten().collect();
    layouts
        .iter()
        .enumerate()
        .map(|(l, (name, _))| {
            let here: Vec<&(usize, bool, f32, f32)> = flat.iter().filter(|m| m.0 == l).collect();
            let heard_ones: Vec<&&(usize, bool, f32, f32)> = here.iter().filter(|m| m.1).collect();
            let mean = |f: fn(&(usize, bool, f32, f32)) -> f32| {
                heard_ones.iter().map(|m| f(m)).sum::<f32>() / heard_ones.len().max(1) as f32
            };
            Mixed {
                name,
                heard: Rate::of(here.len() - heard_ones.len(), here.len()),
                kept_of_person: mean(|m| m.2),
                kept_of_other: mean(|m| m.3),
            }
        })
        .collect()
}

/// How many embeddings each reported speaker's own long utterances adapt
/// their voiceprint with, and how far its centroid moves from the enrolled.
fn adaptation(
    corpus: &Corpus,
    half: &Half,
    cohort: &[Embedding],
    t: Thresholds,
) -> (Vec<usize>, Vec<f32>) {
    parallel(
        &corpus.embeddings,
        &SPEAKER,
        &half.group,
        |_, index, enrolled| {
            let mut p = personal(corpus, enrolled, cohort, t);
            let mut clock = 0u64;
            heard_trials(
                index,
                half,
                &corpus.rooms,
                &[3.0, 6.0],
                &Condition::REPORTED,
                (OWN_TRIALS, 0),
                &mut |audio, _, _, _| {
                    p.hear(&vec![0.0; SPEECH_RATE as usize / 2]);
                    p.hear(audio);
                    clock += (SPEECH_RATE as usize / 2 + audio.len()) as u64;
                    p.verify(clock - audio.len() as u64, clock, None, true);
                },
            );
            (p.adapted().len(), p.like(&enrolled.print.centroid()))
        },
    )
    .into_iter()
    .unzip()
}

/// How many embeddings someone else's utterances adapt a voiceprint with.
fn adaptation_by_others(
    corpus: &Corpus,
    half: &Half,
    cohort: &[Embedding],
    t: Thresholds,
) -> usize {
    parallel(
        &corpus.embeddings,
        &SPEAKER,
        &half.group,
        |_, index, enrolled| {
            let mut p = personal(corpus, enrolled, cohort, t);
            let mut clock = 0u64;
            heard_trials(
                index,
                half,
                &corpus.rooms,
                &[3.0, 6.0],
                &Condition::REPORTED,
                (0, usize::MAX),
                &mut |audio, _, _, _| {
                    p.hear(&vec![0.0; SPEECH_RATE as usize / 2]);
                    p.hear(audio);
                    clock += (SPEECH_RATE as usize / 2 + audio.len()) as u64;
                    p.verify(clock - audio.len() as u64, clock, None, true);
                },
            );
            p.adapted().len()
        },
    )
    .into_iter()
    .sum()
}
