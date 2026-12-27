//! The sherpa-onnx models wired together: Silero VAD cuts speech into
//! segments, the keyword spotter listens for roster names, Parakeet
//! transcribes the segments worth hearing, and Kokoro speaks.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;
use std::time::{Duration, Instant};

use eyre::{Context, Result, eyre};
use sherpa_onnx::{
    GenerationConfig, KeywordSpotter, KeywordSpotterConfig, OfflineRecognizer,
    OfflineRecognizerConfig, OfflineTransducerModelConfig, OfflineTts, OfflineTtsConfig,
    OfflineTtsKokoroModelConfig, OfflineTtsModelConfig, OnlineStream, OnlineTransducerModelConfig,
    SileroVadModelConfig, VadModelConfig, VoiceActivityDetector,
};

use crate::barge::{Barge, Cut, Verdict, judge, rms};
use crate::conversation::{Conversation, ListenMode, NotToThem, Phase, Timing, Transcript};
use crate::decode::Audio;
use crate::directions::without_directions;
use crate::keywords::{Keywords, SentencePiece, vocabulary};
use crate::learner::CloudEars;
use crate::models::{ASR, ASR_MULTI, KWS, Model, Models, TTS, VAD};
use crate::pace::{Pace, TurnTimes, is_unfinished, samples as samples_of};
use crate::personal::{Judge, Judged, Thresholds};
use crate::resample::SPEECH_RATE;
use crate::voices::{Hearing, kokoro_speaker};
use crate::{Utterance, VoiceState};

const VAD_WINDOW: usize = 512;
const MAX_SPEECH_SECONDS: f32 = 20.0;
/// The quiet after which the voice model ends a stretch of speech.
const PAUSE: Duration = Duration::from_millis(700);
/// The most of a turn that is transcribed anew as it goes on, in samples.
const MAX_ANEW: u64 = MAX_SPEECH_SECONDS as u64 * SPEECH_RATE as u64;
/// How long a turn that is over waits for the voice model to report the speech
/// that may have just begun, in samples.
pub(crate) const REPORT: u64 = SPEECH_RATE as u64 * 3 / 10;
/// How long ago what the person said over others may have begun to be acted on
/// still, in samples: a "stop" that comes later could stop something else.
const STALE: u64 = SPEECH_RATE as u64 * 5;
/// What is logged as something isn't acted on for that.
pub const TOO_LATE: &str = "voice: what the person said over others came too late";
/// How loud that speech is at least, next to the turn.
const BEGINS_AT: f32 = 0.5;
/// How long a stretch of that speech tells it by how loud it is, in samples: a
/// beginning has lulls in it.
const LOUDNESS: usize = SPEECH_RATE as usize / 25;
/// The quiet put between the pieces of a turn heard in parts, in samples.
const PIECE_GAP: usize = SPEECH_RATE as usize / 4;
/// The most a recording for the app keeps, in samples: a minute.
const MAX_CAPTURE: usize = SPEECH_RATE as usize * 60;
/// Silero marks speech a little late; soft onsets ("Scout") need this much
/// of what came before the segment to be transcribed whole.
const PRE_ROLL: u64 = SPEECH_RATE as u64 * 2 / 5;
const RATE: i32 = SPEECH_RATE as i32;
/// As much of what's being said over playback as is transcribed to judge it.
const JUDGED: usize = SPEECH_RATE as usize * 2;
/// How long after a sentence what's heard might still be it, in samples.
const ECHO_MEMORY: u64 = SPEECH_RATE as u64 * 4;
/// How long sound lingers once the microphone has heard the end of it, in
/// samples: the room's tail, and how late a speaker reports a sentence finished.
const LINGER: u64 = SPEECH_RATE as u64 * 3 / 10;

/// The longest a name may be heard before the speech it opens is marked.
const NAME_LEAD: u64 = SPEECH_RATE as u64 * 3;
/// About how long a name takes to say: how far back its audio begins from
/// where the spotter hears it end.
const NAME_AUDIO: u64 = SPEECH_RATE as u64 * 3 / 5;

/// What the listener noticed while being fed.
#[derive(Debug, Clone, PartialEq)]
pub enum Heard {
    /// Someone talked over playback: stop speaking.
    BargeIn,
    /// Someone started (`true`) or stopped speaking.
    Speaking(bool),
    /// A segment is being transcribed.
    Transcribing,
    /// What was heard so far of a turn that may go on.
    Early(String),
    /// What was said came to nothing.
    Unclear,
    /// How long the turn that follows took to be known.
    Turn(TurnTimes),
    Utterance(Utterance),
    NotToThem(NotToThem),
    /// Push-to-talk was let go with nothing said.
    Nothing,
    /// Only my voice heard the person.
    You,
    /// Someone else was talking: Only my voice left it unheard.
    Ignored,
    /// The person's voice can't be told from others' any more: what they said
    /// went unheard.
    Lost,
    /// Something the person should know that isn't anything going wrong.
    Notice(String),
}

/// Who a finished segment was, when Only my voice is judging.
enum Who {
    /// Nobody is judging, or nothing would act on the answer.
    Unchecked,
    /// The person, and the audio of it that is theirs.
    You(Vec<f32>),
    Someone,
}

/// Whose the speech going on is, as far as is known, in a turn that ends at a
/// pace.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
enum Floor {
    /// Nobody talks, or nobody asks who does.
    #[default]
    Free,
    /// Someone began to there.
    Unknown(u64),
    /// The person's; they are listened for from there.
    Theirs(u64),
    /// Someone else's; the person is listened for from there.
    Others(u64),
}

impl Floor {
    /// From where on speech of the person's would show it to be theirs.
    fn since(self) -> Option<u64> {
        match self {
            Self::Free => None,
            Self::Unknown(since) | Self::Theirs(since) | Self::Others(since) => Some(since),
        }
    }
}

/// How long speech is heard before it is known not to be the person's.
const DOUBT: u64 = SPEECH_RATE as u64 * 2;
/// How long nothing said is the person's before they have stopped, though
/// someone talks on.
const GONE_QUIET: u64 = SPEECH_RATE as u64;

/// A name the spotter heard, held until the speech it opens is shown to be
/// the person's.
struct Pending {
    name: String,
    /// Where in the audio it was heard, and when.
    at: u64,
    now: Instant,
}

/// What names are listened for with.
struct Naming {
    tokenizer: SentencePiece,
    vocabulary: HashSet<String>,
    config: KeywordSpotterConfig,
}

struct Spotter {
    spotter: KeywordSpotter,
    stream: OnlineStream,
    keywords: Keywords,
}

/// What the wake path heard.
#[derive(Debug, Clone, PartialEq)]
pub enum Sound {
    /// A roster name, exactly as given to `set_names`.
    Name(String),
    SpeechStarted,
    /// A finished stretch of speech, with a little audio from before it.
    Segment(Vec<f32>),
}

fn heard(transcript: Transcript) -> Heard {
    match transcript {
        Transcript::Request(u) => Heard::Utterance(u),
        Transcript::NotToThem(n) => {
            tracing::info!(
                name = n.name,
                text = n.text,
                "voice: heard a name; not said to them"
            );
            Heard::NotToThem(n)
        }
    }
}

/// Silero VAD and the keyword spotter over the 16 kHz microphone stream,
/// with the recent audio kept by sample index.
pub struct Wake {
    vad: VoiceActivityDetector,
    vad_model: String,
    /// The voice activity threshold `vad` was made with: Settings'
    /// sensitivity, which can change while listening.
    threshold: f32,
    /// The quiet after which `vad` ends a stretch of speech.
    pause: Duration,
    naming: Option<Naming>,
    spotter: Option<Spotter>,
    window: Vec<f32>,
    recent: Recent,
    in_speech: bool,
    onset: Option<u64>,
    /// Where each segment reported and not yet taken began and ended in
    /// `recent`.
    spans: VecDeque<(u64, u64)>,
}

const MIN_SPEECH_SECONDS: f32 = 0.25;
/// How much audio the listening voice model holds.
const LISTENING_BUFFER_SECONDS: f32 = 30.0;
/// How far into speech the voice model reports it, at best, in samples.
pub(crate) const ONSET_LATE: u64 =
    (MIN_SPEECH_SECONDS * SPEECH_RATE as f32) as u64 + VAD_WINDOW as u64;

/// Silero, hearing speech above `threshold` until a `pause`, holding up to
/// `seconds` of audio.
fn voice_activity(
    model: &str,
    threshold: f32,
    pause: Duration,
    seconds: f32,
) -> Result<VoiceActivityDetector> {
    VoiceActivityDetector::create(
        &VadModelConfig {
            silero_vad: SileroVadModelConfig {
                model: Some(model.to_string()),
                threshold,
                min_silence_duration: pause.as_secs_f32(),
                min_speech_duration: MIN_SPEECH_SECONDS,
                window_size: VAD_WINDOW as i32,
                max_speech_duration: MAX_SPEECH_SECONDS,
            },
            sample_rate: RATE,
            num_threads: 1,
            ..Default::default()
        },
        seconds,
    )
    .ok_or_else(|| eyre!("couldn't load the voice activity model"))
}

/// Where there is speech in `samples` (16 kHz mono), as Silero hears it at
/// the sensitivity Settings has.
pub fn speech_spans(models: &Models, samples: &[f32]) -> Result<Vec<std::ops::Range<usize>>> {
    let vad = voice_activity(
        &models.file_str(&VAD, "silero_vad.onnx"),
        crate::audio::prefs::vad_threshold(),
        PAUSE,
        (samples.len() / SPEECH_RATE as usize + 2) as f32,
    )?;
    let mut spans = Vec::new();
    let mut take = |vad: &VoiceActivityDetector| {
        while let Some(segment) = vad.front() {
            let start = usize::try_from(segment.start()).unwrap_or_default();
            spans.push(start..(start + segment.samples().len()).min(samples.len()));
            vad.pop();
        }
    };
    for window in samples.chunks(VAD_WINDOW) {
        let mut window = window.to_vec();
        window.resize(VAD_WINDOW, 0.0);
        vad.accept_waveform(&window);
        take(&vad);
    }
    vad.flush();
    take(&vad);
    Ok(spans)
}

impl Naming {
    fn new(models: &Models) -> Result<Self> {
        let tokenizer = SentencePiece::parse(&std::fs::read(models.file(&KWS, "bpe.model"))?)
            .context("reading the wake model")?;
        let vocabulary = vocabulary(&std::fs::read_to_string(models.file(&KWS, "tokens.txt"))?);
        let mut spotter_config = KeywordSpotterConfig::default();
        spotter_config.model_config.transducer = OnlineTransducerModelConfig {
            encoder: Some(
                models.file_str(&KWS, "encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx"),
            ),
            decoder: Some(models.file_str(&KWS, "decoder-epoch-12-avg-2-chunk-16-left-64.onnx")),
            joiner: Some(models.file_str(&KWS, "joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx")),
        };
        spotter_config.model_config.tokens = Some(models.file_str(&KWS, "tokens.txt"));
        spotter_config.model_config.num_threads = 1;
        spotter_config.keywords_threshold = 0.15;
        Ok(Self {
            tokenizer,
            vocabulary,
            config: spotter_config,
        })
    }
}

impl Wake {
    pub fn new(models: &Models) -> Result<Self> {
        Self::with(models, PAUSE, Some(Naming::new(models)?))
    }

    /// Hears speech until a `pause`, and no names.
    pub fn nameless(models: &Models, pause: Duration) -> Result<Self> {
        Self::with(models, pause, None)
    }

    fn with(models: &Models, pause: Duration, naming: Option<Naming>) -> Result<Self> {
        let vad_model = models.file_str(&VAD, "silero_vad.onnx");
        let threshold = crate::audio::prefs::vad_threshold();
        let vad = voice_activity(&vad_model, threshold, pause, LISTENING_BUFFER_SECONDS)?;
        Ok(Self {
            vad,
            vad_model,
            threshold,
            pause,
            naming,
            spotter: None,
            window: Vec::with_capacity(VAD_WINDOW),
            recent: Recent::new((MAX_SPEECH_SECONDS as usize + 2) * SPEECH_RATE as usize),
            in_speech: false,
            onset: None,
            spans: VecDeque::new(),
        })
    }

    /// Listens for these names from now on. With none, nothing wakes it.
    pub fn set_names(&mut self, names: &[String]) -> Result<()> {
        let Some(naming) = &self.naming else {
            return if names.is_empty() {
                Ok(())
            } else {
                Err(eyre!("names aren't listened for here"))
            };
        };
        let keywords = Keywords::build(names, &naming.tokenizer, &naming.vocabulary);
        if self
            .spotter
            .as_ref()
            .is_some_and(|s| s.keywords == keywords)
        {
            return Ok(());
        }
        self.spotter = None;
        if keywords.is_empty() {
            return Ok(());
        }
        let config = KeywordSpotterConfig {
            keywords_buf: Some(keywords.buffer()),
            ..naming.config.clone()
        };
        let spotter =
            KeywordSpotter::create(&config).ok_or_else(|| eyre!("couldn't load the wake model"))?;
        let stream = spotter.create_stream();
        self.spotter = Some(Spotter {
            spotter,
            stream,
            keywords,
        });
        Ok(())
    }

    pub fn names(&self) -> &[String] {
        self.spotter.as_ref().map_or(&[], |s| s.keywords.names())
    }

    /// 16 kHz mono audio, in any chunk size. Names in a chunk are reported
    /// before its speech edges.
    pub fn feed(&mut self, samples: &[f32], out: &mut dyn FnMut(Sound)) {
        self.follow_sensitivity();
        self.recent.push(samples);
        self.spot(samples, out);
        for &s in samples {
            self.window.push(s);
            if self.window.len() == VAD_WINDOW {
                self.vad.accept_waveform(&self.window);
                self.window.clear();
                self.after_window(out);
            }
        }
    }

    /// Ends the input: whatever speech is pending is treated as finished.
    pub fn flush(&mut self, out: &mut dyn FnMut(Sound)) {
        self.vad.flush();
        self.after_window(out);
    }

    /// A new sensitivity takes a new voice activity model, made between
    /// stretches of speech so none is cut in two.
    fn follow_sensitivity(&mut self) {
        let threshold = crate::audio::prefs::vad_threshold();
        if (threshold - self.threshold).abs() < 1e-4 || self.in_speech {
            return;
        }
        match voice_activity(
            &self.vad_model,
            threshold,
            self.pause,
            LISTENING_BUFFER_SECONDS,
        ) {
            Ok(vad) => {
                tracing::info!(threshold, "voice: listening at a new sensitivity");
                // The new model counts samples from zero: what's kept of the
                // recent audio starts again with it, so segments' pre-roll
                // is read from where they began.
                self.vad = vad;
                self.window.clear();
                self.recent.clear();
                self.onset = None;
            }
            Err(e) => tracing::warn!("voice: {e:#}"),
        }
        self.threshold = threshold;
    }

    fn spot(&mut self, samples: &[f32], out: &mut dyn FnMut(Sound)) {
        let Some(s) = &mut self.spotter else { return };
        s.stream.accept_waveform(RATE, samples);
        while s.spotter.is_ready(&s.stream) {
            s.spotter.decode(&s.stream);
            let Some(hit) = s
                .spotter
                .get_result(&s.stream)
                .filter(|r| !r.keyword.is_empty())
            else {
                continue;
            };
            s.spotter.reset(&s.stream);
            if let Some(name) = s.keywords.name(&hit.keyword) {
                tracing::debug!(name, "heard a name");
                out(Sound::Name(name.to_string()));
            }
        }
    }

    fn after_window(&mut self, out: &mut dyn FnMut(Sound)) {
        let detected = self.vad.detected();
        if detected && !self.in_speech {
            self.onset = Some(self.recent.end.saturating_sub(ONSET_LATE + PRE_ROLL));
            out(Sound::SpeechStarted);
        }
        while let Some(segment) = self.vad.front() {
            let start = u64::try_from(segment.start()).unwrap_or_default();
            let before = self.recent.slice(start.saturating_sub(PRE_ROLL), start);
            let speech = segment.samples().to_vec();
            self.spans
                .push_back((start - before.len() as u64, start + speech.len() as u64));
            let samples = [before, speech].concat();
            self.vad.pop();
            out(Sound::Segment(samples));
        }
        if !detected {
            self.onset = None;
        }
        self.in_speech = detected;
    }

    /// Where the oldest segment reported and not yet taken lay, as how many
    /// samples back from the end of the audio fed its start and its end are.
    pub fn take_span(&mut self) -> Option<(u64, u64)> {
        let (from, to) = self.spans.pop_front()?;
        let end = self.recent.end;
        Some((end.saturating_sub(from), end.saturating_sub(to)))
    }

    /// The audio since the current stretch of speech began (a little before
    /// it, as for segments), but no more than `max` samples: what a cloud
    /// session is allowed to hear of what woke it.
    pub fn since_onset(&self, max: usize) -> Vec<f32> {
        let end = self.recent.end;
        let earliest = end.saturating_sub(max as u64);
        let from = self.onset.map_or(earliest, |o| o.max(earliest));
        self.recent.slice(from, end)
    }

    /// Starts afresh: after push-to-talk, or when our own voice may be in
    /// the spotter's context.
    pub fn reset(&mut self) {
        self.vad.reset();
        self.recent.clear();
        self.window.clear();
        self.in_speech = false;
        self.onset = None;
        self.spans.clear();
        self.reset_spotter();
    }

    pub fn reset_spotter(&self) {
        if let Some(s) = &self.spotter {
            s.spotter.reset(&s.stream);
        }
    }
}

/// The listener's models: voice activity, the name spotter, and speech
/// recognition. A trait so a whole pipeline can be tested without them.
pub trait Ears: Send {
    /// 16 kHz mono audio, in any chunk size.
    fn feed(&mut self, samples: &[f32], out: &mut dyn FnMut(Sound));
    /// Ends the input: whatever speech is pending is treated as finished.
    fn flush(&mut self, out: &mut dyn FnMut(Sound));
    fn set_names(&mut self, names: &[String]) -> Result<()>;
    fn names(&self) -> &[String];
    /// The audio since the current speech began, but no more than `max` samples.
    fn since_onset(&self, max: usize) -> Vec<f32>;
    /// Where the oldest segment reported and not yet taken lay, as how many
    /// samples back from the end of the audio fed its start and end are.
    fn take_span(&mut self) -> Option<(u64, u64)> {
        None
    }
    /// Whether speech goes on, though a segment of it was reported.
    fn hears_speech(&self) -> bool {
        false
    }
    /// Starts afresh.
    fn reset(&mut self);
    fn reset_spotter(&self);
    /// Keeps the model for [`Hearing::Multilingual`] loaded while `wanted`
    /// (and it is installed), or lets it go.
    fn want_multilingual(&mut self, _wanted: bool) {}
    /// What `samples` say, heard as `hearing` asks where that can be.
    fn transcribe(&mut self, samples: &[f32], hearing: Hearing) -> String;
}

/// [`Ears`] on the real models.
struct OnDevice {
    wake: Wake,
    asr: OfflineRecognizer,
    models: Models,
    /// Parakeet v3, while an agent hears in more than English.
    multi: Option<OfflineRecognizer>,
}

impl Ears for OnDevice {
    fn feed(&mut self, samples: &[f32], out: &mut dyn FnMut(Sound)) {
        self.wake.feed(samples, out);
    }

    fn flush(&mut self, out: &mut dyn FnMut(Sound)) {
        self.wake.flush(out);
    }

    fn set_names(&mut self, names: &[String]) -> Result<()> {
        self.wake.set_names(names)
    }

    fn names(&self) -> &[String] {
        self.wake.names()
    }

    fn since_onset(&self, max: usize) -> Vec<f32> {
        self.wake.since_onset(max)
    }

    fn take_span(&mut self) -> Option<(u64, u64)> {
        self.wake.take_span()
    }

    fn hears_speech(&self) -> bool {
        self.wake.in_speech
    }

    fn reset(&mut self) {
        self.wake.reset();
    }

    fn reset_spotter(&self) {
        self.wake.reset_spotter();
    }

    fn want_multilingual(&mut self, wanted: bool) {
        if !wanted {
            if self.multi.take().is_some() {
                tracing::info!("voice: multilingual recognition unloaded");
            }
            return;
        }
        if self.multi.is_some() || !self.models.installed(&ASR_MULTI) {
            return;
        }
        let started = Instant::now();
        match recognizer(&self.models, &ASR_MULTI) {
            Ok(r) => {
                tracing::info!(took = ?started.elapsed(), "voice: multilingual recognition loaded");
                self.multi = Some(r);
            }
            Err(e) => tracing::warn!("voice: {e:#}"),
        }
    }

    fn transcribe(&mut self, samples: &[f32], hearing: Hearing) -> String {
        let asr = match (hearing.on_device(), &self.multi) {
            (Hearing::Multilingual, Some(multi)) => multi,
            _ => &self.asr,
        };
        let stream = asr.create_stream();
        stream.accept_waveform(RATE, samples);
        asr.decode(&stream);
        stream
            .get_result()
            .map(|r| r.text.trim().to_string())
            .unwrap_or_default()
    }
}

/// Parakeet on its own, for measuring what is transcribed.
pub struct Transcriber(OfflineRecognizer);

impl Transcriber {
    pub fn new(models: &Models) -> Result<Self> {
        recognizer(models, &ASR).map(Self)
    }

    /// What `samples` (16 kHz) say.
    pub fn transcribe(&self, samples: &[f32]) -> String {
        let stream = self.0.create_stream();
        stream.accept_waveform(RATE, samples);
        self.0.decode(&stream);
        stream
            .get_result()
            .map(|r| r.text.trim().to_string())
            .unwrap_or_default()
    }
}

/// A Parakeet transducer: [`ASR`], or [`crate::models::ASR_MULTI`].
fn recognizer(models: &Models, asr: &Model) -> Result<OfflineRecognizer> {
    let mut config = OfflineRecognizerConfig::default();
    config.model_config.transducer = OfflineTransducerModelConfig {
        encoder: Some(models.file_str(asr, "encoder.int8.onnx")),
        decoder: Some(models.file_str(asr, "decoder.int8.onnx")),
        joiner: Some(models.file_str(asr, "joiner.int8.onnx")),
    };
    config.model_config.tokens = Some(models.file_str(asr, "tokens.txt"));
    config.model_config.num_threads = 2;
    OfflineRecognizer::create(&config)
        .ok_or_else(|| eyre!("couldn't load the speech recognition model"))
}

/// What Desk has been saying, sentence by sentence, so its own voice coming back
/// isn't taken for the person: what's playing and what just played, never what
/// is still to come. Times are in samples of microphone audio, which reach here
/// in order with the speaker's reports, however far behind transcribing has put
/// the listener; a wall clock would run together what was hours of backlog apart.
#[derive(Default)]
struct Said {
    /// Handed to the speaker and not finished. The first is playing.
    queued: VecDeque<String>,
    /// Finished, oldest first, and when.
    played: VecDeque<(String, u64)>,
    /// When the last of it finished, while nothing is queued.
    quiet_since: Option<u64>,
}

impl Said {
    fn playing(&mut self, text: &str) {
        self.queued.push_back(without_directions(text));
    }

    /// The sentence playing has finished.
    fn finished(&mut self, now: u64) {
        if let Some(sentence) = self.queued.pop_front() {
            self.played.push_back((sentence, now));
        }
        if self.queued.is_empty() {
            self.quiet_since = Some(now);
        }
        let kept = (MAX_SPEECH_SECONDS as u64 * SPEECH_RATE as u64) + ECHO_MEMORY;
        while self.played.front().is_some_and(|(_, at)| *at + kept < now) {
            self.played.pop_front();
        }
    }

    /// All of it has stopped, played out or cut off.
    fn over(&mut self, now: u64) {
        while !self.queued.is_empty() {
            self.finished(now);
        }
        self.quiet_since.get_or_insert(now);
    }

    /// Whether speech begun at `start` began once the audio had gone quiet.
    fn quiet_at(&self, start: u64) -> bool {
        self.queued.is_empty() && self.quiet_since.is_none_or(|at| start >= at + LINGER)
    }

    /// Whether anything heard at `now` might still be the reply.
    fn may_come_back(&self, now: u64) -> bool {
        !self.queued.is_empty() || self.quiet_since.is_some_and(|at| now < at + ECHO_MEMORY)
    }

    /// What might have come back in speech heard since `since`, in the order it
    /// was said.
    fn around(&self, since: u64) -> String {
        let played = self
            .played
            .iter()
            .filter(|(_, at)| *at + ECHO_MEMORY >= since)
            .map(|(sentence, _)| sentence.as_str());
        played
            .chain(self.queued.front().map(String::as_str))
            .collect::<Vec<_>>()
            .join(" ")
    }
}

/// A turn heard in pieces, waiting to see if there's more.
struct Held {
    samples: Vec<f32>,
    /// Where its first piece began.
    start: u64,
    /// Where its last piece ended.
    ended: u64,
    named_before: bool,
    /// What it's heard in: the conversation's, as it was when said.
    hearing: Hearing,
    /// Where in the audio `samples` lay.
    span: (u64, u64),
    /// How loud its last piece was.
    level: f32,
    /// It's known not to be Desk's own voice.
    is_someones: bool,
    /// Some of it was said over playback, and too little to tell whose voice
    /// it was: it interrupts once all of it is known to be the person's.
    is_unplaced: bool,
    /// What `samples` say was shown as the person's.
    is_shown: bool,
    /// Something shown as the person's was then judged someone else's, or no
    /// words were heard in it for good.
    is_broken: bool,
    /// Some of it is the person's and couldn't be told from what others said,
    /// as that has fallen behind (`true`) or was cut off.
    mixed: Option<bool>,
    /// What `samples` say, when each piece is heard as it ends.
    words: String,
    /// What was said before them, once it's known to be the person's.
    settled: Option<String>,
    times: TurnTimes,
}

impl Held {
    fn takes(&mut self, piece: &[f32], span: (u64, u64), clock: u64) {
        if self.samples.is_empty() {
            self.span.0 = span.0;
        } else {
            self.samples.extend(std::iter::repeat_n(0.0, PIECE_GAP));
        }
        self.samples.extend_from_slice(piece);
        self.span.1 = span.1;
        self.level = rms(piece);
        self.ended = clock;
    }

    fn so_far(&self) -> String {
        joined(self.settled.as_deref(), &self.words)
    }

    /// Whether any of it was shown as the person's, or judged theirs.
    fn was_theirs(&self) -> bool {
        self.is_shown || self.is_broken || self.settled.is_some()
    }

    /// Whether its words are those of a whole sentence, where that can be told.
    fn is_whole(&self) -> bool {
        self.hearing.is_english() && !is_unfinished(&self.words)
    }
}

fn joined(before: Option<&str>, words: &str) -> String {
    [before.unwrap_or_default(), words].join(" ").trim().into()
}

/// The stretch of speech going on.
#[derive(Debug, Clone, Copy, Default)]
struct Stretch {
    /// When it began, as best the voice model's late report can say.
    start: u64,
    /// It began after the audio went quiet, so there's nothing it could be.
    after_quiet: bool,
    /// It's stopped a reply as someone talking: it isn't judged again.
    a_person: bool,
}

/// The cascade's listener: the wake path, the conversation, and Parakeet for
/// the segments worth hearing.
pub struct Listener {
    ears: Box<dyn Ears>,
    conversation: Conversation,
    push_to_talk: Option<Vec<f32>>,
    /// What was shown as the person's was dropped as they held to say something:
    /// they are asked for it again once they let go.
    is_unanswered: bool,
    transcribing: bool,
    barge: Barge,
    said: Said,
    /// Samples of microphone audio so far.
    clock: u64,
    /// Samples of microphone audio that what has played may still be in once
    /// the speaker says it's done: [`crate::AudioOut::lag`].
    lag: u64,
    /// How far what it's fed is behind the microphone.
    behind: Duration,
    stretch: Stretch,
    /// A name heard in what's being judged over playback: it counts if that
    /// turns out to be someone talking.
    named: Option<String>,
    /// Where in the audio the name that woke the conversation was heard.
    named_at: Option<u64>,
    /// What each roster name hears in, for voice by name.
    hearings: HashMap<String, Hearing>,
    /// What the conversation holding the microphone hears in.
    claim_hearing: Hearing,
    /// What was last heard in: kept while nobody in particular is spoken to,
    /// so an agent's own voice over playback is judged in their language.
    hearing: Hearing,
    /// A recording for the app itself (an exercise's "say it aloud"), and
    /// what it's heard in: it comes back as text, never to an agent.
    capture: Option<(Vec<f32>, Hearing)>,
    /// What's been said of a turn so far, for a listener who waits through
    /// pauses ([`waits`](Self::waits)).
    held: Option<Held>,
    /// How a turn ends in a conversation held open; by itself, English ends at
    /// a pause and a learner's waits.
    pace: Option<Pace>,
    /// The last of the audio.
    just_now: Recent,
    /// Speech is going on.
    talking: bool,
    /// Where what a learner finishes saying is heard ([`Hearing::Learning`]).
    cloud: Option<Arc<dyn CloudEars>>,
    /// Who is talking, when only the person's voice is heard.
    judge: Option<Box<dyn Judge>>,
    /// The judge, while everyone is heard. It hears along, for positions.
    resting: Option<Box<dyn Judge>>,
    floor: Floor,
    /// The person was said to talk, and not yet to have stopped.
    is_told: bool,
    /// What was said until there has been taken in already.
    taken: u64,
    /// A name heard, waiting for the speech holding it to be judged.
    pending: Option<Pending>,
}

impl Listener {
    pub fn new(models: &Models, timing: Timing, now: Instant) -> Result<Self> {
        let ears = OnDevice {
            wake: Wake::new(models)?,
            asr: recognizer(models, &ASR)?,
            models: models.clone(),
            multi: None,
        };
        Ok(Self::with_ears(Box::new(ears), timing, now))
    }

    /// A listener for conversations held open, whose turns end at `pace`. It
    /// listens for no names, and needs no model for them.
    pub fn held_open(models: &Models, pace: Pace, timing: Timing, now: Instant) -> Result<Self> {
        let ears = OnDevice {
            wake: Wake::nameless(models, pace.look)?,
            asr: recognizer(models, &ASR)?,
            models: models.clone(),
            multi: None,
        };
        Ok(Self::with_ears(Box::new(ears), timing, now).with_pace(pace))
    }

    /// A listener on `ears`.
    pub fn with_ears(ears: Box<dyn Ears>, timing: Timing, now: Instant) -> Self {
        Self {
            ears,
            conversation: Conversation::new(timing, now),
            push_to_talk: None,
            is_unanswered: false,
            transcribing: false,
            barge: Barge::default(),
            said: Said::default(),
            clock: 0,
            lag: 0,
            behind: Duration::ZERO,
            stretch: Stretch::default(),
            named: None,
            named_at: None,
            hearings: HashMap::new(),
            claim_hearing: Hearing::English,
            hearing: Hearing::English,
            capture: None,
            held: None,
            pace: None,
            just_now: Recent::new(REPORT as usize),
            talking: false,
            cloud: None,
            judge: None,
            resting: None,
            floor: Floor::Free,
            is_told: false,
            taken: 0,
            pending: None,
        }
    }

    /// Ends the turns of a conversation held open at `pace`, on ears that end a
    /// stretch of speech at its `look`.
    pub fn with_pace(mut self, pace: Pace) -> Self {
        self.pace = Some(pace);
        self
    }

    /// Hears only the voice `judge` hears as the person's: a name wakes
    /// Desk, and speech is transcribed, only when it is theirs.
    pub fn with_judge(mut self, judge: Box<dyn Judge>) -> Self {
        self.judge = Some(judge);
        // The person's part of what goes on is cut from here.
        self.just_now = Recent::new((MAX_ANEW + PRE_ROLL + DOUBT) as usize);
        self
    }

    /// Listens to everyone, until [`set_judging`](Self::set_judging) says how
    /// the person is told from them.
    pub fn hearing_everyone(mut self) -> Self {
        self.resting = self.judge.take();
        self
    }

    /// Hears only the person from now on, judged at these thresholds, or with
    /// none everyone, where there is a judge at all. What is being said as
    /// that changes is dropped.
    pub fn set_judging(
        &mut self,
        judging: Option<Thresholds>,
        now: Instant,
        out: &mut dyn FnMut(Heard),
    ) {
        let was_judging = self.judge.is_some();
        self.judge = self.judge.take().or(self.resting.take());
        if let (Some(judge), Some(thresholds)) = (&mut self.judge, judging) {
            judge.retune(thresholds);
        }
        if judging.is_none() {
            self.resting = self.judge.take().map(|mut judge| {
                judge.speaking(false);
                judge
            });
        }
        if was_judging != self.judge.is_some() {
            self.drops_turn(now, out);
        }
    }

    /// Whatever is being said comes to nothing, but for what is held to say:
    /// whose that is was never asked.
    fn drops_turn(&mut self, now: Instant, out: &mut dyn FnMut(Heard)) {
        let held = self.held.take();
        let is_begun = held.is_some() || self.talking;
        let was_theirs = held.is_some_and(|held| held.was_theirs());
        self.floor = Floor::Free;
        self.barge.end();
        if self.push_to_talk.is_some() {
            self.is_unanswered |= was_theirs;
            return;
        }
        self.stopped_speaking(out);
        self.ears.reset();
        self.talking = false;
        self.conversation.speech_ended(now);
        if was_theirs {
            out(Heard::Unclear);
        } else if is_begun {
            out(Heard::Nothing);
        }
    }

    /// Hears what learners finish saying with `cloud`.
    pub fn with_cloud(mut self, cloud: Arc<dyn CloudEars>) -> Self {
        self.cloud = Some(cloud);
        self
    }

    /// How pauses are waited through, where one may not be the end of a turn:
    /// in a conversation held open at a pace, or with an agent heard in more
    /// than English, where whoever talks may well be learning the language.
    fn waits(&self) -> Option<Pace> {
        let learner = (!self.claim_hearing.is_english()).then_some(Pace::LEARNER);
        (self.conversation.mode() == ListenMode::Open)
            .then(|| self.pace.or(learner))
            .flatten()
    }

    fn is_paced(&self) -> bool {
        self.pace.is_some() && self.conversation.mode() == ListenMode::Open
    }

    /// Whether the turn `held` is over by now.
    fn is_over(&self, held: &Held, pace: Pace) -> bool {
        let quiet = self.clock.saturating_sub(held.ended);
        let wait = pace.wait(held.is_whole());
        let goes_on = || {
            self.ears.hears_speech()
                || quiet < wait + REPORT && self.level_now() >= held.level * BEGINS_AT
        };
        let is_theirs = || self.talking || self.is_paced() && goes_on();
        quiet >= wait && (matches!(self.floor, Floor::Others(_)) || !is_theirs())
    }

    /// How loud it was at the loudest just now.
    fn level_now(&self) -> f32 {
        let end = self.just_now.end();
        let heard = self.just_now.slice(end.saturating_sub(REPORT), end);
        heard.chunks(LOUDNESS).map(rms).fold(0.0, f32::max)
    }

    /// Settles what is held once speech goes on past what is heard anew:
    /// whose voice it was can't be told for long.
    fn settle_held(&mut self) {
        let goes_on = self.talking || self.ears.hears_speech();
        let clock = self.clock;
        let is_past = |held: &mut Held| clock.saturating_sub(held.span.0) > MAX_ANEW;
        if self.is_paced()
            && goes_on
            && let Some(held) = self.held.take_if(is_past)
        {
            self.held = Some(self.settled(held));
        }
    }

    /// Sends the turn held through pauses once it's been quiet long enough,
    /// or at once when pauses no longer wait (the agent hears English now).
    fn release_held(&mut self, now: Instant, out: &mut dyn FnMut(Heard)) {
        let due = self
            .held
            .as_ref()
            .is_some_and(|h| self.waits().is_none_or(|pace| self.is_over(h, pace)));
        if let Some(held) = due.then(|| self.held.take()).flatten() {
            if self.is_paced() {
                self.finish_turn(held, now, out);
                return;
            }
            tracing::info!(
                seconds = held.samples.len() as f32 / RATE as f32,
                "voice: turn finished after pauses"
            );
            self.finish_segment(
                &held.samples,
                held.start,
                held.named_before,
                Some(held.hearing),
                now,
                out,
            );
        }
    }

    /// How long it is quiet before a stretch of speech is taken to have ended.
    fn look(&self) -> Duration {
        self.pace.map_or(PAUSE, |p| p.look)
    }

    /// Takes in a piece of a turn that ends at a pace, whose last word was
    /// `quiet` ago, `text` if it's already heard. All of the turn is heard again
    /// with it: a word cut by the pause comes whole, and what they say next is
    /// known sooner.
    fn piece(
        &mut self,
        samples: &[f32],
        span: (u64, u64),
        text: Option<String>,
        quiet: Duration,
        now: Instant,
        out: &mut dyn FnMut(Heard),
    ) {
        let looked_at = self
            .clock
            .saturating_sub(samples_of(quiet.saturating_sub(self.look())));
        let ended = now.checked_sub(quiet + self.behind).unwrap_or(now);
        let mut held = match self.held.take() {
            Some(held) if span.1.saturating_sub(held.span.0) <= MAX_ANEW => held,
            Some(held) => self.settled(held),
            None => self.begun(self.stretch.start, false, ended),
        };
        let text = text.filter(|_| held.samples.is_empty());
        held.takes(samples, span, looked_at);
        held.is_someones |= self.stretch.after_quiet || self.stretch.a_person;
        held.words = text.unwrap_or_else(|| self.hear_text_as(&held.samples, held.hearing));
        held.times.ended = ended;
        held.times.words = ended.elapsed();
        tracing::debug!(text = held.words, "voice: heard so far");
        let is_echo = !held.is_someones
            && self.said.may_come_back(self.clock)
            && self.verdict(&held.so_far(), held.start, Cut::Whole) == Verdict::Echo;
        if is_echo {
            tracing::info!("voice: heard our own reply; not sent");
            out(match held.was_theirs() {
                true => Heard::Unclear,
                false => self.unclear(span),
            });
            return;
        }
        let so_far = held.so_far();
        if !so_far.is_empty() && self.is_yours(span) {
            held.is_shown = true;
            out(Heard::Early(so_far));
        }
        self.held = Some(held);
    }

    /// What speech at `span` with no words in it comes to.
    fn unclear(&mut self, span: (u64, u64)) -> Heard {
        match self.is_yours(span) {
            true => Heard::Unclear,
            false => Heard::Ignored,
        }
    }

    fn begun(&self, start: u64, named_before: bool, ended: Instant) -> Held {
        Held {
            samples: Vec::new(),
            start,
            ended: self.clock,
            named_before,
            hearing: self.claim_hearing,
            span: (start, start),
            level: 0.0,
            is_someones: false,
            is_unplaced: false,
            is_shown: false,
            is_broken: false,
            mixed: None,
            words: String::new(),
            settled: None,
            times: TurnTimes {
                ended,
                words: Duration::ZERO,
                decided: Duration::ZERO,
                judged: None,
            },
        }
    }

    /// `held` with what it holds heard for good, if it's the person's: as they
    /// said it, where only their voice is heard.
    fn settled(&mut self, held: Held) -> Held {
        if held.samples.is_empty() {
            return held;
        }
        let ended = held.times.ended;
        let judged = self
            .judge
            .as_mut()
            .map(|j| j.verify(held.span.0, held.span.1, None, true));
        let times = TurnTimes {
            judged: judged.as_ref().map(|_| ended.elapsed()),
            ..held.times
        };
        let mixed = match judged {
            Some(Judged::Mixed { behind }) => Some(behind),
            _ => None,
        };
        let theirs = match judged {
            Some(Judged::Someone | Judged::Mixed { .. }) => None,
            Some(Judged::You { audio, .. }) => Some(self.final_text(&audio, held.hearing)),
            None if held.hearing.learning().is_some() && self.cloud.is_some() => {
                Some(self.final_text(&held.samples, held.hearing))
            }
            None => Some(held.words.clone()),
        };
        let is_gone = theirs.as_ref().is_none_or(|words| words.trim().is_empty());
        let is_anew = theirs.as_ref().is_some_and(|words| *words != held.words);
        Held {
            samples: Vec::new(),
            is_shown: false,
            is_broken: held.is_broken || held.is_shown && is_gone,
            mixed: held.mixed.max(mixed),
            words: String::new(),
            settled: match (held.settled, theirs) {
                (before, Some(words)) => Some(joined(before.as_deref(), &words)),
                (before, None) => before,
            },
            times: TurnTimes {
                words: if is_anew {
                    ended.elapsed()
                } else {
                    times.words
                },
                ..times
            },
            ..held
        }
    }

    /// The turn is over: sent, if it's the person's and has words.
    fn finish_turn(&mut self, held: Held, now: Instant, out: &mut dyn FnMut(Heard)) {
        let decided = held.times.ended.elapsed();
        let Held {
            settled,
            times,
            is_unplaced,
            is_broken,
            mixed,
            ..
        } = self.settled(held);
        if let Some(behind) = mixed {
            // Half of what they said would say something else.
            tracing::info!(behind, "voice: the person among others; not sent");
            out(match behind {
                true => Heard::Lost,
                false => Heard::Unclear,
            });
            return;
        }
        if is_broken {
            tracing::info!("voice: only some of it is the person after all; not sent");
            out(Heard::Unclear);
            return;
        }
        let Some(text) = settled else {
            tracing::info!("voice: not the person; ignored");
            out(Heard::Ignored);
            return;
        };
        if self.judge.is_some() {
            out(Heard::You);
        }
        if is_unplaced {
            self.barged(now, out);
        }
        match self.conversation.transcript(&text, now) {
            Some(said) => {
                out(Heard::Turn(TurnTimes { decided, ..times }));
                out(heard(said));
            }
            None => out(Heard::Unclear),
        }
    }

    /// Ends the turn that's held at a pace, as what ends it isn't a pause.
    fn end_turn(&mut self, now: Instant, out: &mut dyn FnMut(Heard)) {
        if let Some(held) = self.held.take_if(|_| self.pace.is_some()) {
            self.finish_turn(held, now, out);
        }
    }

    /// What each roster name hears in; names not given hear English.
    pub fn set_hearings(&mut self, hearings: HashMap<String, Hearing>) {
        self.hearings = hearings;
        self.load_hearings();
    }

    /// What the conversation holding the microphone hears in.
    pub fn set_claim_hearing(&mut self, hearing: Hearing) {
        tracing::info!(
            ?hearing,
            "voice: the conversation holding the microphone hears"
        );
        self.claim_hearing = hearing;
        self.load_hearings();
    }

    /// Loads (or lets go) the models what's wanted needs, now rather than at
    /// the first thing said; again once a model has been fetched.
    pub fn load_hearings(&mut self) {
        let more = |h: &Hearing| !h.is_english();
        let wanted = more(&self.claim_hearing)
            || self.hearings.values().any(more)
            || self.capture.as_ref().is_some_and(|(_, h)| more(h));
        self.ears.want_multilingual(wanted);
    }

    /// What to hear the next thing said in: the language of whoever it's
    /// for, as best can be told; otherwise whatever was heard last.
    fn hearing(&mut self) -> Hearing {
        let now = match self.conversation.mode() {
            ListenMode::Open | ListenMode::Held => Some(self.claim_hearing),
            ListenMode::Names => match self.conversation.phase() {
                Phase::Named { agent, .. } | Phase::Engaged(agent) => {
                    Some(self.hearings.get(agent).copied().unwrap_or_default())
                }
                Phase::Idle => None,
            },
        };
        if let Some(h) = now {
            self.hearing = h;
        }
        self.hearing
    }

    fn hear_text(&mut self, samples: &[f32]) -> String {
        let hearing = self.hearing();
        self.hear_text_as(samples, hearing)
    }

    fn hear_text_as(&mut self, samples: &[f32], hearing: Hearing) -> String {
        let text = self.ears.transcribe(samples, hearing.on_device());
        self.respelled(text, hearing)
    }

    /// Heard in another language, the name the spotter heard may be spelled
    /// that language's way ("Será" for Sarah).
    fn respelled(&self, text: String, hearing: Hearing) -> String {
        match self.conversation.phase() {
            Phase::Named { agent, .. } if !hearing.is_english() => {
                crate::address::respelled(&text, agent).unwrap_or(text)
            }
            _ => text,
        }
    }

    /// What someone finished saying: a learner's heard in the cloud, or here
    /// when it can't be.
    fn final_text(&mut self, samples: &[f32], hearing: Hearing) -> String {
        if let (Some(language), Some(cloud)) = (hearing.learning(), self.cloud.clone()) {
            let started = Instant::now();
            match cloud.transcribe(samples, language) {
                Ok(text) => {
                    tracing::info!(took = ?started.elapsed(), "voice: heard by OpenAI");
                    return self.respelled(text, hearing);
                }
                Err(e) => tracing::warn!("voice: heard here instead: {e:#}"),
            }
        }
        self.hear_text_as(samples, hearing)
    }

    /// Listens for these names from now on. With none, only push-to-talk works.
    pub fn set_names(&mut self, names: &[String]) -> Result<()> {
        tracing::info!(?names, "voice: listening for names");
        self.ears.set_names(names)
    }

    pub fn names(&self) -> &[String] {
        self.ears.names()
    }

    /// Listens this way from now on (see [`ListenMode`]).
    pub fn set_mode(&mut self, mode: ListenMode, now: Instant) {
        tracing::info!(?mode, "voice: listening");
        if mode != ListenMode::Open
            && let Some(held) = self.held.take()
        {
            self.is_unanswered |= self.push_to_talk.is_some() && held.was_theirs();
            tracing::info!("voice: a turn held through pauses was dropped with the conversation");
        }
        self.conversation.set_mode(mode, now);
        self.named_at = None;
        self.ears.reset_spotter();
    }

    pub fn state(&self) -> VoiceState {
        if self.transcribing {
            return VoiceState::Transcribing;
        }
        if self.conversation.is_speaking() {
            return VoiceState::Speaking;
        }
        match self.conversation.phase() {
            Phase::Idle => VoiceState::Listening { conversation: None },
            Phase::Named { agent, .. } => VoiceState::HeardName {
                agent: agent.clone(),
            },
            Phase::Engaged(agent) => VoiceState::Listening {
                conversation: Some(agent.clone()),
            },
        }
    }

    /// 16 kHz mono microphone audio, in any chunk size.
    pub fn feed(&mut self, samples: &[f32], now: Instant, out: &mut dyn FnMut(Heard)) {
        self.clock += samples.len() as u64;
        self.just_now.push(samples);
        for judge in [&mut self.judge, &mut self.resting].into_iter().flatten() {
            judge.hear(samples);
        }
        if let Some((held, _)) = &mut self.capture {
            let room = MAX_CAPTURE.saturating_sub(held.len());
            held.extend_from_slice(&samples[..samples.len().min(room)]);
            return;
        }
        if let Some(held) = &mut self.push_to_talk {
            held.extend_from_slice(samples);
            return;
        }
        let mut sounds = Vec::new();
        self.ears.feed(samples, &mut |s| sounds.push(s));
        self.barge.hear(samples);
        self.hear(sounds, now, out);
        self.follow_voice(now, out);
        self.settle_held();
        self.weigh(now, out);
        self.release_held(now, out);
        if let Some(notice) = self.judge.as_mut().and_then(|j| j.notice()) {
            out(Heard::Notice(notice));
        }
    }

    /// Ends the input: whatever speech is pending is treated as finished.
    pub fn flush(&mut self, now: Instant, out: &mut dyn FnMut(Heard)) {
        let mut sounds = Vec::new();
        self.ears.flush(&mut |s| sounds.push(s));
        self.hear(sounds, now, out);
        self.end_turn(now, out);
    }

    /// No more audio comes for now: what is being said ends, whatever it breaks
    /// off on, and what comes later begins afresh.
    pub fn cut_off(&mut self, now: Instant, out: &mut dyn FnMut(Heard)) {
        // Cut dead after a word, the recogniser makes up one to go after it.
        self.feed(&[0.0; SPEECH_RATE as usize / 10], now, out);
        self.flush(now, out);
        // The voice activity model would go on hearing someone talk.
        self.ears.reset();
        self.floor = Floor::Free;
        self.tells(false, out);
    }

    /// Whether it is asked whose the speech going on is.
    fn follows_voice(&self) -> bool {
        self.judge.is_some() && self.is_paced()
    }

    /// Says whether the person talks, if that isn't known yet.
    fn tells(&mut self, talks: bool, out: &mut dyn FnMut(Heard)) {
        if std::mem::replace(&mut self.is_told, talks) != talks {
            out(Heard::Speaking(talks));
        }
    }

    /// Whose the speech going on is by now. Others may talk on for long after
    /// the person stopped: what was theirs is cut out then, and their turn ends
    /// as at a pause.
    fn follow_voice(&mut self, now: Instant, out: &mut dyn FnMut(Heard)) {
        let goes_on = self.talking || self.ears.hears_speech();
        let since = self.floor.since().filter(|_| goes_on);
        let (Some(since), Some(judge), true) = (since, &self.judge, self.follows_voice()) else {
            return;
        };
        match judge.heard_you(since) {
            Some(until) if self.clock.saturating_sub(until) < GONE_QUIET => {
                self.floor = Floor::Theirs(since);
                self.tells(true, out);
            }
            Some(until) => {
                self.floor = Floor::Others(until);
                self.tells(false, out);
                self.cut(until, now, out);
            }
            None if self.clock.saturating_sub(since) >= DOUBT
                && !matches!(self.floor, Floor::Others(_)) =>
            {
                self.floor = Floor::Others(since);
                self.tells(false, out);
                if self.held.is_none() {
                    out(Heard::Ignored);
                }
            }
            _ => {}
        }
    }

    /// Takes in what the person said until `until`, over which others talk on.
    fn cut(&mut self, until: u64, now: Instant, out: &mut dyn FnMut(Heard)) {
        if !self.conversation.wants_transcript() {
            return;
        }
        let span = (self.untaken(self.stretch.start), until);
        self.taken = until;
        let samples = self.just_now.slice(span.0, span.1);
        if samples.is_empty() {
            return;
        }
        let quiet = self.clock.saturating_sub(until);
        let quiet = Duration::from_secs_f64(quiet as f64 / f64::from(SPEECH_RATE));
        if !self.conversation.is_speaking() {
            self.piece(&samples, span, None, quiet, now, out);
        } else if let Some((theirs, _)) = self.theirs(span) {
            self.segment(&theirs, span, Who::Unchecked, quiet, now, out);
        } else {
            out(Heard::Ignored);
        }
    }

    /// Where a stretch of speech begun at `start` is heard from: a little
    /// before, but for what was taken in already.
    fn untaken(&self, start: u64) -> u64 {
        start.saturating_sub(PRE_ROLL).max(self.taken)
    }

    fn hear(&mut self, sounds: Vec<Sound>, now: Instant, out: &mut dyn FnMut(Heard)) {
        for sound in sounds {
            match sound {
                Sound::Name(name) => {
                    if self.conversation.is_speaking() {
                        self.named = Some(name);
                        continue;
                    }
                    if self.judge.is_some() {
                        let at = self.clock;
                        self.pending = Some(Pending { name, at, now });
                        continue;
                    }
                    self.wake(&name, now, self.clock);
                }
                Sound::SpeechStarted => {
                    tracing::info!("voice: speech started");
                    if let Some(judge) = &mut self.judge {
                        judge.speaking(true);
                    }
                    self.talking = true;
                    let start = self.clock.saturating_sub(ONSET_LATE);
                    if self.follows_voice() {
                        self.floor = Floor::Unknown(self.untaken(start));
                    }
                    // While Desk speaks, whoever talks has to be the person first.
                    if !(self.follows_voice() && self.conversation.is_speaking()) {
                        self.is_told = false;
                        self.tells(true, out);
                    }
                    self.conversation.speech_started(now);
                    self.barge.begin();
                    self.stretch = Stretch {
                        start,
                        after_quiet: self.said.quiet_at(start),
                        a_person: false,
                    };
                }
                Sound::Segment(samples) => {
                    self.talking = false;
                    // The voice model may go straight on, with no new report.
                    let goes_on = self.follows_voice() && self.ears.hears_speech();
                    if let Some(judge) = &mut self.judge {
                        judge.speaking(goes_on);
                    }
                    let back = self.ears.take_span();
                    let (from, to) = back.unwrap_or((samples.len() as u64, 0));
                    let span = (
                        self.clock.saturating_sub(from),
                        self.clock.saturating_sub(to),
                    );
                    let floor = self.floor;
                    self.floor = match floor {
                        _ if !goes_on => Floor::Free,
                        Floor::Others(_) => Floor::Others(span.1),
                        _ => Floor::Unknown(span.1),
                    };
                    if !self.follows_voice() {
                        self.is_told = false;
                        out(Heard::Speaking(false));
                    } else if !goes_on {
                        self.tells(false, out);
                    }
                    let who = self.who(span);
                    self.name_spoken(&who);
                    self.conversation.speech_ended(now);
                    self.barge.end();
                    tracing::info!(
                        seconds = samples.len() as f32 / RATE as f32,
                        transcribe = self.conversation.wants_transcript(),
                        "voice: speech ended"
                    );
                    let already = self.taken.saturating_sub(span.0) as usize;
                    let rest = samples.get(already..).unwrap_or_default();
                    let span = (span.0.max(self.taken), span.1);
                    if !matches!(floor, Floor::Others(_)) {
                        self.segment(rest, span, who, self.look(), now, out);
                    } else {
                        // A word is too short to be noticed as others talk on.
                        match self.theirs(span) {
                            Some((_, from)) if self.is_stale(from) => {
                                tracing::info!("{TOO_LATE}");
                                out(Heard::Unclear);
                            }
                            Some((theirs, _)) => {
                                self.segment(&theirs, span, who, self.look(), now, out);
                            }
                            None => {}
                        }
                        self.taken = span.1;
                    }
                    self.stretch = Stretch {
                        start: self.clock,
                        ..Stretch::default()
                    };
                }
            }
        }
    }

    /// Whether the segment that lay at `from` to `to` is the person's, if
    /// anything would act on it: a turn that ends at a pace is judged whole.
    fn who(&mut self, (from, to): (u64, u64)) -> Who {
        let wanted = !self.is_paced()
            && (self.pending.is_some()
                || self.conversation.wants_transcript()
                || self.conversation.is_speaking());
        let Some(judge) = self.judge.as_mut().filter(|_| wanted) else {
            return Who::Unchecked;
        };
        let lead = self
            .pending
            .as_ref()
            .map(|p| p.at.saturating_sub(NAME_AUDIO))
            .filter(|at| *at < from);
        match judge.verify(from, to, lead, true) {
            Judged::You { audio, .. } => Who::You(audio),
            Judged::Someone | Judged::Mixed { .. } => Who::Someone,
        }
    }

    /// Acts on a name held, now that the speech holding it is judged: only the
    /// person's wakes Desk.
    fn name_spoken(&mut self, who: &Who) {
        let Some(Pending { name, at, now }) = self.pending.take() else {
            return;
        };
        if matches!(who, Who::Someone) {
            tracing::info!("voice: someone else said a name; ignored");
        } else {
            self.wake(&name, now, at);
        }
    }

    /// Whether the last `len` samples of audio are the person's (or nobody is
    /// judging), without counting them as heard.
    fn is_you(&mut self, len: usize) -> bool {
        let to = self.clock;
        self.is_yours((to.saturating_sub(len as u64), to))
    }

    /// What of `[from, to)` is the person's, where that is asked, and where it
    /// began.
    fn theirs(&mut self, (from, to): (u64, u64)) -> Option<(Vec<f32>, u64)> {
        match self.judge.as_mut()?.verify(from, to, None, false) {
            Judged::You { audio, from } => Some((audio, from)),
            Judged::Someone | Judged::Mixed { .. } => None,
        }
    }

    /// Whether what began at `from` did so too long ago to be acted on.
    fn is_stale(&self, from: u64) -> bool {
        (self.clock + samples_of(self.behind)).saturating_sub(from) > STALE
    }

    fn is_yours(&mut self, (from, to): (u64, u64)) -> bool {
        self.judge
            .as_mut()
            .is_none_or(|j| matches!(j.verify(from, to, None, false), Judged::You { .. }))
    }

    /// A finished stretch of speech, whose last word was `quiet` ago. Over
    /// playback it's judged first, whether or not anything would be done with its
    /// words: until now, it hasn't been shown to be anyone.
    fn segment(
        &mut self,
        samples: &[f32],
        span: (u64, u64),
        who: Who,
        quiet: Duration,
        now: Instant,
        out: &mut dyn FnMut(Heard),
    ) {
        let samples = match who {
            Who::You(ref kept) => {
                out(Heard::You);
                kept.as_slice()
            }
            Who::Someone => {
                tracing::info!("voice: not the person; ignored");
                self.named = None;
                self.named_at = None;
                out(Heard::Ignored);
                return;
            }
            Who::Unchecked => samples,
        };
        let start = self.stretch.start;
        let named_before = self
            .named_at
            .take()
            .is_some_and(|at| at < start && start - at <= NAME_LEAD);
        if self.conversation.is_speaking() {
            let text = self.hear_text(samples);
            tracing::info!(text, "voice: transcribed over playback");
            let verdict = self.verdict(&text, self.stretch.start, Cut::Whole);
            if verdict != Verdict::Person {
                tracing::info!(why = verdict.name(), "voice: not a barge-in");
                self.named = None;
                if self.is_paced() && self.held.is_none() {
                    out(self.unclear(span));
                }
                return;
            }
            if self.is_paced() {
                let is_placed = self.is_yours(span);
                if is_placed {
                    self.barged(now, out);
                }
                self.piece(samples, span, Some(text), quiet, now, out);
                if let Some(held) = &mut self.held {
                    held.is_unplaced |= !is_placed;
                }
                return;
            }
            self.barged(now, out);
            self.named_at = None;
            // Judged here; a learner's words are heard as they are otherwise.
            let hearing = self.hearing();
            let text = if hearing.learning().is_some() {
                self.final_text(samples, hearing)
            } else {
                text
            };
            if let Some(t) = self.conversation.transcript(&text, now) {
                out(heard(t));
            }
            return;
        }
        if !self.conversation.wants_transcript() {
            return;
        }
        if self.is_paced() {
            self.piece(samples, span, None, quiet, now, out);
            return;
        }
        if self.waits().is_some() {
            let mut held = self
                .held
                .take()
                .unwrap_or_else(|| self.begun(start, named_before, now));
            held.takes(samples, span, self.clock);
            self.held = Some(held);
            tracing::info!("voice: waiting in case there's more");
            return;
        }
        self.release_held(now, out);
        self.finish_segment(samples, start, named_before, None, now, out);
    }

    /// What was said, heard: sent unless it was our own reply coming back.
    fn finish_segment(
        &mut self,
        samples: &[f32],
        start: u64,
        named_before: bool,
        hearing: Option<Hearing>,
        now: Instant,
        out: &mut dyn FnMut(Heard),
    ) {
        let text = self.transcribe(samples, hearing, out);
        if self.said.may_come_back(self.clock)
            && self.verdict(&text, start, Cut::Whole) == Verdict::Echo
        {
            tracing::info!("voice: heard our own reply; not sent");
            return;
        }
        if named_before {
            self.conversation.named_before_speech();
        }
        if let Some(t) = self.conversation.transcript(&text, now) {
            out(heard(t));
        }
    }

    /// What `text`, heard since `since` in the stretch going on and `cut` from
    /// it so, is: by when it began, then by its words, then for a word or two by
    /// how loud it was.
    fn verdict(&self, text: &str, since: u64, cut: Cut) -> Verdict {
        let playing = if self.stretch.after_quiet || self.stretch.a_person {
            String::new()
        } else {
            self.said.around(since)
        };
        match judge(text, &playing, cut) {
            Verdict::Fragment if self.barge.above_playback() => Verdict::Person,
            Verdict::Fragment => Verdict::Echo,
            verdict => verdict,
        }
    }

    /// Whether the speech going on over playback is someone talking, once
    /// there's enough of it to tell. Stops playback without waiting for them
    /// to finish. A fraction of a second of its own voice can transcribe as
    /// anything ("the nightly build" came out "the night we did"), so it takes
    /// two looks at it in a row.
    fn weigh(&mut self, now: Instant, out: &mut dyn FnMut(Heard)) {
        if !self.conversation.is_speaking() || !self.barge.due() {
            return;
        }
        let audio = self.ears.since_onset(JUDGED);
        let text = self.hear_text(&audio);
        let since = self
            .stretch
            .start
            .max(self.clock.saturating_sub(JUDGED as u64));
        let verdict = self.verdict(&text, since, Cut::Look);
        if verdict != Verdict::Person {
            tracing::debug!(why = verdict.name(), "voice: not a barge-in yet");
            self.barge.rejected(verdict);
        } else if !self.is_you(audio.len()) {
            tracing::debug!("voice: not the person; not a barge-in yet");
            self.barge.rejected(Verdict::Noise);
        } else if self.barge.convinced() {
            self.barged(now, out);
        }
    }

    fn barged(&mut self, now: Instant, out: &mut dyn FnMut(Heard)) {
        if self.conversation.interrupted() {
            self.said.over(self.heard_until());
            self.stretch.a_person = true;
            out(Heard::BargeIn);
            if let Some(name) = self.named.take() {
                self.wake(&name, now, self.clock);
            }
        }
    }

    /// The spotter heard `name`, at `at` in the audio.
    fn wake(&mut self, name: &str, now: Instant, at: u64) {
        let accepted = self.conversation.keyword(name, now);
        tracing::info!(name, accepted, "voice: heard a name");
        // A rejected name leaves one heard before it as it was.
        if accepted {
            self.named_at = Some(at);
        }
    }

    fn transcribe(
        &mut self,
        samples: &[f32],
        hearing: Option<Hearing>,
        out: &mut dyn FnMut(Heard),
    ) -> String {
        self.transcribing = true;
        out(Heard::Transcribing);
        let hearing = hearing.unwrap_or_else(|| self.hearing());
        let text = self.final_text(samples, hearing);
        self.transcribing = false;
        tracing::info!(text, "voice: transcribed");
        text
    }

    /// The ears were reset while someone spoke: no segment will say they
    /// stopped, so it's said here.
    fn stopped_speaking(&mut self, out: &mut dyn FnMut(Heard)) {
        self.floor = Floor::Free;
        if self.follows_voice() {
            self.tells(false, out);
        } else if self.talking {
            out(Heard::Speaking(false));
        }
    }

    /// Held: audio goes to push-to-talk instead of the wake path. Returns
    /// true when that interrupts playback.
    pub fn start_push_to_talk(&mut self, now: Instant) -> bool {
        if self.push_to_talk.is_some() {
            return false;
        }
        self.push_to_talk = Some(Vec::new());
        self.named_at = None;
        self.conversation.speech_started(now);
        let interrupted = self.conversation.interrupted();
        if interrupted {
            self.said.over(self.heard_until());
        }
        interrupted
    }

    /// Released: transcribe what was held and send it.
    pub fn finish_push_to_talk(&mut self, now: Instant, out: &mut dyn FnMut(Heard)) {
        let Some(held) = self.released(now, out) else {
            return;
        };
        if held.len() < SPEECH_RATE as usize / 4 {
            out(Heard::Nothing);
            return;
        }
        let text = self.transcribe(&held, None, out);
        let names = self.names().to_vec();
        match self.conversation.push_to_talk(&text, &names, now) {
            Some(u) => out(Heard::Utterance(u)),
            None => out(Heard::Nothing),
        }
    }

    /// Released, and what was held isn't wanted.
    pub fn drop_push_to_talk(&mut self, now: Instant, out: &mut dyn FnMut(Heard)) {
        if self.released(now, out).is_some() {
            out(Heard::Nothing);
        }
    }

    fn released(&mut self, now: Instant, out: &mut dyn FnMut(Heard)) -> Option<Vec<f32>> {
        let held = self.push_to_talk.take()?;
        self.conversation.speech_ended(now);
        self.ears.reset();
        self.stopped_speaking(out);
        if std::mem::take(&mut self.is_unanswered) {
            out(Heard::Unclear);
        }
        self.end_turn(now, out);
        Some(held)
    }

    /// Starts recording for the app, heard as `hearing`: what's said until
    /// [`finish_capture`](Self::finish_capture) goes nowhere else. True when
    /// it cut off something being said, which should stop.
    pub fn start_capture(&mut self, hearing: Hearing, now: Instant) -> bool {
        if self.capture.is_some() {
            return false;
        }
        tracing::info!(?hearing, "voice: recording for the app");
        self.capture = Some((Vec::new(), hearing));
        self.load_hearings();
        self.named_at = None;
        self.conversation.speech_started(now);
        let interrupted = self.conversation.interrupted();
        if interrupted {
            self.said.over(self.heard_until());
        }
        interrupted
    }

    /// Ends the recording: what was said, if `keep` and anything was, else
    /// `None`.
    pub fn finish_capture(
        &mut self,
        keep: bool,
        now: Instant,
        out: &mut dyn FnMut(Heard),
    ) -> Option<String> {
        let (held, hearing) = self.capture.take()?;
        self.conversation.speech_ended(now);
        self.ears.reset();
        self.stopped_speaking(out);
        let text = (keep && held.len() >= SPEECH_RATE as usize / 4).then(|| {
            let text = match (hearing.learning(), self.cloud.clone()) {
                (Some(language), Some(cloud)) => cloud
                    .transcribe(&held, language)
                    .inspect_err(|e| tracing::warn!("voice: heard here instead: {e:#}"))
                    .ok(),
                _ => None,
            }
            .unwrap_or_else(|| self.ears.transcribe(&held, hearing.on_device()));
            tracing::info!(text, "voice: transcribed for the app");
            text
        });
        self.load_hearings();
        text.filter(|t| !t.trim().is_empty())
    }

    /// Something is about to be said.
    pub fn speaking(&mut self) {
        if !self.conversation.is_speaking() {
            self.barge.reset();
            self.named = None;
            self.named_at = None;
        }
        self.conversation.speaking();
    }

    /// `sentence` has gone to the speaker, after whatever it already has (empty
    /// for audio already made).
    pub fn playing(&mut self, sentence: &str) {
        self.said.playing(sentence);
    }

    /// How far the audio it's fed next is behind the microphone: as far as
    /// the last of it took to hear.
    pub fn set_behind(&mut self, behind: Duration) {
        self.behind = behind;
    }

    /// How long what's played may still be reaching the microphone once the
    /// speaker says it's done.
    pub fn set_lag(&mut self, lag: std::time::Duration) {
        self.lag = (lag.as_secs_f64() * f64::from(SPEECH_RATE)) as u64;
    }

    /// Where in the microphone's audio what has played so far will have
    /// stopped coming in.
    fn heard_until(&self) -> u64 {
        self.clock + self.lag
    }

    /// The speaker has finished the sentence it was on.
    pub fn played(&mut self) {
        self.said.finished(self.heard_until());
    }

    /// Playback ended, with a reply in it when `replied`; our own voice is
    /// still in the spotter's context, so it starts afresh.
    pub fn spoken(&mut self, now: Instant, replied: bool) {
        self.conversation.spoken(now, replied);
        self.said.over(self.heard_until());
        self.ears.reset_spotter();
    }

    /// True when the conversation just ended for silence.
    pub fn tick(&mut self, now: Instant) -> bool {
        self.conversation.tick(now)
    }
}

/// The last stretch of microphone audio, by absolute sample index.
pub(crate) struct Recent {
    samples: VecDeque<f32>,
    end: u64,
    capacity: usize,
}

impl Recent {
    pub(crate) fn new(capacity: usize) -> Self {
        Self {
            samples: VecDeque::with_capacity(capacity),
            end: 0,
            capacity,
        }
    }

    pub(crate) fn push(&mut self, samples: &[f32]) {
        self.samples.extend(samples);
        self.end += samples.len() as u64;
        let excess = self.samples.len().saturating_sub(self.capacity);
        self.samples.drain(..excess);
    }

    /// Samples `[from, to)`, or nothing when that range is no longer held.
    pub(crate) fn slice(&self, from: u64, to: u64) -> Vec<f32> {
        let start = self.end - self.samples.len() as u64;
        if from < start || to > self.end || from >= to {
            return Vec::new();
        }
        self.samples
            .range((from - start) as usize..(to - start) as usize)
            .copied()
            .collect()
    }

    /// Where the audio held so far ends.
    pub(crate) fn end(&self) -> u64 {
        self.end
    }

    fn clear(&mut self) {
        self.samples.clear();
        self.end = 0;
    }
}

/// Speech made on this computer.
pub trait LocalSpeech: Send + Sync {
    /// `text` in the voice `voice` (an id; the default for none or an unknown
    /// one) at `speed` (its own pace for none), or `None` when it can't be
    /// said.
    fn synthesize(&self, text: &str, voice: Option<&str>, speed: Option<f32>) -> Option<Audio>;
}

impl LocalSpeech for Speaker {
    fn synthesize(&self, text: &str, voice: Option<&str>, speed: Option<f32>) -> Option<Audio> {
        Speaker::synthesize(self, text, voice, speed)
    }
}

/// The pace Kokoro is asked for: `speed` within 0.5–2.0, and its own pace
/// for none, or for one that isn't above zero.
fn kokoro_speed(speed: Option<f32>) -> f32 {
    speed
        .filter(|s| s.is_finite() && *s > 0.0)
        .map_or(1.0, |s| s.clamp(0.5, 2.0))
}

/// Kokoro v1.0 on this computer, in any of its English voices.
pub struct Speaker {
    tts: std::sync::Mutex<OfflineTts>,
    rate: u32,
}

impl Speaker {
    pub fn new(models: &Models) -> Result<Self> {
        let config = OfflineTtsConfig {
            model: OfflineTtsModelConfig {
                kokoro: OfflineTtsKokoroModelConfig {
                    model: Some(models.file_str(&TTS, "model.int8.onnx")),
                    voices: Some(models.file_str(&TTS, "voices.bin")),
                    tokens: Some(models.file_str(&TTS, "tokens.txt")),
                    lexicon: Some(models.file_str(&TTS, "lexicon-en-us.txt")),
                    length_scale: 1.0,
                    ..Default::default()
                },
                num_threads: 2,
                ..Default::default()
            },
            ..Default::default()
        };
        let tts =
            OfflineTts::create(&config).ok_or_else(|| eyre!("couldn't load the speech model"))?;
        let rate = tts.sample_rate().max(0) as u32;
        Ok(Self {
            tts: std::sync::Mutex::new(tts),
            rate,
        })
    }

    pub fn sample_rate(&self) -> u32 {
        self.rate
    }

    /// `text` in the Kokoro voice `voice` (an id like `af_heart`; the
    /// default for none or an unknown one), at `speed`.
    pub fn synthesize(&self, text: &str, voice: Option<&str>, speed: Option<f32>) -> Option<Audio> {
        let config = GenerationConfig {
            sid: kokoro_speaker(voice),
            speed: kokoro_speed(speed),
            ..Default::default()
        };
        let tts = self.tts.lock().ok()?;
        let audio = tts.generate_with_config(text, &config, None::<fn(&[f32], f32) -> bool>)?;
        Some(Audio {
            samples: audio.samples().to_vec(),
            rate: self.rate,
        })
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    mod turns;

    const SECOND: u64 = SPEECH_RATE as u64;

    #[test]
    fn kokoro_speaks_at_the_voices_speed_within_its_range() {
        assert_eq!(kokoro_speed(Some(0.75)), 0.75);
        assert_eq!(kokoro_speed(Some(1.5)), 1.5);
        assert_eq!(kokoro_speed(Some(0.2)), 0.5);
        assert_eq!(kokoro_speed(Some(3.0)), 2.0);
        for own_pace in [None, Some(0.0), Some(-1.0), Some(f32::NAN)] {
            assert_eq!(kokoro_speed(own_pace), 1.0, "{own_pace:?}");
        }
    }

    /// Ears that hear what they're told to, when they're told to.
    #[derive(Default)]
    pub(crate) struct Told {
        sounds: Vec<Sound>,
        says: String,
        /// What each transcription was asked to hear in.
        heard_in: Vec<Hearing>,
        /// Whether the multilingual model was last wanted loaded.
        multilingual: Option<bool>,
        /// How much audio each transcription was given.
        transcribed: Vec<usize>,
    }
    struct ToldEars(std::sync::Arc<std::sync::Mutex<Told>>);

    impl Ears for ToldEars {
        fn feed(&mut self, _samples: &[f32], out: &mut dyn FnMut(Sound)) {
            self.0.lock().unwrap().sounds.drain(..).for_each(out);
        }
        fn flush(&mut self, _out: &mut dyn FnMut(Sound)) {}
        fn set_names(&mut self, _names: &[String]) -> Result<()> {
            Ok(())
        }
        fn names(&self) -> &[String] {
            &[]
        }
        fn since_onset(&self, _max: usize) -> Vec<f32> {
            Vec::new()
        }
        fn reset(&mut self) {}
        fn reset_spotter(&self) {}
        fn want_multilingual(&mut self, wanted: bool) {
            self.0.lock().unwrap().multilingual = Some(wanted);
        }
        fn transcribe(&mut self, samples: &[f32], hearing: Hearing) -> String {
            let mut told = self.0.lock().unwrap();
            told.heard_in.push(hearing);
            told.transcribed.push(samples.len());
            told.says.clone()
        }
    }

    /// A stretch of `frames` frames at `level`, transcribing as `says`, over a
    /// sentence playing whose echo has been measured at 0.05.
    fn over_playback(level: f32, frames: usize, says: &str) -> Vec<Heard> {
        over_playback_to(level, frames, says, |l| l)
    }

    /// [`over_playback`], to a listener `made` so.
    fn over_playback_to(
        level: f32,
        frames: usize,
        says: &str,
        made: impl FnOnce(Listener) -> Listener,
    ) -> Vec<Heard> {
        let told = std::sync::Arc::new(std::sync::Mutex::new(Told::default()));
        let now = Instant::now();
        let mut listener = made(Listener::with_ears(
            Box::new(ToldEars(told.clone())),
            Timing::default(),
            now,
        ));
        listener.set_mode(ListenMode::Open, now);
        listener.speaking();
        listener.playing("Two tests timed out again.");
        let mut heard = Vec::new();
        let frame = |at: f32| vec![at; VAD_WINDOW];
        for _ in 0..60 {
            listener.feed(&frame(0.05), now, &mut but_speaking(&mut heard));
        }
        told.lock().unwrap().says = says.to_string();
        told.lock().unwrap().sounds.push(Sound::SpeechStarted);
        for _ in 0..frames {
            listener.feed(&frame(level), now, &mut but_speaking(&mut heard));
        }
        told.lock()
            .unwrap()
            .sounds
            .push(Sound::Segment(frame(level)));
        listener.feed(&frame(0.05), now, &mut but_speaking(&mut heard));
        heard
    }

    /// Ears that report `sounds` one frame at a time, transcribing as `says`.
    fn listening(sounds: Vec<Vec<Sound>>, says: &str) -> (Listener, Vec<Heard>) {
        let told = std::sync::Arc::new(std::sync::Mutex::new(Told {
            says: says.into(),
            ..Told::default()
        }));
        let now = Instant::now();
        let mut listener =
            Listener::with_ears(Box::new(ToldEars(told.clone())), Timing::default(), now);
        let mut heard = Vec::new();
        for frame in sounds {
            told.lock().unwrap().sounds.extend(frame);
            listener.feed(&[0.1; VAD_WINDOW], now, &mut but_speaking(&mut heard));
        }
        (listener, heard)
    }

    /// Collects what the listener says into `heard`, but for someone
    /// starting or stopping speaking (seen in
    /// `someone_starting_and_stopping_speaking_is_said_as_it_happens`).
    fn but_speaking(heard: &mut Vec<Heard>) -> impl FnMut(Heard) + '_ {
        |h| {
            if !matches!(h, Heard::Speaking(_)) {
                heard.push(h);
            }
        }
    }

    #[test]
    fn speech_cut_short_by_push_to_talk_is_said_to_have_stopped() {
        let (mut listener, told) = told_listener("Status?");
        let mut heard = Vec::new();
        told.lock().unwrap().sounds.push(Sound::SpeechStarted);
        listener.feed(&[0.1; VAD_WINDOW], Instant::now(), &mut |h| heard.push(h));
        listener.start_push_to_talk(Instant::now());
        listener.finish_push_to_talk(Instant::now(), &mut |h| heard.push(h));
        assert_eq!(heard[..2], [Heard::Speaking(true), Heard::Speaking(false)]);
    }

    #[test]
    fn someone_starting_and_stopping_speaking_is_said_as_it_happens() {
        let (mut listener, told) = told_listener("Status?");
        let mut heard = Vec::new();
        for frame in [
            vec![Sound::SpeechStarted],
            vec![Sound::Segment(vec![0.1; VAD_WINDOW])],
        ] {
            told.lock().unwrap().sounds.extend(frame);
            listener.feed(&[0.1; VAD_WINDOW], Instant::now(), &mut |h| heard.push(h));
        }
        let speaking: Vec<&Heard> = heard
            .iter()
            .filter(|h| matches!(h, Heard::Speaking(_)))
            .collect();
        assert_eq!(speaking, [&Heard::Speaking(true), &Heard::Speaking(false)]);
    }

    fn silence(frames: usize) -> impl Iterator<Item = Vec<Sound>> {
        std::iter::repeat_n(Vec::new(), frames)
    }

    fn robin(text: &str) -> Heard {
        Heard::Utterance(Utterance::new(Some("Robin".into()), text))
    }

    /// A listener on told ears, and the ears.
    pub(crate) fn told_listener(says: &str) -> (Listener, std::sync::Arc<std::sync::Mutex<Told>>) {
        let told = std::sync::Arc::new(std::sync::Mutex::new(Told {
            says: says.into(),
            ..Told::default()
        }));
        let listener = Listener::with_ears(
            Box::new(ToldEars(told.clone())),
            Timing::default(),
            Instant::now(),
        );
        (listener, told)
    }

    /// Feeds `sounds` a frame each, returning what was heard.
    fn hear(
        listener: &mut Listener,
        told: &std::sync::Mutex<Told>,
        sounds: Vec<Vec<Sound>>,
    ) -> Vec<Heard> {
        let mut heard = Vec::new();
        for frame in sounds {
            told.lock().unwrap().sounds.extend(frame);
            listener.feed(
                &[0.1; VAD_WINDOW],
                Instant::now(),
                &mut but_speaking(&mut heard),
            );
        }
        heard
    }

    fn named(name: &str) -> Vec<Vec<Sound>> {
        vec![
            vec![Sound::Name(name.into()), Sound::SpeechStarted],
            vec![Sound::Segment(vec![0.1; VAD_WINDOW])],
        ]
    }

    #[test]
    fn an_agent_named_is_heard_in_their_own_language() {
        let (mut listener, told) = told_listener("Sarah, como se diz prazo?");
        listener.set_hearings(HashMap::from([
            ("Sarah".into(), Hearing::Multilingual),
            ("Robin".into(), Hearing::English),
        ]));
        assert_eq!(told.lock().unwrap().multilingual, Some(true));
        let heard = hear(&mut listener, &told, named("Sarah"));
        assert_eq!(
            heard.last(),
            Some(&Heard::Utterance(Utterance::new(
                Some("Sarah".into()),
                "como se diz prazo?"
            )))
        );
        assert_eq!(told.lock().unwrap().heard_in, [Hearing::Multilingual]);

        let (mut listener, told) = told_listener("Robin, status?");
        listener.set_hearings(HashMap::from([
            ("Sarah".into(), Hearing::Multilingual),
            ("Robin".into(), Hearing::English),
        ]));
        hear(&mut listener, &told, named("Robin"));
        assert_eq!(told.lock().unwrap().heard_in, [Hearing::English]);
    }

    fn piece() -> Vec<Vec<Sound>> {
        vec![
            vec![Sound::SpeechStarted],
            vec![Sound::Segment(vec![0.1; VAD_WINDOW])],
        ]
    }

    fn quiet(seconds: f32) -> Vec<Vec<Sound>> {
        let frames = (SPEECH_RATE as f32 * seconds / VAD_WINDOW as f32).ceil() as usize;
        std::iter::repeat_n(Vec::new(), frames).collect()
    }

    #[test]
    fn a_learner_thinking_mid_sentence_is_heard_as_one_turn() {
        let (mut listener, told) = told_listener("Eu não vou trabalhar hoje.");
        listener.set_mode(ListenMode::Open, Instant::now());
        listener.set_claim_hearing(Hearing::Multilingual);
        let mut heard = hear(&mut listener, &told, piece());
        heard.extend(hear(&mut listener, &told, quiet(1.0)));
        assert!(
            heard.is_empty(),
            "sent before the pause was over: {heard:?}"
        );
        heard.extend(hear(&mut listener, &told, piece()));
        heard.extend(hear(&mut listener, &told, quiet(1.0)));
        assert!(heard.is_empty(), "{heard:?}");
        heard.extend(hear(&mut listener, &told, quiet(0.5)));
        assert_eq!(
            heard,
            [
                Heard::Transcribing,
                Heard::Utterance(Utterance::new(None, "Eu não vou trabalhar hoje."))
            ]
        );
        assert_eq!(told.lock().unwrap().heard_in, [Hearing::Multilingual]);
    }

    #[test]
    fn an_english_conversation_takes_its_turn_at_once() {
        let (mut listener, told) = told_listener("Status?");
        listener.set_mode(ListenMode::Open, Instant::now());
        let heard = hear(&mut listener, &told, piece());
        assert_eq!(
            heard,
            [
                Heard::Transcribing,
                Heard::Utterance(Utterance::new(None, "Status?"))
            ]
        );
    }

    #[test]
    fn a_turn_held_through_a_pause_goes_with_the_conversation() {
        let (mut listener, told) = told_listener("Eu vou");
        listener.set_mode(ListenMode::Open, Instant::now());
        listener.set_claim_hearing(Hearing::Multilingual);
        hear(&mut listener, &told, piece());
        listener.set_mode(ListenMode::Names, Instant::now());
        assert!(hear(&mut listener, &told, quiet(3.0)).is_empty());
    }

    /// Cloud ears that hear `says`, or fail; and what they were asked.
    struct Cloud {
        says: eyre::Result<&'static str>,
        asked: std::sync::Mutex<Vec<crate::voices::Language>>,
    }
    impl CloudEars for Cloud {
        fn transcribe(
            &self,
            _samples: &[f32],
            language: crate::voices::Language,
        ) -> Result<String> {
            self.asked.lock().unwrap().push(language);
            match &self.says {
                Ok(t) => Ok(t.to_string()),
                Err(e) => Err(eyre!("{e}")),
            }
        }
    }

    fn cloud(says: eyre::Result<&'static str>) -> Arc<Cloud> {
        Arc::new(Cloud {
            says,
            asked: Default::default(),
        })
    }

    const LEARNING: Hearing = Hearing::Learning(crate::voices::Language::BrazilianPortuguese);

    /// A learner's turn, said with a pause in it, to `cloud`.
    fn learners_turn(cloud: Arc<Cloud>) -> (Vec<Heard>, std::sync::Arc<std::sync::Mutex<Told>>) {
        let (listener, told) = told_listener("You now vo travel her hoj.");
        let mut listener = listener.with_cloud(cloud);
        listener.set_mode(ListenMode::Open, Instant::now());
        listener.set_claim_hearing(LEARNING);
        let mut heard = hear(&mut listener, &told, piece());
        heard.extend(hear(&mut listener, &told, quiet(1.0)));
        heard.extend(hear(&mut listener, &told, piece()));
        heard.extend(hear(&mut listener, &told, quiet(2.0)));
        (heard, told)
    }

    #[test]
    fn a_learners_turn_is_heard_in_the_cloud_told_what_they_learn() {
        let ears = cloud(Ok("Eu não vou trabalhar hoje."));
        let (heard, told) = learners_turn(ears.clone());
        assert_eq!(
            heard,
            [
                Heard::Transcribing,
                Heard::Utterance(Utterance::new(None, "Eu não vou trabalhar hoje."))
            ]
        );
        assert_eq!(
            *ears.asked.lock().unwrap(),
            [crate::voices::Language::BrazilianPortuguese]
        );
        let told = told.lock().unwrap();
        assert!(
            told.heard_in.is_empty(),
            "heard here too: {:?}",
            told.heard_in
        );
        // Kept loaded to fall back on, and to judge speech over playback.
        assert_eq!(told.multilingual, Some(true));
    }

    #[test]
    fn a_learners_turn_the_cloud_cant_hear_is_heard_here() {
        let (heard, told) = learners_turn(cloud(Err(eyre!("429 Rate limit reached"))));
        assert_eq!(
            heard,
            [
                Heard::Transcribing,
                Heard::Utterance(Utterance::new(None, "You now vo travel her hoj."))
            ]
        );
        assert_eq!(told.lock().unwrap().heard_in, [Hearing::Multilingual]);
    }

    #[test]
    fn only_a_learner_is_heard_in_the_cloud() {
        let ears = cloud(Ok("never"));
        let (listener, told) = told_listener("Bom dia!");
        let mut listener = listener.with_cloud(ears.clone());
        listener.set_mode(ListenMode::Open, Instant::now());
        listener.set_claim_hearing(Hearing::Multilingual);
        let heard = hear(&mut listener, &told, piece());
        let mut heard = [heard, hear(&mut listener, &told, quiet(2.0))].concat();
        listener.set_claim_hearing(Hearing::English);
        heard.extend(hear(&mut listener, &told, piece()));
        assert_eq!(
            heard,
            [
                Heard::Transcribing,
                Heard::Utterance(Utterance::new(None, "Bom dia!")),
                Heard::Transcribing,
                Heard::Utterance(Utterance::new(None, "Bom dia!")),
            ]
        );
        assert!(ears.asked.lock().unwrap().is_empty());
    }

    #[test]
    fn a_learners_recording_for_the_app_is_heard_in_the_cloud() {
        let ears = cloud(Ok("Onde fica a praia?"));
        let (listener, told) = told_listener("Non fai capraia?");
        let mut listener = listener.with_cloud(ears.clone());
        listener.start_capture(LEARNING, Instant::now());
        hear(
            &mut listener,
            &told,
            std::iter::repeat_n(vec![], 20).collect(),
        );
        assert_eq!(
            listener
                .finish_capture(true, Instant::now(), &mut |_| {})
                .as_deref(),
            Some("Onde fica a praia?")
        );
        assert!(told.lock().unwrap().heard_in.is_empty());
        assert_eq!(ears.asked.lock().unwrap().len(), 1);
    }

    #[test]
    fn a_recording_for_the_app_comes_back_as_text_and_reaches_nobody() {
        let (mut listener, told) = told_listener("Eu preciso entregar o relatório.");
        listener.set_mode(ListenMode::Open, Instant::now());
        assert!(!listener.start_capture(Hearing::Multilingual, Instant::now()));
        assert_eq!(told.lock().unwrap().multilingual, Some(true));
        let heard = hear(
            &mut listener,
            &told,
            std::iter::repeat_n(vec![Sound::SpeechStarted], 20).collect(),
        );
        assert!(heard.is_empty(), "{heard:?}");
        assert_eq!(
            listener
                .finish_capture(true, Instant::now(), &mut |_| {})
                .as_deref(),
            Some("Eu preciso entregar o relatório.")
        );
        let told = told.lock().unwrap();
        assert_eq!(told.heard_in, [Hearing::Multilingual]);
        assert_eq!(told.multilingual, Some(false));
    }

    #[test]
    fn a_recording_cancelled_or_too_short_is_nothing() {
        let (mut listener, told) = told_listener("oi");
        listener.start_capture(Hearing::English, Instant::now());
        hear(
            &mut listener,
            &told,
            std::iter::repeat_n(vec![], 20).collect(),
        );
        assert_eq!(
            listener.finish_capture(false, Instant::now(), &mut |_| {}),
            None
        );
        listener.start_capture(Hearing::English, Instant::now());
        hear(&mut listener, &told, vec![vec![]]);
        assert_eq!(
            listener.finish_capture(true, Instant::now(), &mut |_| {}),
            None
        );
        assert_eq!(
            listener.finish_capture(true, Instant::now(), &mut |_| {}),
            None
        );
        assert!(told.lock().unwrap().heard_in.is_empty());
    }

    #[test]
    fn a_recording_started_over_a_reply_stops_it() {
        let (mut listener, _told) = told_listener("");
        listener.set_mode(ListenMode::Open, Instant::now());
        listener.speaking();
        assert!(listener.start_capture(Hearing::Multilingual, Instant::now()));
        assert!(!listener.start_capture(Hearing::Multilingual, Instant::now()));
    }

    #[test]
    fn a_conversation_holding_the_microphone_is_heard_in_its_language() {
        let (mut listener, told) = told_listener("Bom dia!");
        listener.set_mode(ListenMode::Open, Instant::now());
        listener.set_claim_hearing(Hearing::Multilingual);
        assert_eq!(told.lock().unwrap().multilingual, Some(true));
        hear(
            &mut listener,
            &told,
            vec![
                vec![Sound::SpeechStarted],
                vec![Sound::Segment(vec![0.1; VAD_WINDOW])],
            ],
        );
        listener.set_claim_hearing(Hearing::English);
        assert_eq!(told.lock().unwrap().multilingual, Some(false));
        hear(
            &mut listener,
            &told,
            vec![
                vec![Sound::SpeechStarted],
                vec![Sound::Segment(vec![0.1; VAD_WINDOW])],
            ],
        );
        assert_eq!(
            told.lock().unwrap().heard_in,
            [Hearing::Multilingual, Hearing::English]
        );
    }

    #[test]
    fn with_nobody_named_what_was_last_heard_in_carries_on() {
        let (mut listener, told) = told_listener("Sarah, oi");
        listener.set_hearings(HashMap::from([("Sarah".into(), Hearing::Multilingual)]));
        hear(&mut listener, &told, named("Sarah"));
        listener.set_mode(ListenMode::Names, Instant::now());
        assert_eq!(listener.hearing(), Hearing::Multilingual);
    }

    #[test]
    fn a_name_said_before_its_speech_addresses_the_segment() {
        let sounds = std::iter::once(vec![Sound::Name("Robin".into())])
            .chain(silence(40))
            .chain([
                vec![Sound::SpeechStarted],
                vec![Sound::Segment(vec![0.1; VAD_WINDOW])],
            ])
            .collect();
        let (_, heard) = listening(sounds, "How are you?");
        assert_eq!(heard, [Heard::Transcribing, robin("How are you?")]);
    }

    #[test]
    fn a_name_heard_long_before_any_speech_must_open_it() {
        let sounds = std::iter::once(vec![Sound::Name("Robin".into())])
            .chain(silence(190))
            .chain([
                vec![Sound::SpeechStarted],
                vec![Sound::Segment(vec![0.1; VAD_WINDOW])],
            ])
            .collect();
        let (_, heard) = listening(sounds, "turn the telly down");
        assert!(
            matches!(heard.last(), Some(Heard::NotToThem(n)) if n.name == "Robin"),
            "{heard:?}"
        );
    }

    #[test]
    fn a_name_heard_as_its_speech_began_must_open_it() {
        let (_, heard) = listening(
            vec![
                vec![Sound::Name("Robin".into()), Sound::SpeechStarted],
                vec![Sound::Segment(vec![0.1; VAD_WINDOW])],
            ],
            "I asked robin yesterday",
        );
        assert_eq!(
            heard,
            [
                Heard::Transcribing,
                Heard::NotToThem(NotToThem {
                    name: "Robin".into(),
                    text: "I asked robin yesterday".into()
                })
            ]
        );
    }

    #[test]
    fn a_name_heard_in_speech_that_went_straight_on_must_open_it() {
        let segment = || vec![Sound::Segment(vec![0.1; VAD_WINDOW])];
        let (listener, heard) = listening(
            vec![
                vec![Sound::SpeechStarted],
                segment(),
                vec![Sound::Name("Robin".into())],
                segment(),
            ],
            "and then I told Robin it was fine",
        );
        assert!(
            matches!(heard.last(), Some(Heard::NotToThem(n)) if n.name == "Robin"),
            "{heard:?}"
        );
        assert_eq!(listener.conversation.phase(), &Phase::Idle);
    }

    #[test]
    fn a_name_in_a_reply_talked_over_doesnt_take_the_conversation() {
        let told = std::sync::Arc::new(std::sync::Mutex::new(Told::default()));
        let now = Instant::now();
        let mut listener =
            Listener::with_ears(Box::new(ToldEars(told.clone())), Timing::default(), now);
        let mut heard = Vec::new();
        let mut hear = |sounds: Vec<Sound>, says: &str, listener: &mut Listener| {
            told.lock().unwrap().sounds.extend(sounds);
            told.lock().unwrap().says = says.into();
            listener.feed(&[0.3; VAD_WINDOW], now, &mut but_speaking(&mut heard));
        };
        let segment = || Sound::Segment(vec![0.3; VAD_WINDOW]);
        hear(
            vec![Sound::SpeechStarted, Sound::Name("Allan".into())],
            "",
            &mut listener,
        );
        hear(vec![segment()], "Allan, status?", &mut listener);
        listener.speaking();
        listener.playing("Atlas says the build is green.");
        hear(
            vec![Sound::Name("Atlas".into()), Sound::SpeechStarted],
            "",
            &mut listener,
        );
        hear(vec![segment()], "stop", &mut listener);
        assert!(heard.contains(&Heard::BargeIn), "{heard:?}");
        assert_eq!(
            heard.last(),
            Some(&Heard::Utterance(Utterance::new(None, "stop")))
        );
        assert_eq!(
            listener.conversation.phase(),
            &Phase::Engaged("Allan".into())
        );
    }

    /// A word or two of the sentence playing: at the playback's level they're
    /// the reply, and above it someone said them.
    #[test]
    fn how_loud_a_fragment_was_decides_it() {
        assert_eq!(over_playback(0.05, 6, "two tests"), []);
        let heard = over_playback(0.3, 6, "two tests");
        assert!(heard.contains(&Heard::BargeIn), "{heard:?}");
        assert!(
            heard
                .iter()
                .any(|h| matches!(h, Heard::Utterance(u) if u.text == "two tests")),
            "{heard:?}"
        );
    }

    /// However quiet, what isn't in what's playing is someone.
    #[test]
    fn a_learner_cutting_in_is_judged_here_and_heard_in_the_cloud() {
        let ears = cloud(Ok("Espera, como se diz isso?"));
        let heard = over_playback_to(0.05, 6, "is fur a como say these", |l| {
            let mut l = l.with_cloud(ears.clone());
            l.set_claim_hearing(LEARNING);
            l
        });
        assert!(heard.contains(&Heard::BargeIn), "{heard:?}");
        assert!(
            heard.contains(&Heard::Utterance(Utterance::new(
                None,
                "Espera, como se diz isso?"
            ))),
            "{heard:?}"
        );
        assert_eq!(ears.asked.lock().unwrap().len(), 1);
    }

    #[test]
    fn words_that_are_not_playing_need_no_loudness() {
        let heard = over_playback(0.05, 6, "open the pull request");
        assert!(heard.contains(&Heard::BargeIn), "{heard:?}");
    }

    #[test]
    fn only_what_is_playing_or_just_played_can_come_back() {
        let mut said = Said::default();
        said.playing("First sentence here.");
        said.playing("Second sentence here.");
        said.playing("Third sentence here.");
        assert_eq!(said.around(0), "First sentence here.");
        said.finished(SECOND);
        assert_eq!(
            said.around(SECOND),
            "First sentence here. Second sentence here."
        );
        said.finished(10 * SECOND);
        assert_eq!(
            said.around(10 * SECOND),
            "Second sentence here. Third sentence here."
        );
        assert_eq!(
            said.around(2 * SECOND),
            "First sentence here. Second sentence here. Third sentence here.",
            "a long stretch may have run across all of them"
        );
    }

    #[test]
    fn directions_are_not_what_comes_back() {
        let mut said = Said::default();
        said.playing("(excited) Found it.");
        assert_eq!(said.around(0), "Found it.");
    }

    #[test]
    fn speech_after_the_audio_went_quiet_began_after_it() {
        let mut said = Said::default();
        assert!(said.quiet_at(0), "nothing has played");
        said.playing("A sentence.");
        assert!(!said.quiet_at(SECOND));
        said.finished(SECOND);
        assert!(
            !said.quiet_at(SECOND + LINGER - 1),
            "it's still in the room"
        );
        assert!(said.quiet_at(SECOND + LINGER));
        said.playing("Another.");
        assert!(!said.quiet_at(2 * SECOND), "and now it isn't quiet");
    }

    #[test]
    fn the_reply_is_forgotten_after_a_while() {
        let mut said = Said::default();
        assert!(!said.may_come_back(0));
        said.playing("A sentence.");
        assert!(said.may_come_back(100 * SECOND));
        said.over(100 * SECOND);
        assert!(said.may_come_back(100 * SECOND + ECHO_MEMORY - 1));
        assert!(!said.may_come_back(100 * SECOND + ECHO_MEMORY));
    }

    #[test]
    fn being_cut_off_ends_all_of_it_at_once() {
        let mut said = Said::default();
        said.playing("One.");
        said.playing("Two.");
        said.over(SECOND);
        assert!(said.queued.is_empty());
        assert_eq!(said.around(SECOND), "One. Two.");
    }

    #[test]
    fn recent_audio_is_cut_by_absolute_index() {
        let mut r = Recent::new(4);
        r.push(&[0.0, 1.0, 2.0]);
        r.push(&[3.0, 4.0, 5.0]);
        assert_eq!(r.slice(3, 5), [3.0, 4.0]);
        assert_eq!(r.slice(2, 6), [2.0, 3.0, 4.0, 5.0]);
        assert!(r.slice(1, 3).is_empty());
        assert!(r.slice(5, 7).is_empty());
        r.clear();
        r.push(&[9.0]);
        assert_eq!(r.slice(0, 1), [9.0]);
    }

    /// What a fake judge was asked, and whether it says the person spoke.
    #[derive(Default)]
    struct Asked {
        you: bool,
        /// How much of a voice it takes to tell whose it is, in samples.
        least: u64,
        heard: usize,
        speaking: Vec<bool>,
        verified: Vec<(u64, u64, Option<u64>, bool)>,
    }

    /// The audio a fake judge keeps of the person.
    const KEPT: usize = 100;

    struct Voice(Arc<std::sync::Mutex<Asked>>);

    impl Judge for Voice {
        fn hear(&mut self, samples: &[f32]) {
            self.0.lock().unwrap().heard += samples.len();
        }
        fn speaking(&mut self, on: bool) {
            self.0.lock().unwrap().speaking.push(on);
        }
        fn verify(&mut self, from: u64, to: u64, lead: Option<u64>, commit: bool) -> Judged {
            let mut asked = self.0.lock().unwrap();
            asked.verified.push((from, to, lead, commit));
            let is_held = from + 40 * SPEECH_RATE as u64 >= asked.heard as u64;
            if asked.you && is_held && to - from >= asked.least {
                Judged::You {
                    audio: vec![0.1; KEPT],
                    from,
                }
            } else {
                Judged::Someone
            }
        }
        fn heard_you(&self, since: u64) -> Option<u64> {
            let asked = self.0.lock().unwrap();
            let heard = asked.heard as u64;
            (asked.you && heard - since >= asked.least.max(1)).then_some(heard)
        }
    }

    fn judged(you: bool) -> (Box<dyn Judge>, Arc<std::sync::Mutex<Asked>>) {
        let asked = Arc::new(std::sync::Mutex::new(Asked {
            you,
            ..Asked::default()
        }));
        (Box::new(Voice(asked.clone())), asked)
    }

    fn judged_listener(
        you: bool,
        says: &str,
    ) -> (
        Listener,
        Arc<std::sync::Mutex<Told>>,
        Arc<std::sync::Mutex<Asked>>,
    ) {
        let (listener, told) = told_listener(says);
        let (judge, asked) = judged(you);
        (listener.with_judge(judge), told, asked)
    }

    #[test]
    fn the_persons_name_wakes_desk_and_only_their_audio_is_heard() {
        let (mut listener, told, asked) = judged_listener(true, "Robin, what's on today");
        let heard = hear(&mut listener, &told, named("Robin"));
        assert_eq!(
            heard,
            [Heard::You, Heard::Transcribing, robin("what's on today")]
        );
        assert_eq!(told.lock().unwrap().transcribed, [KEPT]);
        let asked = asked.lock().unwrap();
        assert_eq!(asked.heard, 2 * VAD_WINDOW);
        assert_eq!(asked.speaking, [true, false]);
        let (from, to) = (VAD_WINDOW as u64, 2 * VAD_WINDOW as u64);
        assert_eq!(asked.verified, [(from, to, Some(0), true)]);
    }

    #[test]
    fn someone_elses_name_neither_wakes_desk_nor_is_heard() {
        let (mut listener, told, asked) = judged_listener(false, "Robin, what's on today");
        let heard = hear(&mut listener, &told, named("Robin"));
        assert_eq!(heard, [Heard::Ignored]);
        assert!(told.lock().unwrap().heard_in.is_empty(), "transcribed");
        assert_eq!(listener.conversation.phase(), &Phase::Idle);
        assert_eq!(
            listener.state(),
            VoiceState::Listening { conversation: None }
        );
        assert!(listener.pending.is_none());
        assert_eq!(asked.lock().unwrap().verified.len(), 1);
        let (mut listener, told, _) = judged_listener(true, "Robin, what's on today");
        let heard = hear(&mut listener, &told, named("Robin"));
        assert_eq!(heard.last(), Some(&robin("what's on today")));
    }

    #[test]
    fn a_name_is_applied_where_it_was_heard() {
        let (mut listener, told, _) = judged_listener(true, "Robin, list my tasks");
        let sounds = vec![
            vec![Sound::Name("Robin".into())],
            vec![Sound::SpeechStarted],
            vec![Sound::Segment(vec![0.1; VAD_WINDOW])],
        ];
        let heard = hear(&mut listener, &told, sounds);
        assert_eq!(heard.last(), Some(&robin("list my tasks")));
        assert!(listener.named_at.is_none(), "taken by the segment");
    }

    #[test]
    fn what_nothing_would_act_on_is_not_judged() {
        let (mut listener, told, asked) = judged_listener(false, "background chatter");
        listener.set_mode(ListenMode::Names, Instant::now());
        let heard = hear(
            &mut listener,
            &told,
            vec![
                vec![Sound::SpeechStarted],
                vec![Sound::Segment(vec![0.1; VAD_WINDOW])],
            ],
        );
        assert_eq!(heard, []);
        assert!(asked.lock().unwrap().verified.is_empty());
    }

    #[test]
    fn speech_in_an_open_conversation_is_heard_only_when_it_is_the_persons() {
        let sounds = || {
            vec![
                vec![Sound::SpeechStarted],
                vec![Sound::Segment(vec![0.1; VAD_WINDOW])],
            ]
        };
        let (mut listener, told, _) = judged_listener(false, "pull request");
        listener.set_mode(ListenMode::Open, Instant::now());
        assert_eq!(hear(&mut listener, &told, sounds()), [Heard::Ignored]);
        assert!(told.lock().unwrap().heard_in.is_empty());
        let (mut listener, told, _) = judged_listener(true, "pull request");
        listener.set_mode(ListenMode::Open, Instant::now());
        let heard = hear(&mut listener, &told, sounds());
        assert!(heard.contains(&Heard::Transcribing), "{heard:?}");
        assert_eq!(told.lock().unwrap().transcribed, [KEPT]);
    }

    #[test]
    fn someone_talking_over_playback_does_not_stop_it() {
        let someone = |l: Listener| l.with_judge(judged(false).0);
        let heard = over_playback_to(0.3, 6, "open the pull request", someone);
        assert!(!heard.contains(&Heard::BargeIn), "{heard:?}");
        assert!(heard.contains(&Heard::Ignored), "{heard:?}");
        let the_person = |l: Listener| l.with_judge(judged(true).0);
        let heard = over_playback_to(0.3, 6, "open the pull request", the_person);
        assert!(heard.contains(&Heard::BargeIn), "{heard:?}");
    }

    #[test]
    fn a_learners_turn_in_pieces_keeps_only_the_persons() {
        let (mut listener, told, _) = judged_listener(false, "Eu não vou trabalhar hoje.");
        listener.set_mode(ListenMode::Open, Instant::now());
        listener.set_claim_hearing(Hearing::Multilingual);
        let mut heard = hear(&mut listener, &told, piece());
        heard.extend(hear(&mut listener, &told, quiet(3.0)));
        assert_eq!(heard, [Heard::Ignored]);
        assert!(told.lock().unwrap().heard_in.is_empty());
        let (mut listener, told, _) = judged_listener(true, "Eu não vou trabalhar hoje.");
        listener.set_mode(ListenMode::Open, Instant::now());
        listener.set_claim_hearing(Hearing::Multilingual);
        let mut heard = hear(&mut listener, &told, piece());
        heard.extend(hear(&mut listener, &told, quiet(3.0)));
        assert!(
            heard.contains(&Heard::Utterance(Utterance::new(
                None,
                "Eu não vou trabalhar hoje."
            ))),
            "{heard:?}"
        );
        assert_eq!(told.lock().unwrap().transcribed, [KEPT]);
    }

    #[test]
    fn push_to_talk_is_never_rejected() {
        let (mut listener, told, asked) = judged_listener(false, "stop the build");
        listener.set_mode(ListenMode::Open, Instant::now());
        let now = Instant::now();
        listener.start_push_to_talk(now);
        listener.feed(&[0.1; SPEECH_RATE as usize], now, &mut |_| {});
        let mut heard = Vec::new();
        listener.finish_push_to_talk(now, &mut but_speaking(&mut heard));
        assert!(
            heard
                .iter()
                .any(|h| matches!(h, Heard::Utterance(u) if u.text == "stop the build")),
            "{heard:?}"
        );
        assert_eq!(told.lock().unwrap().transcribed, [SPEECH_RATE as usize]);
        let asked = asked.lock().unwrap();
        assert_eq!(
            asked.heard, SPEECH_RATE as usize,
            "still heard, for position"
        );
        assert!(asked.verified.is_empty());
    }
}
