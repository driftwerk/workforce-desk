use std::sync::Mutex;
use std::sync::mpsc::Receiver;

use super::*;

const MS: Duration = Duration::from_millis(1);

#[test]
fn chunks_queued_while_one_plays_follow_it_and_one_after_a_pause_starts_now() {
    let t0 = Instant::now();
    let mut timeline = Timeline::default();
    let first = timeline.queue(0, t0, 100 * MS);
    let second = timeline.queue(1, t0 + 10 * MS, 100 * MS);
    let later = timeline.queue(2, t0 + 500 * MS, 50 * MS);
    assert_eq!(
        first,
        Placed {
            start: t0,
            follows: false
        }
    );
    assert_eq!(
        second,
        Placed {
            start: t0 + 100 * MS,
            follows: true
        }
    );
    assert_eq!(
        later,
        Placed {
            start: t0 + 500 * MS,
            follows: false
        }
    );
}

#[test]
fn the_speakers_latency_is_learnt_from_how_late_chunks_are_heard() {
    let t0 = Instant::now();
    let mut timeline = Timeline::default();
    for id in 0..12 {
        timeline.queue(id, t0, 100 * MS);
    }
    for id in 0..12 {
        timeline.played(id, t0 + 100 * MS * (id as u32 + 1) + 180 * MS);
    }
    let learnt = timeline.latency();
    assert!(learnt > 170 * MS && learnt <= 180 * MS, "{learnt:?}");
}

#[test]
fn the_first_lateness_heard_is_taken_whole_and_later_ones_move_it_gently() {
    let t0 = Instant::now();
    let mut timeline = Timeline::default();
    timeline.queue(0, t0, 100 * MS);
    timeline.queue(1, t0, 100 * MS);
    timeline.played(0, t0 + 300 * MS);
    assert_eq!(timeline.latency(), 200 * MS);
    timeline.played(1, t0 + 200 * MS);
    assert_eq!(timeline.latency(), 140 * MS);
}

#[test]
fn speech_that_may_follow_some_never_seen_teaches_nothing_until_a_fresh_run() {
    let t0 = Instant::now();
    let mut timeline = Timeline::default();
    timeline.reveal(true);
    timeline.queue(0, t0, 100 * MS);
    timeline.queue(1, t0, 100 * MS);
    timeline.played(0, t0 + 400 * MS);
    timeline.played(1, t0 + 450 * MS);
    assert_eq!(timeline.latency(), Duration::ZERO);
    timeline.queue(2, t0 + 600 * MS, 100 * MS);
    timeline.played(2, t0 + 750 * MS);
    assert_eq!(timeline.latency(), 50 * MS);
}

#[test]
fn shown_again_with_nothing_missed_the_face_trusts_the_next_run() {
    let t0 = Instant::now();
    let mut timeline = Timeline::default();
    timeline.queue(0, t0, 100 * MS);
    timeline.reveal(false);
    timeline.played(0, t0 + 150 * MS);
    timeline.queue(1, t0 + 10 * MS, 100 * MS);
    timeline.played(1, t0 + 160 * MS);
    assert_eq!(timeline.latency(), 50 * MS);
}

#[test]
fn a_chunk_cut_short_or_heard_implausibly_late_teaches_nothing() {
    let t0 = Instant::now();
    let mut timeline = Timeline::default();
    timeline.queue(0, t0, 100 * MS);
    timeline.queue(1, t0, 100 * MS);
    timeline.played(0, t0 + 20 * MS);
    timeline.played(1, t0 + 200 * MS + MOST_LATENCY + MS);
    timeline.played(7, t0 + 150 * MS);
    assert_eq!(timeline.latency(), Duration::ZERO);
}

#[test]
fn hushing_drops_whats_queued_and_says_whether_any_was_still_to_be_heard() {
    let t0 = Instant::now();
    let mut timeline = Timeline::default();
    assert!(!timeline.hush());
    timeline.queue(0, t0, 100 * MS);
    assert!(timeline.hush());
    assert!(!timeline.hush());
    timeline.played(0, t0 + 150 * MS);
    assert_eq!(timeline.latency(), Duration::ZERO);
    assert!(!timeline.queue(1, t0 + 10 * MS, 100 * MS).follows);
}

#[test]
fn instants_become_wall_clock_milliseconds_either_side_of_now() {
    let now = Instant::now();
    let wall = UNIX_EPOCH + Duration::from_secs(1_000);
    assert_eq!(epoch_ms(now, now, wall), 1_000_000);
    assert_eq!(epoch_ms(now + 250 * MS, now, wall), 1_000_250);
    if let Some(before) = now.checked_sub(40 * MS) {
        assert_eq!(epoch_ms(before, now, wall), 999_960);
    }
}

type Told = Arc<Mutex<Vec<FaceEvent>>>;

fn worker(shown: bool) -> (Worker, Told) {
    let told: Told = Arc::default();
    let sink = Arc::clone(&told);
    let worker = Worker::new(
        Box::new(move |e: &FaceEvent| sink.lock().unwrap().push(e.clone())),
        Arc::new(AtomicBool::new(shown)),
    );
    (worker, told)
}

fn speech(seconds: f32, rate: u32) -> Vec<f32> {
    (0..(seconds * rate as f32) as usize)
        .map(|i| 0.3 * (std::f32::consts::TAU * 200.0 * i as f32 / rate as f32).sin())
        .collect()
}

fn queued(id: u64, samples: Vec<f32>, rate: u32, at: Instant) -> Signal {
    Signal::Queued {
        id,
        samples,
        rate,
        at,
    }
}

fn spoken(told: &Told) -> Vec<(u64, usize)> {
    told.lock()
        .unwrap()
        .iter()
        .filter_map(|e| match e {
            FaceEvent::Speak { at, mouths, step } => {
                assert_eq!(*step, STEP_MS);
                Some((*at, mouths.len()))
            }
            _ => None,
        })
        .collect()
}

#[test]
fn speech_queued_back_to_back_is_told_as_one_unbroken_run_of_mouths() {
    let (mut worker, told) = worker(true);
    let now = Instant::now();
    worker.handle(queued(0, speech(0.1, 24_000), 24_000, now));
    worker.handle(queued(1, speech(0.1, 24_000), 24_000, now));
    let runs = spoken(&told);
    assert_eq!(runs.len(), 2);
    assert_eq!(runs[0].1 + runs[1].1, 10);
    // Each run reads the clocks afresh and is rounded down to a whole
    // millisecond, so the gap can be told 1 ms off either way.
    let gap = runs[1].0 - runs[0].0;
    let expected = (runs[0].1 as u64) * u64::from(STEP_MS);
    assert!(gap.abs_diff(expected) <= 1, "{gap}, not {expected}");
}

#[test]
fn mouths_are_told_as_late_as_the_speaker_has_shown_itself_to_be() {
    let (mut worker, told) = worker(true);
    let now = Instant::now();
    worker.handle(queued(0, speech(0.1, 24_000), 24_000, now));
    worker.handle(Signal::Played {
        id: 0,
        at: now + 300 * MS,
    });
    let later = now + 400 * MS;
    worker.handle(queued(1, speech(0.1, 24_000), 24_000, later));
    let runs = spoken(&told);
    let latency = worker.timeline.latency().as_millis() as u64;
    assert_eq!(latency, 200);
    assert_eq!(runs.len(), 2);
    let gap = runs[1].0 - runs[0].0;
    assert!((595..=605).contains(&gap), "{gap}");
}

#[test]
fn a_hush_is_told_only_when_something_was_still_to_be_heard() {
    let (mut worker, told) = worker(true);
    worker.handle(Signal::Hush);
    worker.handle(queued(0, speech(0.1, 16_000), 16_000, Instant::now()));
    worker.handle(Signal::Hush);
    worker.handle(Signal::Hush);
    let hushes = told
        .lock()
        .unwrap()
        .iter()
        .filter(|e| **e == FaceEvent::Hush)
        .count();
    assert_eq!(hushes, 1);
}

#[test]
fn the_persons_loudness_is_told_only_while_they_speak_and_no_more_than_every_60_ms() {
    let (mut worker, told) = worker(true);
    let t0 = Instant::now();
    let level = |level, at| Signal::Level { level, at };
    worker.handle(level(0.5, t0));
    worker.handle(Signal::Hearing(true));
    for (i, l) in [0.1, 0.3, 0.2, 0.05].into_iter().enumerate() {
        worker.handle(level(l, t0 + 20 * MS * i as u32));
    }
    worker.handle(level(0.04, t0 + 70 * MS));
    worker.handle(Signal::Hearing(false));
    worker.handle(level(0.9, t0 + 200 * MS));
    assert_eq!(
        *told.lock().unwrap(),
        [
            FaceEvent::Hearing { speaking: true },
            FaceEvent::Level { level: 0.1 },
            FaceEvent::Level { level: 0.3 },
            FaceEvent::Hearing { speaking: false },
        ]
    );
}

#[test]
fn the_person_is_told_to_start_or_stop_speaking_only_when_they_do() {
    let (mut worker, told) = worker(true);
    worker.handle(Signal::Hearing(false));
    worker.handle(Signal::Hearing(true));
    worker.handle(Signal::Hearing(true));
    worker.handle(Signal::Hearing(false));
    assert_eq!(
        *told.lock().unwrap(),
        [
            FaceEvent::Hearing { speaking: true },
            FaceEvent::Hearing { speaking: false },
        ]
    );
}

#[test]
fn an_engine_letting_its_audio_go_leaves_the_face_hearing_nobody_and_hushed() {
    let (_face, rx, _speaker, out) = tapped(true);
    drop(out);
    let signals: Vec<Signal> = rx.try_iter().collect();
    assert!(matches!(
        signals.as_slice(),
        [Signal::Hearing(false), Signal::Hush]
    ));
}

#[test]
fn speech_whose_voice_changes_rate_mid_run_starts_a_fresh_mouth_where_it_plays() {
    let (mut worker, told) = worker(true);
    let now = Instant::now();
    worker.handle(queued(0, speech(0.1, 24_000), 24_000, now));
    worker.handle(queued(1, speech(0.1, 16_000), 16_000, now));
    let runs = spoken(&told);
    assert_eq!(runs.len(), 2);
    assert_eq!(runs[1].0 - runs[0].0, 100);
    assert_eq!(worker.lips.as_ref().map(|l| l.rate().get()), Some(16_000));
}

#[test]
fn a_face_never_shown_has_no_thread_and_is_sent_nothing() {
    let told: Told = Arc::default();
    let sink = Arc::clone(&told);
    let face = Face::new(move |e: &FaceEvent| sink.lock().unwrap().push(e.clone()));
    let speaker: SharedAudioOut = Arc::new(Speaker::default());
    let out = face.tap(Box::new(|_, _| {}), move |_| Ok(speaker)).unwrap();
    out.play(&speech(0.1, 24_000), 24_000, Box::new(|| {}));
    face.hearing(true);
    out.stop();
    assert!(face.tx.get().is_none());
    assert!(face.worker.lock().unwrap().is_some());
    face.show(true);
    assert!(face.tx.get().is_some());
    assert!(face.worker.lock().unwrap().is_none());
    assert!(told.lock().unwrap().is_empty());
}

#[test]
fn nothing_is_told_while_no_face_is_shown() {
    let (mut worker, told) = worker(false);
    worker.handle(queued(0, speech(0.1, 24_000), 24_000, Instant::now()));
    worker.handle(Signal::Hearing(true));
    worker.handle(Signal::Hush);
    assert!(told.lock().unwrap().is_empty());
}

#[derive(Default)]
struct Speaker {
    played: Mutex<Vec<(usize, u32)>>,
    done: Mutex<Vec<Box<dyn FnOnce() + Send>>>,
    stops: AtomicU64,
}

impl AudioOut for Speaker {
    fn play(&self, samples: &[f32], rate: u32, done: Box<dyn FnOnce() + Send>) {
        self.played.lock().unwrap().push((samples.len(), rate));
        self.done.lock().unwrap().push(done);
    }

    fn stop(&self) {
        self.stops.fetch_add(1, Ordering::SeqCst);
        for done in self.done.lock().unwrap().drain(..) {
            done();
        }
    }

    fn lag(&self) -> Duration {
        42 * MS
    }
}

/// A face whose signals come to the receiver, as its thread would take them.
fn listened(shown: bool) -> (Arc<Face>, Receiver<Signal>) {
    let (tx, rx) = channel();
    let face = Arc::new(Face {
        worker: Mutex::new(None),
        tx: OnceLock::from(tx),
        shown: Arc::new(AtomicBool::new(shown)),
        hearing: AtomicBool::new(true),
        unseen_until: AtomicU64::new(0),
        born: Instant::now(),
        ids: AtomicU64::new(0),
    });
    (face, rx)
}

fn tapped(shown: bool) -> (Arc<Face>, Receiver<Signal>, Arc<Speaker>, SharedAudioOut) {
    let (face, rx) = listened(shown);
    let speaker = Arc::new(Speaker::default());
    let inner: SharedAudioOut = speaker.clone();
    let out = face.tap(Box::new(|_, _| {}), move |_| Ok(inner)).unwrap();
    (face, rx, speaker, out)
}

#[test]
fn the_tapped_speaker_plays_stops_and_lags_as_its_own_and_answers_each_chunk_once() {
    let (_face, rx, speaker, out) = tapped(true);
    let answered = Arc::new(AtomicU64::new(0));
    let count = Arc::clone(&answered);
    out.play(
        &[0.1; 480],
        24_000,
        Box::new(move || {
            count.fetch_add(1, Ordering::SeqCst);
        }),
    );
    assert_eq!(*speaker.played.lock().unwrap(), [(480, 24_000)]);
    assert_eq!(out.lag(), 42 * MS);
    out.stop();
    assert_eq!(speaker.stops.load(Ordering::SeqCst), 1);
    assert_eq!(answered.load(Ordering::SeqCst), 1);
    let signals: Vec<Signal> = rx.try_iter().collect();
    assert!(matches!(
        signals.as_slice(),
        [
            Signal::Queued {
                id: 0,
                rate: 24_000,
                ..
            },
            Signal::Hush,
            Signal::Played { id: 0, .. }
        ]
    ));
}

#[test]
fn a_hidden_face_is_sent_nothing_and_shown_again_knows_speech_went_past() {
    let (face, rx, speaker, out) = tapped(false);
    let answered = Arc::new(AtomicBool::new(false));
    let done = Arc::clone(&answered);
    out.play(
        &[0.1; 480],
        24_000,
        Box::new(move || done.store(true, Ordering::SeqCst)),
    );
    assert_eq!(*speaker.played.lock().unwrap(), [(480, 24_000)]);
    speaker
        .done
        .lock()
        .unwrap()
        .drain(..)
        .for_each(|done| done());
    assert!(answered.load(Ordering::SeqCst));
    assert!(rx.try_recv().is_err());
    face.show(true);
    out.play(&[0.1; 480], 24_000, Box::new(|| {}));
    let signals: Vec<Signal> = rx.try_iter().collect();
    assert!(matches!(
        signals.as_slice(),
        [Signal::Shown { missed: true }, Signal::Queued { id: 0, .. }]
    ));
}

#[test]
fn speech_that_went_past_unseen_is_forgotten_once_over_or_stopped() {
    let (face, rx, _speaker, out) = tapped(false);
    out.play(&[0.1; 480], 24_000, Box::new(|| {}));
    out.stop();
    face.show(true);
    assert!(matches!(rx.try_recv(), Ok(Signal::Shown { missed: false })));
    face.show(false);
    face.unseen_until.store(1, Ordering::Relaxed);
    std::thread::sleep(5 * MS);
    face.show(true);
    assert!(matches!(rx.try_recv(), Ok(Signal::Shown { missed: false })));
}

#[test]
fn the_persons_loudness_is_sent_only_while_they_speak() {
    let (face, rx) = listened(true);
    face.hearing(false);
    let mic: Arc<Mutex<Option<AudioIn>>> = Arc::default();
    let opened = Arc::clone(&mic);
    let _out = face
        .tap(Box::new(|_, _| {}), move |input| {
            *opened.lock().unwrap() = Some(input);
            Ok(Arc::new(Speaker::default()) as SharedAudioOut)
        })
        .unwrap();
    let mic = mic.lock().unwrap().take().unwrap();
    mic(&[0.5; 4], 48_000);
    face.hearing(true);
    mic(&[0.5; 4], 48_000);
    let signals: Vec<Signal> = rx.try_iter().collect();
    assert!(matches!(
        signals.as_slice(),
        [
            Signal::Hearing(false),
            Signal::Hearing(true),
            Signal::Level { .. }
        ]
    ));
}

#[test]
fn the_microphone_reaches_its_listener_and_the_face_hears_how_loud_it_is() {
    let (face, rx) = listened(true);
    let heard = Arc::new(Mutex::new(Vec::new()));
    let into = Arc::clone(&heard);
    let mic: Arc<Mutex<Option<AudioIn>>> = Arc::default();
    let opened = Arc::clone(&mic);
    let _out = face
        .tap(
            Box::new(move |samples, rate| into.lock().unwrap().push((samples.len(), rate))),
            move |input| {
                *opened.lock().unwrap() = Some(input);
                Ok(Arc::new(Speaker::default()) as SharedAudioOut)
            },
        )
        .unwrap();
    let mic = mic.lock().unwrap().take().unwrap();
    mic(&[0.5, -0.5, 0.5, -0.5], 48_000);
    assert_eq!(*heard.lock().unwrap(), [(4, 48_000)]);
    assert!(matches!(rx.try_recv(), Ok(Signal::Level { level, .. }) if (level - 0.5).abs() < 1e-6));
}
