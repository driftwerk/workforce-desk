//! The real sherpa-onnx models end to end: Kokoro says a request, and the
//! listener has to wake on the name and transcribe the rest. Ignored by
//! default because it needs the models (about 275 MB, downloaded into the
//! Desk folder on first run):
//!
//! `cargo test -p desk-voice --test pipeline -- --ignored --nocapture`

use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use desk_voice::cascade::Voices;
use desk_voice::conversation::Timing;
use desk_voice::hub::{CloudSpeech, SpeechError};
use desk_voice::keywords::{Keywords, SentencePiece, vocabulary};
use desk_voice::models::{self, KWS, Models};
use desk_voice::resample::{Resampler, SPEECH_RATE};
use desk_voice::speech::{Heard, Listener, Speaker};
use desk_voice::voices::{Member, Provider, VoiceSpec};
use desk_voice::{
    Audio, AudioIn, AudioOut, Cascade, Hearing, ListenMode, Pace, Utterance, VoiceEngine,
    VoiceEvents, VoiceState,
};

fn models() -> &'static Models {
    static MODELS: OnceLock<Models> = OnceLock::new();
    MODELS.get_or_init(|| {
        let models = Models::new(models::default_dir(&desk_core::Paths::new().unwrap()));
        let mut shown = -1;
        models
            .ensure(&models::CASCADE, &AtomicBool::new(false), &mut |p| {
                let pct = (p.fraction() * 100.0) as i32;
                if pct / 10 != shown / 10 {
                    shown = pct;
                    eprintln!("downloading {} {pct}%", p.model);
                }
            })
            .unwrap();
        models
    })
}

fn speaker() -> Arc<Speaker> {
    static SPEAKER: OnceLock<Arc<Speaker>> = OnceLock::new();
    SPEAKER
        .get_or_init(|| Arc::new(Speaker::new(models()).unwrap()))
        .clone()
}

fn spoken(text: &str) -> Vec<f32> {
    let audio = speaker().synthesize(text, None, None).unwrap();
    Resampler::new(audio.rate, SPEECH_RATE).process(&audio.samples)
}

fn silence(seconds: f32) -> Vec<f32> {
    vec![0.0; (SPEECH_RATE as f32 * seconds) as usize]
}

fn names() -> Vec<String> {
    ["Allan", "Atlas", "scout"].map(String::from).to_vec()
}

/// Feeds audio as if it arrived in real time, returning what was sent.
/// Each request is answered at once, as if the reply had been read out.
fn listen(listener: &mut Listener, audio: &[f32]) -> Vec<Utterance> {
    let start = Instant::now();
    let at = |fed: usize| start + Duration::from_secs_f64(fed as f64 / f64::from(SPEECH_RATE));
    let mut said = Vec::new();
    let mut fed = 0;
    for chunk in audio.chunks(1_600) {
        fed += chunk.len();
        let before = said.len();
        listener.feed(chunk, at(fed), &mut |h| {
            if let Heard::Utterance(u) = h {
                said.push(u);
            }
        });
        if said.len() > before {
            listener.speaking();
            listener.spoken(at(fed), true);
        }
        listener.tick(at(fed));
    }
    listener.flush(at(fed), &mut |h| {
        if let Heard::Utterance(u) = h {
            said.push(u);
        }
    });
    said
}

fn listener() -> Listener {
    let mut l = Listener::new(models(), Timing::default(), Instant::now()).unwrap();
    l.set_names(&names()).unwrap();
    l
}

fn words(text: &str) -> String {
    text.to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric() || c.is_whitespace())
        .collect()
}

#[test]
#[ignore = "needs the speech models"]
fn tokenizer_spells_keywords_as_the_model_does() {
    let sp =
        SentencePiece::parse(&std::fs::read(models().file(&KWS, "bpe.model")).unwrap()).unwrap();
    let oracle = [
        ("HELLO WORLD", "▁HE LL O ▁WORLD"),
        ("HI GOOGLE", "▁HI ▁GO O G LE"),
        ("HEY SIRI", "▁HE Y ▁S I RI"),
        ("ALEXA", "▁A LE X A"),
        ("LOVE AND PEACE", "▁LOVE ▁AND ▁P E A CE"),
        ("PLAY MUSIC", "▁PLAY ▁MU S IC"),
        ("GO HOME", "▁GO ▁HOME"),
        ("HAPPY NEW YEAR", "▁HA PP Y ▁NEW ▁YEAR"),
        ("MERRY CHRISTMAS", "▁ME R RY ▁ CH R IST MA S"),
        ("LIGHT UP", "▁ L IGHT ▁UP"),
        ("LOVELY CHILD", "▁LOVE LY ▁CHI L D"),
        ("FOREVER", "▁FOR E VER"),
    ];
    for (raw, tokens) in oracle {
        assert_eq!(sp.encode(raw).join(" "), tokens, "{raw}");
    }
    let vocab = vocabulary(&std::fs::read_to_string(models().file(&KWS, "tokens.txt")).unwrap());
    let k = Keywords::build(
        &["Atlas".into(), "cc-auth-fix".into(), "Zoë".into()],
        &sp,
        &vocab,
    );
    eprintln!("{}", k.buffer());
    assert_eq!(k.names(), ["Atlas", "cc-auth-fix", "Zoë"]);
}

#[test]
#[ignore = "needs the speech models"]
fn wakes_on_a_name_follows_up_and_stops_at_thanks() {
    let audio = [
        silence(1.0),
        spoken("Atlas, what failed overnight?"),
        silence(2.0),
        spoken("And what about the night before?"),
        silence(2.0),
        spoken("Thanks, that's all."),
        silence(2.0),
        spoken("What is the weather like?"),
        silence(1.5),
    ]
    .concat();
    let said = listen(&mut listener(), &audio);
    eprintln!("{said:#?}");
    assert_eq!(said.len(), 2, "{said:?}");
    assert_eq!(said[0].agent.as_deref(), Some("Atlas"));
    let first = words(&said[0].text);
    assert!(
        first.contains("failed") && first.contains("overnight"),
        "{first}"
    );
    assert_eq!(said[1].agent, None);
    assert!(
        words(&said[1].text).contains("night before"),
        "{}",
        said[1].text
    );
}

#[test]
#[ignore = "needs the speech models"]
fn a_conversation_held_open_goes_through_a_pause_and_ends_a_turn_soon_after() {
    let now = Instant::now();
    let mut listener = Listener::held_open(
        models(),
        Hearing::English,
        false,
        Pace::TALK,
        Timing::default(),
        now,
    )
    .unwrap();
    listener.set_mode(ListenMode::Open, now);
    let mut hear = |audio: Vec<f32>| {
        let mut heard = Vec::new();
        for chunk in audio.chunks(320) {
            listener.feed(chunk, Instant::now(), &mut |h| heard.push(h));
        }
        eprintln!("{heard:#?}");
        heard
    };
    let sent = |heard: &[Heard]| {
        let said = heard.iter().filter_map(|h| match h {
            Heard::Utterance(u) => Some(words(&u.text)),
            _ => None,
        });
        said.collect::<Vec<_>>()
    };
    let looked = |heard: &[Heard]| heard.iter().any(|h| matches!(h, Heard::Early(_)));
    let first = [silence(1.0), spoken("Please fix the build"), silence(0.1)].concat();
    let heard = [
        hear(first),
        hear([silence(0.2), spoken("and run the tests."), silence(1.0)].concat()),
    ]
    .concat();
    let turns = sent(&heard);
    assert!(looked(&heard));
    assert_eq!(turns.len(), 1, "{turns:?}");
    assert!(
        turns[0].contains("build") && turns[0].contains("tests"),
        "{turns:?}"
    );
    let next = sent(&hear(
        [spoken("What failed overnight?"), silence(1.0)].concat(),
    ));
    assert!(next.len() == 1 && next[0].contains("overnight"), "{next:?}");
}

#[test]
#[ignore = "needs the speech models"]
fn a_turn_cut_off_is_heard_to_its_last_word_and_leaves_nothing_behind() {
    for text in [
        "Fix the tests because",
        "Look at the build and",
        "Please run it with",
        "How is the build today?",
    ] {
        let now = Instant::now;
        let mut listener = Listener::held_open(
            models(),
            Hearing::English,
            false,
            Pace::TALK,
            Timing::default(),
            now(),
        )
        .unwrap();
        listener.set_mode(ListenMode::Open, now());
        let speech = spoken(text);
        let end = speech.iter().rposition(|s| s.abs() > 0.02).unwrap();
        let mut heard = Vec::new();
        for block in [&silence(1.0), &speech[..end]].concat().chunks(320) {
            listener.feed(block, now(), &mut |h| heard.push(h));
        }
        listener.cut_off(now(), &mut |h| heard.push(h));
        let said: Vec<_> = heard
            .drain(..)
            .filter_map(|h| match h {
                Heard::Utterance(said) => Some(words(&said.text)),
                _ => None,
            })
            .collect();
        eprintln!("{text:?} was heard as {said:?}");
        assert_eq!(said, [words(text)]);
        for block in silence(3.0).chunks(320) {
            listener.feed(block, now(), &mut |h| heard.push(h));
        }
        assert_eq!(heard, [], "nobody talks any more");
    }
}

#[test]
#[ignore = "needs the speech models"]
fn a_request_without_a_name_is_not_heard() {
    let audio = [silence(1.0), spoken("What failed overnight?"), silence(2.0)].concat();
    assert_eq!(listen(&mut listener(), &audio), []);
}

#[test]
#[ignore = "needs the speech models"]
fn after_eight_quiet_seconds_a_name_is_needed_again() {
    let audio = [
        silence(1.0),
        spoken("Scout, run the flaky test again."),
        silence(9.0),
        spoken("And then the whole suite."),
        silence(1.5),
    ]
    .concat();
    let said = listen(&mut listener(), &audio);
    assert_eq!(said.len(), 1, "{said:?}");
    assert_eq!(said[0].agent.as_deref(), Some("scout"));
}

#[derive(Default)]
struct Recorded {
    states: Mutex<Vec<VoiceState>>,
    said: Mutex<Vec<Utterance>>,
    errors: Mutex<Vec<String>>,
}

impl VoiceEvents for Recorded {
    fn state(&self, state: &VoiceState) {
        self.states.lock().unwrap().push(state.clone());
    }
    fn utterance(&self, utterance: &Utterance) {
        self.said.lock().unwrap().push(utterance.clone());
    }
    fn unheard(&self) {}
    fn error(&self, message: &str) {
        self.errors.lock().unwrap().push(message.into());
    }
}

/// Plays nothing; holds each buffer's completion until stopped, like a
/// player that is still talking.
#[derive(Default)]
struct HeldPlayback {
    played: Mutex<Vec<u32>>,
    stops: Mutex<usize>,
    pending: Mutex<Vec<Box<dyn FnOnce() + Send>>>,
}

impl AudioOut for HeldPlayback {
    fn play(&self, _samples: &[f32], rate: u32, done: Box<dyn FnOnce() + Send>) {
        self.played.lock().unwrap().push(rate);
        self.pending.lock().unwrap().push(done);
    }
    fn stop(&self) {
        *self.stops.lock().unwrap() += 1;
        let pending: Vec<_> = self.pending.lock().unwrap().drain(..).collect();
        pending.into_iter().for_each(|done| done());
    }
}

fn wait_for(what: &str, f: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(30);
    while !f() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
#[ignore = "needs the speech models"]
fn the_engine_stops_talking_when_talked_over_and_takes_push_to_talk() {
    let events = Arc::new(Recorded::default());
    let out = Arc::new(HeldPlayback::default());
    let mic: Arc<Mutex<Option<AudioIn>>> = Arc::default();
    let engine = {
        let (out, mic) = (out.clone(), mic.clone());
        let voices = Voices {
            kokoro: speaker(),
            cloud: None,
        };
        Cascade::start(models(), voices, events.clone(), move |input| {
            *mic.lock().unwrap() = Some(input);
            Ok(out)
        })
        .unwrap()
    };
    let feed = |samples: &[f32], rate: u32| {
        let mic = mic.lock().unwrap();
        for chunk in samples.chunks(4_096) {
            mic.as_ref().unwrap()(chunk, rate);
        }
    };
    engine.set_roster(roster());

    engine.speak(
        "The nightly build failed in the integration suite, in the payments tests.".into(),
        None,
    );
    wait_for("playback", || !out.played.lock().unwrap().is_empty());
    wait_for("speaking", || engine.state() == VoiceState::Speaking);

    let raw = speaker()
        .synthesize("Atlas, stop. Which test was it?", None, None)
        .unwrap();
    feed(&silence(0.5), SPEECH_RATE);
    feed(&raw.samples, raw.rate);
    feed(&silence(2.0), SPEECH_RATE);
    wait_for("barge-in", || *out.stops.lock().unwrap() > 0);
    wait_for("the interrupting request", || {
        !events.said.lock().unwrap().is_empty()
    });
    let said = events.said.lock().unwrap()[0].clone();
    eprintln!("{said:?}");
    assert_eq!(said.agent.as_deref(), Some("Atlas"));
    assert!(words(&said.text).contains("which test"), "{}", said.text);

    engine.push_to_talk(true);
    feed(
        &spoken("Allan, what's left before the release?"),
        SPEECH_RATE,
    );
    engine.push_to_talk(false);
    wait_for("the push-to-talk request", || {
        events.said.lock().unwrap().len() > 1
    });
    let ptt = events.said.lock().unwrap()[1].clone();
    eprintln!("{ptt:?}");
    assert_eq!(ptt.agent.as_deref(), Some("Allan"));
    assert!(words(&ptt.text).contains("release"), "{}", ptt.text);

    let states = events.states.lock().unwrap().clone();
    assert!(states.contains(&VoiceState::Transcribing));
    assert!(states.contains(&VoiceState::HeardName {
        agent: "Atlas".into()
    }));
    assert!(events.errors.lock().unwrap().is_empty());
    drop(engine);
}

/// A reply coming back into the microphone, far louder than an echo canceller
/// leaves it: the voice model fires and the recogniser hears the words, and it's
/// still the reply. It isn't stopped, and isn't sent to the agent as the person.
#[test]
#[ignore = "needs the speech models"]
fn its_own_voice_coming_back_doesnt_stop_it() {
    const REPLY: &str = "The nightly build failed in the integration suite, in the payments tests.";
    let events = Arc::new(Recorded::default());
    let out = Arc::new(HeldPlayback::default());
    let mic: Arc<Mutex<Option<AudioIn>>> = Arc::new(Mutex::new(None));
    let engine = {
        let (out, mic) = (out.clone(), mic.clone());
        Cascade::start(
            models(),
            Voices {
                kokoro: speaker(),
                cloud: None,
            },
            events.clone(),
            move |input| {
                *mic.lock().unwrap() = Some(input);
                Ok(out)
            },
        )
        .unwrap()
    };
    engine.set_mode(desk_voice::ListenMode::Open);
    engine.speak(REPLY.into(), None);
    wait_for("playback", || !out.played.lock().unwrap().is_empty());
    wait_for("speaking", || engine.state() == VoiceState::Speaking);

    let reply = speaker().synthesize(REPLY, None, None).unwrap();
    for gain in [0.3f32, 0.1] {
        let echo: Vec<f32> = reply.samples.iter().map(|s| s * gain).collect();
        {
            let mic = mic.lock().unwrap();
            let feed = mic.as_ref().unwrap();
            for chunk in echo.chunks(4_096) {
                feed(chunk, reply.rate);
            }
            for chunk in silence(1.5).chunks(1_600) {
                feed(chunk, SPEECH_RATE);
            }
        }
        std::thread::sleep(Duration::from_secs(3));
    }
    assert_eq!(*out.stops.lock().unwrap(), 0);
    assert_eq!(engine.state(), VoiceState::Speaking);
    assert!(events.said.lock().unwrap().is_empty());
    drop(engine);
}

/// Its own voice saying numbers, written as digits and heard as words, and cut
/// off part-way through a word, as playback is when a new look is taken: still
/// the reply. It isn't stopped, and isn't sent.
#[test]
#[ignore = "needs the speech models"]
fn its_own_numbers_cut_off_dont_stop_it() {
    const REPLY: &str = "The build failed at 3:30 today, after 2 of the 14 tests took 2.5 minutes, \
        and the runner costs $4.20 an hour.";
    let events = Arc::new(Recorded::default());
    let out = Arc::new(HeldPlayback::default());
    let mic: Arc<Mutex<Option<AudioIn>>> = Arc::new(Mutex::new(None));
    let engine = {
        let (out, mic) = (out.clone(), mic.clone());
        Cascade::start(
            models(),
            Voices {
                kokoro: speaker(),
                cloud: None,
            },
            events.clone(),
            move |input| {
                *mic.lock().unwrap() = Some(input);
                Ok(out)
            },
        )
        .unwrap()
    };
    engine.set_mode(desk_voice::ListenMode::Open);
    engine.speak(REPLY.into(), None);
    wait_for("playback", || !out.played.lock().unwrap().is_empty());
    wait_for("speaking", || engine.state() == VoiceState::Speaking);

    let reply = speaker().synthesize(REPLY, None, None).unwrap();
    // Cut at an odd place, mid-word as likely as not.
    let cut = reply.samples.len() * 7 / 11;
    for gain in [0.3f32, 0.1] {
        let echo: Vec<f32> = reply.samples[..cut].iter().map(|s| s * gain).collect();
        {
            let mic = mic.lock().unwrap();
            let feed = mic.as_ref().unwrap();
            for chunk in echo.chunks(4_096) {
                feed(chunk, reply.rate);
            }
            for chunk in silence(1.5).chunks(1_600) {
                feed(chunk, SPEECH_RATE);
            }
        }
        std::thread::sleep(Duration::from_secs(3));
    }
    assert_eq!(*out.stops.lock().unwrap(), 0);
    assert_eq!(engine.state(), VoiceState::Speaking);
    assert!(events.said.lock().unwrap().is_empty());
    drop(engine);
}

/// Over a long reply, a short real phrase whose words are all further on in it:
/// it stops the reply, and what was said gets to the agent.
#[test]
#[ignore = "needs the speech models"]
fn a_short_real_phrase_stops_a_long_reply() {
    const REPLY: &str = "I looked at the failing job this morning and read the logs. \
        The cache key changed when the lockfile was updated last week. \
        Do you want me to open the pull request now? \
        I can tell you what I find about the timeout once that has finished.";
    let events = Arc::new(Recorded::default());
    let out = Arc::new(HeldPlayback::default());
    let mic: Arc<Mutex<Option<AudioIn>>> = Arc::new(Mutex::new(None));
    let engine = {
        let (out, mic) = (out.clone(), mic.clone());
        Cascade::start(
            models(),
            Voices {
                kokoro: speaker(),
                cloud: None,
            },
            events.clone(),
            move |input| {
                *mic.lock().unwrap() = Some(input);
                Ok(out)
            },
        )
        .unwrap()
    };
    engine.set_mode(desk_voice::ListenMode::Open);
    engine.speak(REPLY.into(), None);
    wait_for("playback", || !out.played.lock().unwrap().is_empty());
    wait_for("speaking", || engine.state() == VoiceState::Speaking);

    let phrase = speaker()
        .synthesize("What about the timeout?", None, None)
        .unwrap();
    {
        let mic = mic.lock().unwrap();
        let feed = mic.as_ref().unwrap();
        for chunk in silence(0.5).chunks(1_600) {
            feed(chunk, SPEECH_RATE);
        }
        for chunk in phrase.samples.chunks(4_096) {
            feed(chunk, phrase.rate);
        }
        for chunk in silence(2.0).chunks(1_600) {
            feed(chunk, SPEECH_RATE);
        }
    }
    wait_for("barge-in", || *out.stops.lock().unwrap() > 0);
    wait_for("what they said", || !events.said.lock().unwrap().is_empty());
    let said = events.said.lock().unwrap()[0].clone();
    assert!(words(&said.text).contains("timeout"), "{}", said.text);
    drop(engine);
}

fn roster() -> Vec<Member> {
    names()
        .into_iter()
        .map(|name| Member {
            name,
            voice: None,
            hears: Default::default(),
        })
        .collect()
}

/// A hub that speaks Fish Audio at 44.1 kHz and has no ElevenLabs key.
struct FakeCloud;

impl CloudSpeech for FakeCloud {
    fn speak(&self, voice: &VoiceSpec, _text: &str) -> Result<Audio, SpeechError> {
        match voice.provider {
            Provider::FishAudio => Ok(Audio {
                samples: vec![0.1; 4_410],
                rate: 44_100,
            }),
            _ => Err(SpeechError::NoKey(
                "Add an ElevenLabs key under Plans.".into(),
            )),
        }
    }
}

#[test]
#[ignore = "needs the speech models"]
fn each_answer_is_spoken_in_its_agents_voice() {
    let events = Arc::new(Recorded::default());
    let out = Arc::new(HeldPlayback::default());
    let voices = Voices {
        kokoro: speaker(),
        cloud: Some(Arc::new(FakeCloud)),
    };
    let engine = {
        let out = out.clone();
        Cascade::start(models(), voices, events.clone(), move |_| Ok(out)).unwrap()
    };
    let fish = VoiceSpec {
        provider: Provider::FishAudio,
        model: None,
        voice: Some("802e3bc2b27e49c2995d23ef70e6ac89".into()),
        speed: None,
    };
    let played = |n: usize| {
        wait_for("playback", || out.played.lock().unwrap().len() >= n);
        out.stop();
        out.played.lock().unwrap()[n - 1]
    };
    engine.speak("Two tests failed.".into(), Some(fish));
    assert_eq!(played(1), 44_100, "the cloud voice, at its own rate");
    engine.speak(
        "Two tests failed.".into(),
        Some(VoiceSpec::kokoro("am_adam")),
    );
    assert_eq!(played(2), speaker().sample_rate());
    let eleven = VoiceSpec {
        provider: Provider::Elevenlabs,
        model: None,
        voice: Some("x".into()),
        speed: None,
    };
    engine.speak("Two tests failed.".into(), Some(eleven));
    assert_eq!(
        played(3),
        speaker().sample_rate(),
        "Kokoro says it when the cloud can't"
    );
    assert_eq!(
        events.errors.lock().unwrap().as_slice(),
        ["Add an ElevenLabs key under Plans."]
    );
    engine.play(Audio {
        samples: vec![0.0; 800],
        rate: 8_000,
    });
    assert_eq!(played(4), 8_000);
}

#[test]
#[ignore = "needs the speech models"]
fn kokoro_voices_sound_different() {
    let say = |voice| {
        speaker()
            .synthesize("Hello there, Allan.", voice, None)
            .unwrap()
    };
    let distance = |a: &Audio, b: &Audio| {
        let n = a.samples.len().min(b.samples.len());
        let diff: f32 = a.samples[..n]
            .iter()
            .zip(&b.samples[..n])
            .map(|(x, y)| (x - y).abs())
            .sum();
        diff / n as f32 + a.samples.len().abs_diff(b.samples.len()) as f32 / n as f32
    };
    let (heart, adam) = (say(Some("af_heart")), say(Some("am_adam")));
    let (default, bella) = (say(None), say(Some("af_bella")));
    eprintln!(
        "heart vs adam {:.4}, default vs bella {:.6}",
        distance(&heart, &adam),
        distance(&default, &bella)
    );
    assert!(distance(&default, &bella) * 20.0 < distance(&heart, &adam));
    assert_eq!(heart.rate, 24_000);
}

/// 16 kHz mono 16-bit WAV samples.
fn wav(path: &std::path::Path) -> Vec<f32> {
    let bytes = std::fs::read(path).unwrap();
    let at = bytes.windows(4).position(|w| w == b"data").unwrap() + 8;
    bytes[at..]
        .as_chunks::<2>()
        .0
        .iter()
        .map(|b| f32::from(i16::from_le_bytes(*b)) / 32768.0)
        .collect()
}

/// A DM held by an agent heard in more than English hears Portuguese as
/// Portuguese, on Parakeet v3 (about 670 MB more, fetched on first run).
/// Needs a 16 kHz Portuguese clip: `DESK_PT_CLIP=pt.wav cargo test -p
/// desk-voice --test pipeline portuguese -- --ignored --nocapture`
#[test]
#[ignore = "needs the speech models and a Portuguese clip"]
fn a_multilingual_dm_hears_portuguese() {
    let clip = wav(std::path::Path::new(
        &std::env::var("DESK_PT_CLIP").unwrap(),
    ));
    models()
        .ensure(&[&models::ASR_MULTI], &AtomicBool::new(false), &mut |_| {})
        .unwrap();
    let mut audio = silence(0.5);
    audio.extend(&clip);
    audio.extend(silence(1.5));
    let heard = |hearing| {
        let mut l = listener();
        l.set_mode(desk_voice::ListenMode::Open, Instant::now());
        l.set_claim_hearing(hearing);
        listen(&mut l, &audio)
    };
    let english = heard(desk_voice::Hearing::English);
    let more = heard(desk_voice::Hearing::Multilingual);
    eprintln!("English: {english:?}\nMultilingual: {more:?}");
    let text = more
        .iter()
        .map(|u| u.text.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    let text = words(&text);
    for word in [
        "como",
        "se",
        "diz",
        "prazo",
        "preciso",
        "entregar",
        "relatório",
        "amanhã",
    ] {
        assert!(text.contains(word), "{word} isn't in {text:?}");
    }
}

/// Woken by name, an agent heard in more than English hears Portuguese too,
/// though v3 spells the name the Portuguese way ("Será").
#[test]
#[ignore = "needs the speech models and a Portuguese clip"]
fn a_multilingual_agent_woken_by_name_hears_portuguese() {
    let clip = wav(std::path::Path::new(
        &std::env::var("DESK_PT_CLIP").unwrap(),
    ));
    models()
        .ensure(&[&models::ASR_MULTI], &AtomicBool::new(false), &mut |_| {})
        .unwrap();
    let mut audio = silence(0.5);
    audio.extend(&clip);
    audio.extend(silence(1.5));
    let mut l = Listener::new(models(), Timing::default(), Instant::now()).unwrap();
    l.set_names(&["Sarah".to_string(), "Atlas".to_string()])
        .unwrap();
    l.set_hearings(std::collections::HashMap::from([(
        "Sarah".to_string(),
        desk_voice::Hearing::Multilingual,
    )]));
    let said = listen(&mut l, &audio);
    eprintln!("{said:?}");
    assert_eq!(said.len(), 1, "{said:?}");
    assert_eq!(said[0].agent.as_deref(), Some("Sarah"));
    assert!(
        words(&said[0].text).starts_with("como se diz prazo"),
        "{said:?}"
    );
}

/// A recording for the app hears Portuguese and comes back as text, with
/// nothing sent to anyone, even while a conversation holds the microphone.
#[test]
#[ignore = "needs the speech models and a Portuguese clip"]
fn a_recording_for_the_app_hears_portuguese_and_sends_nothing() {
    let clip = wav(std::path::Path::new(
        &std::env::var("DESK_PT_CLIP").unwrap(),
    ));
    models()
        .ensure(&[&models::ASR_MULTI], &AtomicBool::new(false), &mut |_| {})
        .unwrap();
    let mut l = listener();
    l.set_mode(desk_voice::ListenMode::Open, Instant::now());
    l.start_capture(desk_voice::Hearing::Multilingual, Instant::now());
    let mut audio = silence(0.3);
    audio.extend(&clip);
    audio.extend(silence(0.5));
    let sent = listen(&mut l, &audio);
    assert!(sent.is_empty(), "{sent:?}");
    let text = l.finish_capture(true, Instant::now(), &mut |_| {}).unwrap();
    eprintln!("{text}");
    assert!(
        words(&text).contains("preciso entregar o relatório"),
        "{text}"
    );
}

/// A learner stopping to think mid-sentence, in a talk with an agent heard
/// in more than English, is heard as one turn. Needs two 16 kHz clips, the
/// sentence's two halves: `DESK_PT_HALVES=a.wav,b.wav`.
#[test]
#[ignore = "needs the speech models and two Portuguese clips"]
fn a_pause_to_think_doesnt_end_a_learners_turn() {
    let halves = std::env::var("DESK_PT_HALVES").unwrap();
    let (a, b) = halves.split_once(',').unwrap();
    models()
        .ensure(&[&models::ASR_MULTI], &AtomicBool::new(false), &mut |_| {})
        .unwrap();
    let mut audio = silence(0.3);
    audio.extend(wav(std::path::Path::new(a)));
    audio.extend(silence(1.2));
    audio.extend(wav(std::path::Path::new(b)));
    audio.extend(silence(2.5));
    let mut l = listener();
    l.set_mode(desk_voice::ListenMode::Open, Instant::now());
    l.set_claim_hearing(desk_voice::Hearing::Multilingual);
    let said = listen(&mut l, &audio);
    eprintln!("{said:?}");
    assert_eq!(said.len(), 1, "{said:?}");
    assert!(words(&said[0].text).contains("vou trabalhar"), "{said:?}");
}

/// OpenAI hears a learner's accented Portuguese as what they meant. Sends the
/// clip to OpenAI: `DESK_OPENAI_KEY=… DESK_PT_CLIP=pt.wav cargo test -p
/// desk-voice --test pipeline openai_hears -- --ignored --nocapture`
#[test]
#[ignore = "sends a clip to OpenAI, with a key of your own"]
fn openai_hears_a_learner() {
    let clip = wav(std::path::Path::new(
        &std::env::var("DESK_PT_CLIP").unwrap(),
    ));
    let key = std::env::var("DESK_OPENAI_KEY").unwrap();
    let ears =
        desk_voice::learner::OpenAiEars::new(std::sync::Arc::new(move || Ok(Some(key.clone()))));
    let started = Instant::now();
    let text = desk_voice::learner::CloudEars::transcribe(
        &ears,
        &clip,
        desk_voice::Language::BrazilianPortuguese,
    )
    .unwrap();
    eprintln!("{text:?} in {:?}", started.elapsed());
    assert!(!text.is_empty());
}
