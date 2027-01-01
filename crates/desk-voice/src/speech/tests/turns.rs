//! Turns that end at a pace, on a voice model that goes by loudness and is as
//! late as Silero.

use std::sync::Mutex;

use super::*;

const LOUD: f32 = 0.3;
const FRAME: usize = SPEECH_RATE as usize / 100;
/// How long speech goes on before it's reported, in frames.
const LATE: usize = 28;

/// What the ears are to say of each transcription, its last again and again,
/// and how long each one was, in seconds.
#[derive(Default)]
struct Script {
    says: VecDeque<String>,
    transcribed: Vec<f32>,
}

struct ByLoudness {
    script: Arc<Mutex<Script>>,
    look: usize,
    speech: Vec<f32>,
    loud: usize,
    quiet: usize,
    in_speech: bool,
    /// Its input was ended while someone talked, and it hears them still.
    goes_on: bool,
}

impl Ears for ByLoudness {
    fn feed(&mut self, samples: &[f32], out: &mut dyn FnMut(Sound)) {
        if std::mem::take(&mut self.goes_on) {
            self.in_speech = true;
            out(Sound::SpeechStarted);
        }
        self.speech.extend_from_slice(samples);
        if rms(samples) > LOUD / 2.0 {
            (self.loud, self.quiet) = (self.loud + 1, 0);
        } else {
            (self.loud, self.quiet) = (0, self.quiet + 1);
        }
        if !self.in_speech && self.loud == LATE {
            self.in_speech = true;
            self.speech = self.since_onset(LATE * FRAME);
            out(Sound::SpeechStarted);
        }
        let is_too_long = self.speech.len() >= (MAX_ANEW - RATE as u64 / 10) as usize;
        if self.in_speech && (self.quiet == self.look || is_too_long) {
            self.in_speech = is_too_long;
            out(Sound::Segment(std::mem::take(&mut self.speech)));
        }
    }
    fn flush(&mut self, out: &mut dyn FnMut(Sound)) {
        if std::mem::take(&mut self.in_speech) {
            self.goes_on = true;
            out(Sound::Segment(std::mem::take(&mut self.speech)));
        }
    }
    fn set_names(&mut self, _names: &[String]) -> Result<()> {
        Ok(())
    }
    fn names(&self) -> &[String] {
        &[]
    }
    fn since_onset(&self, max: usize) -> Vec<f32> {
        self.speech[self.speech.len().saturating_sub(max)..].to_vec()
    }
    fn hears_speech(&self) -> bool {
        self.in_speech
    }
    fn reset(&mut self) {
        (self.in_speech, self.goes_on) = (false, false);
    }
    fn reset_spotter(&self) {}
    fn transcribe(&mut self, samples: &[f32], _hearing: Hearing) -> String {
        let mut script = self.script.lock().unwrap();
        script.transcribed.push(samples.len() as f32 / RATE as f32);
        match script.says.len() {
            0 | 1 => script.says.front().cloned().unwrap_or_default(),
            _ => script.says.pop_front().unwrap(),
        }
    }
}

struct Talk {
    listener: Listener,
    script: Arc<Mutex<Script>>,
    heard: Vec<Heard>,
}

impl Talk {
    fn hearing(says: &[&str]) -> Self {
        Self::with(says, |listener| listener)
    }

    fn with(says: &[&str], made: impl FnOnce(Listener) -> Listener) -> Self {
        let script = Arc::new(Mutex::new(Script {
            says: says.iter().map(|s| s.to_string()).collect(),
            ..Script::default()
        }));
        let ears = ByLoudness {
            script: script.clone(),
            look: Pace::TALK.look.as_millis() as usize / 10,
            speech: Vec::new(),
            loud: 0,
            quiet: 0,
            in_speech: false,
            goes_on: false,
        };
        let now = Instant::now();
        let listener = Listener::with_ears(Box::new(ears), Timing::default(), now);
        let mut listener = made(listener.with_pace(Pace::TALK));
        listener.set_mode(ListenMode::Open, now);
        Self {
            listener,
            script,
            heard: Vec::new(),
        }
    }

    /// `ms` of sound at `level`, and what it was heard as.
    fn hears(&mut self, level: f32, ms: usize) -> Vec<Heard> {
        for _ in 0..ms / 10 {
            let heard = &mut self.heard;
            self.listener
                .feed(&[level; FRAME], Instant::now(), &mut |h| heard.push(h));
        }
        self.told()
    }

    fn talks(&mut self, ms: usize) -> Vec<Heard> {
        self.hears(LOUD, ms)
    }

    fn pauses(&mut self, ms: usize) -> Vec<Heard> {
        self.hears(0.0, ms)
    }

    /// What it was heard as, but for the times and for speech beginning and
    /// ending.
    fn told(&mut self) -> Vec<Heard> {
        std::mem::take(&mut self.heard)
            .into_iter()
            .filter(|h| !matches!(h, Heard::Speaking(_) | Heard::Turn(_)))
            .collect()
    }
}

fn early(text: &str) -> Heard {
    Heard::Early(text.into())
}

fn sent(text: &str) -> Heard {
    Heard::Utterance(Utterance::new(None, text))
}

#[test]
fn what_was_said_is_heard_at_a_pause_and_sent_at_the_end_of_the_turn() {
    let mut talk = Talk::hearing(&["Fix the build."]);
    assert_eq!(talk.talks(1_000), []);
    assert_eq!(talk.pauses(290), []);
    assert_eq!(talk.pauses(20), [early("Fix the build.")]);
    assert_eq!(talk.pauses(280), []);
    assert_eq!(talk.pauses(20), [sent("Fix the build.")]);
    assert_eq!(talk.pauses(3_000), []);
    assert_eq!(talk.script.lock().unwrap().transcribed.len(), 1);
}

#[test]
fn what_they_go_on_with_is_heard_with_what_they_said_and_sent_once() {
    let mut talk = Talk::hearing(&["Fix the bill.", "Fix the build on main."]);
    talk.talks(1_000);
    assert_eq!(talk.pauses(400), [early("Fix the bill.")]);
    assert_eq!(talk.talks(1_000), []);
    assert_eq!(
        talk.pauses(700),
        [
            early("Fix the build on main."),
            sent("Fix the build on main.")
        ]
    );
    let transcribed = talk.script.lock().unwrap().transcribed.clone();
    assert!(transcribed[1] > transcribed[0] + 1.0, "{transcribed:?}");
}

#[test]
fn speech_that_begins_just_before_the_end_is_waited_for() {
    for pause in [500, 540] {
        let mut talk = Talk::hearing(&["Fix the build.", "Fix the build on main."]);
        talk.talks(1_000);
        assert_eq!(talk.pauses(pause), [early("Fix the build.")]);
        assert_eq!(talk.talks(1_000), [], "sent as they went on");
        assert_eq!(
            talk.pauses(700).last(),
            Some(&sent("Fix the build on main."))
        );
    }
}

#[test]
fn a_beginning_with_a_lull_in_it_is_waited_for() {
    let mut talk = Talk::hearing(&["Fix the build.", "Fix the build. Test it."]);
    talk.talks(1_000);
    assert_eq!(talk.pauses(480), [early("Fix the build.")]);
    talk.talks(40);
    assert_eq!(talk.pauses(90), [], "sent in the lull");
    assert_eq!(talk.talks(1_000), []);
    assert_eq!(
        talk.pauses(700).last(),
        Some(&sent("Fix the build. Test it."))
    );
}

#[test]
fn a_sound_that_isnt_speech_puts_the_end_off_only_a_little() {
    let mut talk = Talk::hearing(&["Fix the build."]);
    talk.talks(1_000);
    talk.pauses(520);
    assert_eq!(talk.talks(100), []);
    assert_eq!(talk.pauses(270), []);
    assert_eq!(talk.pauses(20), [sent("Fix the build.")]);

    let mut talk = Talk::hearing(&["Fix the build."]);
    talk.talks(1_000);
    talk.pauses(500);
    assert_eq!(talk.hears(LOUD * 0.49, 390), []);
    assert_eq!(talk.pauses(20), [sent("Fix the build.")]);
}

#[test]
fn a_turn_that_breaks_off_mid_sentence_waits_longer() {
    let mut talk = Talk::hearing(&["Fix the build and."]);
    talk.talks(1_000);
    assert_eq!(talk.pauses(1_180), [early("Fix the build and.")]);
    assert_eq!(talk.pauses(40), [sent("Fix the build and.")]);
}

#[test]
fn a_turn_in_another_language_waits_longer() {
    let mut talk = Talk::hearing(&["Bom dia."]);
    talk.listener.set_claim_hearing(Hearing::Multilingual);
    talk.talks(1_000);
    assert_eq!(talk.pauses(1_180), [early("Bom dia.")]);
    assert_eq!(talk.pauses(40), [sent("Bom dia.")]);
}

#[test]
fn a_conversation_at_a_learners_pace_goes_through_a_pause_to_think() {
    let says = ["Bom dia,", "Bom dia, tudo bem?"];
    let mut talk = Talk::with(&says, |listener| listener.with_pace(Pace::LEARNER));
    talk.talks(1_000);
    assert_eq!(talk.pauses(1_500), [early("Bom dia,")]);
    talk.talks(1_000);
    assert_eq!(talk.pauses(1_580), [early("Bom dia, tudo bem?")]);
    assert_eq!(talk.pauses(40), [sent("Bom dia, tudo bem?")]);
}

#[test]
fn a_long_turn_keeps_what_was_heard_of_it_and_hears_only_the_rest_again() {
    let mut talk = Talk::hearing(&["One.", "Two.", "Two and three."]);
    assert_eq!(talk.talks(21_000), [early("One.")]);
    assert_eq!(talk.pauses(400), [early("One. Two.")]);
    talk.talks(1_000);
    assert_eq!(
        talk.pauses(700),
        [early("One. Two and three."), sent("One. Two and three.")]
    );
    let transcribed = talk.script.lock().unwrap().transcribed.clone();
    assert!(
        transcribed[0] > 19.0 && transcribed[2] < 5.0,
        "{transcribed:?}"
    );
}

#[test]
fn no_turn_is_sent_while_speech_goes_on_with_no_new_report() {
    let mut talk = Talk::hearing(&["One."]);
    assert_eq!(talk.talks(20_000), [early("One.")]);
    talk.pauses(250);
    assert_eq!(talk.talks(2_000), []);
}

#[test]
fn what_was_said_before_a_long_stretch_is_judged_while_it_is_held() {
    let (judge, asked) = judged(true);
    let says = ["One and", "One and", "two", "two", "three", "three."];
    let mut talk = Talk::with(&says, |listener| listener.with_judge(judge));
    talk.talks(19_300);
    assert_eq!(talk.pauses(400), [early("One and")]);
    assert_eq!(talk.talks(1_000), []);
    assert_eq!(asked.lock().unwrap().verified.len(), 1);
    talk.talks(19_000);
    assert_eq!(talk.pauses(1_300).last(), Some(&sent("One and two three.")));
}

#[test]
fn a_long_turn_that_nobody_goes_on_with_is_judged_once_it_ends() {
    let (judge, asked) = judged(true);
    let mut talk = Talk::with(&["One and"], |listener| listener.with_judge(judge));
    talk.talks(19_500);
    assert_eq!(talk.pauses(1_000), [early("One and")]);
    assert_eq!(asked.lock().unwrap().verified.len(), 0);
    assert_eq!(talk.pauses(300), [Heard::You, sent("One and")]);
    assert_eq!(asked.lock().unwrap().verified.len(), 1);
}

#[test]
fn a_noise_comes_to_nothing() {
    let mut talk = Talk::hearing(&[""]);
    talk.talks(500);
    assert_eq!(talk.pauses(500), []);
    assert_eq!(talk.pauses(200), [Heard::Unclear]);
}

#[test]
fn an_interruption_with_a_pause_in_it_is_one_turn() {
    let mut talk = Talk::hearing(&["no wait", "no wait", "no wait", "No wait, leave it."]);
    talk.listener.speaking();
    talk.listener.playing("Two tests timed out again.");
    talk.pauses(300);
    let heard = talk.talks(1_000);
    assert_eq!(heard, [Heard::BargeIn]);
    talk.script.lock().unwrap().says = ["No wait.".into(), "No wait, leave it.".into()].into();
    assert_eq!(talk.pauses(450), [early("No wait.")]);
    talk.talks(600);
    assert_eq!(
        talk.pauses(700),
        [early("No wait, leave it."), sent("No wait, leave it.")]
    );
}

#[test]
fn a_word_that_interrupts_as_it_ends_is_held_too() {
    let mut talk = Talk::hearing(&["wait", "wait", "Wait for me."]);
    talk.listener.speaking();
    talk.listener.playing("Two tests timed out again.");
    talk.pauses(300);
    talk.talks(300);
    assert_eq!(talk.pauses(400), [Heard::BargeIn, early("wait")]);
    assert_eq!(talk.script.lock().unwrap().transcribed.len(), 2);
    talk.talks(500);
    assert_eq!(talk.pauses(700).last(), Some(&sent("Wait for me.")));
}

/// Whose voice "wait" is can't be told by itself.
fn interrupted_too_shortly_to_be_known(then: &[&str]) -> Talk {
    let (judge, asked) = judged(true);
    asked.lock().unwrap().least = SPEECH_RATE as u64 * 9 / 10;
    let mut talk = Talk::with(&["wait"], |listener| listener.with_judge(judge));
    talk.listener.speaking();
    talk.listener.playing("Two tests timed out again.");
    talk.pauses(300);
    talk.talks(300);
    assert_eq!(talk.pauses(400), [early("wait")]);
    let mut script = talk.script.lock().unwrap();
    script.transcribed.clear();
    script.says = then.iter().map(ToString::to_string).collect();
    drop(script);
    talk
}

#[test]
fn an_interruption_is_judged_whole_with_a_word_too_short_to_be_known() {
    let says = ["delete", "delete", "Wait, delete it."];
    let mut talk = interrupted_too_shortly_to_be_known(&says);
    talk.talks(300);
    assert_eq!(
        talk.pauses(700),
        [
            early("Wait, delete it."),
            Heard::You,
            Heard::BargeIn,
            sent("Wait, delete it.")
        ]
    );
    let transcribed = talk.script.lock().unwrap().transcribed.clone();
    assert!(transcribed[2] > transcribed[1] * 1.5, "{transcribed:?}");
}

#[test]
fn a_word_too_short_to_be_known_goes_with_what_interrupts_after_it() {
    let mut talk = interrupted_too_shortly_to_be_known(&["don't delete it"]);
    assert_eq!(talk.talks(1_500), [Heard::BargeIn]);
    talk.script.lock().unwrap().says = ["Wait, don't delete it.".into()].into();
    assert_eq!(
        talk.pauses(700),
        [
            early("Wait, don't delete it."),
            Heard::You,
            sent("Wait, don't delete it.")
        ]
    );
}

#[test]
fn a_word_too_short_to_be_known_interrupts_nothing_by_itself() {
    let mut talk = interrupted_too_shortly_to_be_known(&["wait"]);
    assert_eq!(talk.pauses(700), [Heard::Ignored]);
}

#[test]
fn its_own_voice_comes_to_nothing_as_it_plays_and_just_after() {
    let mut talk = Talk::hearing(&["two tests timed out again"]);
    talk.listener.speaking();
    talk.listener.playing("Two tests timed out again.");
    talk.talks(1_000);
    assert_eq!(talk.pauses(700), [Heard::Unclear]);
    talk.talks(500);
    talk.listener.played();
    talk.listener.spoken(Instant::now(), true);
    talk.talks(200);
    assert_eq!(talk.pauses(1_000), [Heard::Unclear]);
}

#[test]
fn whose_voice_it_is_is_asked_once_of_the_whole_turn() {
    for (you, came_of_it) in [
        (true, vec![Heard::You, sent("As they said it.")]),
        (false, vec![Heard::Ignored]),
    ] {
        let (judge, asked) = judged(you);
        let says = ["Fix the", "Fix the build.", "As they said it."];
        let mut talk = Talk::with(&says, |listener| listener.with_judge(judge));
        talk.talks(1_000);
        talk.pauses(400);
        talk.talks(1_000);
        assert_eq!(asked.lock().unwrap().verified, []);
        assert_eq!(
            talk.pauses(700),
            [vec![early("Fix the build.")], came_of_it].concat()
        );
        let asked = asked.lock().unwrap();
        let [(from, to, None, true)] = asked.verified[..] else {
            panic!("{:?}", asked.verified);
        };
        assert!(from <= 1_600 && to >= 16_000 * 24 / 10, "{from} to {to}");
    }
}

#[test]
fn someone_else_talking_over_it_stops_nothing() {
    let (judge, _) = judged(false);
    let mut talk = Talk::with(&["no wait"], |listener| listener.with_judge(judge));
    talk.listener.speaking();
    talk.listener.playing("Two tests timed out again.");
    talk.pauses(300);
    talk.talks(1_000);
    assert_eq!(talk.pauses(700), [early("no wait"), Heard::Ignored]);
}

#[test]
fn a_learners_turn_at_a_pace_is_sent_as_the_cloud_heard_it() {
    let ears = cloud(Ok("Eu não vou."));
    let mut talk = Talk::with(&["You now vo."], |l| l.with_cloud(ears.clone()));
    talk.listener.set_claim_hearing(LEARNING);
    talk.talks(1_000);
    assert_eq!(
        talk.pauses(1_300),
        [early("You now vo."), sent("Eu não vou.")]
    );
    assert_eq!(ears.asked.lock().unwrap().len(), 1);
}

#[test]
fn what_the_cloud_doesnt_hear_is_sent_as_it_was_heard_here_and_heard_once() {
    for says in [Ok(""), Ok(" "), Err(eyre!("502"))] {
        let ears = cloud(says);
        let mut talk = Talk::with(&["Bom dia.", "never"], |l| l.with_cloud(ears.clone()));
        talk.listener.set_claim_hearing(LEARNING);
        talk.talks(1_000);
        assert_eq!(talk.pauses(1_300), [early("Bom dia."), sent("Bom dia.")]);
        assert_eq!(ears.asked.lock().unwrap().len(), 1);
        assert_eq!(talk.script.lock().unwrap().transcribed.len(), 1);
    }
}

const SENTENCE: &str = "O trem sai da estação às oito.";
/// What a model that knows only English makes of it.
const GARBLED: &str = "Oh trim sigh the stash own.";

/// A learner on a wire, where the microphone is open all along.
fn by_wire(says: &[&str], cloud: Arc<Cloud>) -> Talk {
    let mut talk = Talk::with(says, |listener| {
        let listener = listener.with_hears_desk(Box::new(|| false));
        listener.with_cloud(cloud)
    });
    talk.listener.set_claim_hearing(LEARNING);
    talk
}

impl Talk {
    /// No model here knows the language.
    fn garbles(mut self) -> Self {
        self.listener = self.listener.where_only_cloud_knows();
        self
    }

    fn begins_to_say(&mut self, sentence: &str) {
        self.listener.speaking();
        self.listener.playing(sentence);
    }

    /// The microphone hears the reply, with a pause in it, until that is
    /// interrupted.
    fn echoes(&mut self) -> Vec<Heard> {
        let mut heard = Vec::new();
        for (level, ms) in [(LOUD, 900), (0.0, 400), (LOUD, 900)] {
            for _ in 0..ms / 10 {
                heard.extend(self.hears(level, 10));
                if heard.contains(&Heard::BargeIn) {
                    return heard;
                }
            }
        }
        heard
    }

    fn has_said(&mut self) {
        self.listener.played();
        self.listener.spoken(Instant::now(), true);
    }
}

#[test]
fn a_learners_words_are_theirs_from_just_after_the_reply() {
    for (pause, comes) in [(0, None), (100, None), (200, Some(sent(SENTENCE)))] {
        let mut talk = by_wire(&[SENTENCE], cloud(Ok(SENTENCE)));
        talk.begins_to_say(SENTENCE);
        talk.pauses(1_000);
        talk.has_said();
        talk.pauses(pause);
        talk.talks(1_000);
        let heard = talk.pauses(2_000);
        assert_eq!(heard.last(), Some(&comes.unwrap_or(Heard::Unclear)));
    }
}

#[test]
fn a_reply_of_a_word_or_two_isnt_taken_for_a_learner_however_loud_it_is() {
    for garbles in [false, true] {
        let here = if garbles {
            "Mute the boy."
        } else {
            "Muito bem."
        };
        let mut talk = by_wire(&[here], cloud(Ok("Muito bem.")));
        if garbles {
            talk = talk.garbles();
        }
        talk.begins_to_say("Muito bem.");
        talk.talks(500);
        talk.has_said();
        talk.talks(100);
        let heard = talk.pauses(2_000);
        assert_eq!(heard.last(), Some(&Heard::Unclear));
        assert!(!heard.contains(&sent("Muito bem.")));
    }
}

#[test]
fn what_is_split_off_speech_that_began_during_the_reply_did_too() {
    let mut talk = by_wire(&[SENTENCE], cloud(Ok(SENTENCE)));
    talk.begins_to_say(SENTENCE);
    talk.pauses(500);
    talk.talks(200);
    talk.has_said();
    talk.talks(800);
    let heard = &mut talk.heard;
    talk.listener.flush(Instant::now(), &mut |h| heard.push(h));
    assert_eq!(talk.told(), [Heard::Unclear]);
    talk.talks(500);
    assert_eq!(talk.pauses(2_000), [Heard::Unclear]);
}

#[test]
fn who_talks_over_a_reply_in_other_words_interrupts_it() {
    for garbles in [false, true] {
        let mut talk = by_wire(&["Eu não vou."], cloud(Ok("Eu não vou.")));
        if garbles {
            talk = talk.garbles();
        }
        talk.begins_to_say(SENTENCE);
        talk.pauses(500);
        assert_eq!(talk.talks(1_000), [Heard::BargeIn]);
        assert_eq!(talk.pauses(2_000).last(), Some(&sent("Eu não vou.")));
    }
}

#[test]
fn a_reply_only_the_cloud_knows_is_never_sent_and_interrupts_once_if_it_is_there() {
    for (hears, cuts) in [(Ok(SENTENCE), 1), (Err("no key"), 3)] {
        let mut talk = by_wire(&[GARBLED], cloud(hears.map_err(|why| eyre!(why)))).garbles();
        let mut heard = Vec::new();
        for _ in 0..3 {
            talk.begins_to_say(SENTENCE);
            heard.extend(talk.echoes());
            talk.has_said();
            heard.extend(talk.pauses(2_000));
        }
        let count = |of: fn(&Heard) -> bool| heard.iter().filter(|&h| of(h)).count();
        assert_eq!(count(|h| matches!(h, Heard::BargeIn)), cuts);
        assert_eq!(count(|h| matches!(h, Heard::Utterance(_))), 0);
        assert_eq!(count(|h| matches!(h, Heard::Unclear)), 3);
    }
}

#[test]
fn stop_over_a_reply_always_counts_unless_that_says_it() {
    for has_mistaken in [false, true] {
        let mut talk = by_wire(&["Stop."], cloud(Err(eyre!("no key")))).garbles();
        talk.listener.has_mistaken = has_mistaken;
        for _ in 0..3 {
            talk.begins_to_say(SENTENCE);
            talk.pauses(500);
            let mut heard = talk.talks(500);
            heard.extend(talk.pauses(2_000));
            assert_eq!(heard, [Heard::BargeIn, early("Stop."), sent("Stop.")]);
        }
        talk.begins_to_say("O autocarro vai para o stop.");
        talk.pauses(500);
        talk.talks(500);
        assert_eq!(talk.pauses(400), [Heard::Unclear]);
    }
}

#[test]
fn who_said_a_reply_again_too_soon_interrupts_the_next_as_fast_as_ever() {
    let mut talk = by_wire(&[GARBLED], cloud(Ok(SENTENCE))).garbles();
    talk.begins_to_say(SENTENCE);
    talk.pauses(1_000);
    talk.talks(200);
    talk.has_said();
    talk.talks(800);
    assert_eq!(talk.pauses(2_000), [early(GARBLED), Heard::Unclear]);
    talk.script.lock().unwrap().says = ["Espera, não entendi.".into()].into();
    talk.begins_to_say("O próximo sai às nove.");
    talk.pauses(300);
    assert_eq!(talk.talks(700), [Heard::BargeIn]);
}

#[test]
fn a_number_said_in_answer_to_a_question_is_sent() {
    for question in ["Quantos anos você tem?", "Você acorda às 8?"] {
        for answer in ["20 anos.", "8 horas.", "3.", "Às 9."] {
            // Begun before the question ends, and after it.
            for (over, pause) in [(200, 0), (0, 100)] {
                let mut talk = by_wire(&[GARBLED], cloud(Ok(answer))).garbles();
                talk.begins_to_say(question);
                talk.pauses(1_000);
                talk.talks(over);
                talk.has_said();
                talk.pauses(pause);
                talk.talks(600);
                let heard = talk.pauses(2_000);
                assert_eq!(heard.last(), Some(&sent(answer)), "{question} {over}");
            }
        }
    }
}

#[test]
fn a_reply_written_without_spaces_is_known_by_part_of_it_or_nearly_all() {
    let as_heard = ["電車は九時に駅を出ます。", "駅を出ます。"];
    for hears in as_heard {
        let mut talk = by_wire(&["Then shower."], cloud(Ok(hears))).garbles();
        let learning = Hearing::Learning(crate::voices::Language::Japanese);
        talk.listener.set_claim_hearing(learning);
        let mut heard = Vec::new();
        for _ in 0..3 {
            talk.begins_to_say("電車は八時に駅を出ます。");
            heard.extend(talk.echoes());
            talk.has_said();
            heard.extend(talk.pauses(2_000));
        }
        assert!(!heard.iter().any(|h| matches!(h, Heard::Utterance(_))));
    }
    let mut talk = by_wire(&["What ashy."], cloud(Ok("私は行きません。"))).garbles();
    talk.begins_to_say("電車は八時に駅を出ます。");
    talk.pauses(500);
    talk.talks(1_000);
    let heard = talk.pauses(2_000);
    assert_eq!(heard.last(), Some(&sent("私は行きません。")));
}

#[test]
fn once_a_reply_was_mistaken_who_talks_over_one_interrupts_when_they_are_known() {
    let mut talk = by_wire(&[GARBLED], cloud(Ok("Eu não vou."))).garbles();
    talk.listener.has_mistaken = true;
    talk.begins_to_say(SENTENCE);
    talk.pauses(500);
    assert_eq!(talk.talks(1_000), []);
    assert_eq!(
        talk.pauses(2_000),
        [early(GARBLED), Heard::BargeIn, sent("Eu não vou.")]
    );
}

#[test]
fn who_learns_nothing_is_told_from_the_reply_as_ever() {
    for hearing in [Hearing::English, Hearing::Multilingual] {
        for (pause, comes) in [(200, Heard::Unclear), (1_000, sent(SENTENCE))] {
            let mut talk = by_wire(&[SENTENCE], cloud(Ok(SENTENCE)));
            talk.listener.set_claim_hearing(hearing);
            talk.begins_to_say(SENTENCE);
            talk.pauses(1_000);
            talk.has_said();
            talk.pauses(pause);
            talk.talks(1_000);
            assert_eq!(talk.pauses(2_000).last(), Some(&comes));
        }
    }
}

#[test]
fn how_long_a_turn_took_to_be_known_comes_just_before_it() {
    let behind = Duration::from_secs(2);
    let mut talk = Talk::hearing(&["Fix the build."]);
    talk.listener.set_behind(behind);
    for (level, frames) in [(LOUD, 100), (0.0, 70)] {
        for _ in 0..frames {
            let heard = &mut talk.heard;
            talk.listener
                .feed(&[level; FRAME], Instant::now(), &mut |h| heard.push(h));
        }
    }
    let [.., Heard::Turn(times), Heard::Utterance(_)] = &talk.heard[..] else {
        panic!("{:?}", talk.heard);
    };
    assert!(Pace::TALK.look + behind <= times.words && times.words <= times.decided);
    assert_eq!(times.judged, None);
}

#[test]
fn a_turn_goes_before_what_is_then_said_with_the_key_held() {
    let mut talk = Talk::hearing(&["Fix the build.", "And test it."]);
    talk.talks(1_000);
    assert_eq!(talk.pauses(400), [early("Fix the build.")]);
    talk.listener.start_push_to_talk(Instant::now());
    assert_eq!(talk.talks(1_000), []);
    let heard = &mut talk.heard;
    talk.listener
        .finish_push_to_talk(Instant::now(), &mut |h| heard.push(h));
    assert_eq!(
        talk.told(),
        [
            sent("Fix the build."),
            Heard::Transcribing,
            sent("And test it.")
        ]
    );
}

#[test]
fn the_end_of_the_sound_is_the_end_of_the_turn() {
    let mut talk = Talk::hearing(&["Fix the"]);
    talk.talks(1_000);
    let heard = &mut talk.heard;
    talk.listener.flush(Instant::now(), &mut |h| heard.push(h));
    assert_eq!(talk.told(), [early("Fix the"), sent("Fix the")]);
}

#[test]
fn a_turn_cut_off_ends_whatever_it_breaks_off_on_and_the_next_begins_afresh() {
    let mut talk = Talk::hearing(&["Fix the tests because"]);
    talk.talks(1_000);
    let heard = &mut talk.heard;
    talk.listener
        .cut_off(Instant::now(), &mut |h| heard.push(h));
    let text = "Fix the tests because";
    assert_eq!(talk.told(), [early(text), sent(text)]);
    assert_eq!(talk.pauses(2_000), []);
    let heard = &mut talk.heard;
    talk.listener
        .cut_off(Instant::now(), &mut |h| heard.push(h));
    assert_eq!(talk.told(), []);
}

#[test]
fn what_was_held_and_isnt_wanted_is_dropped() {
    let mut talk = Talk::hearing(&["Fix the build."]);
    talk.listener.start_push_to_talk(Instant::now());
    assert_eq!(talk.talks(1_000), []);
    for told in [vec![Heard::Nothing], vec![]] {
        let heard = &mut talk.heard;
        talk.listener
            .drop_push_to_talk(Instant::now(), &mut |h| heard.push(h));
        assert_eq!(talk.told(), told);
    }
    assert!(talk.script.lock().unwrap().transcribed.is_empty());
    talk.talks(1_000);
    assert_eq!(talk.pauses(400), [early("Fix the build.")]);
}

#[test]
fn a_turn_held_goes_with_the_conversation() {
    let mut talk = Talk::hearing(&["Fix the build."]);
    talk.talks(1_000);
    assert_eq!(talk.pauses(400), [early("Fix the build.")]);
    talk.listener.set_mode(ListenMode::Held, Instant::now());
    assert_eq!(talk.pauses(2_000), []);
}

#[test]
fn once_someone_is_heard_their_turn_isnt_taken_for_its_own_voice() {
    let mut talk = Talk::hearing(&["no wait", "no wait", "two tests", "two tests timed out"]);
    talk.listener.set_lag(Duration::from_secs(2));
    talk.listener.speaking();
    talk.listener.playing("Two tests timed out again.");
    talk.pauses(300);
    assert_eq!(talk.talks(700), [Heard::BargeIn]);
    assert_eq!(talk.pauses(400), [early("two tests")]);
    talk.talks(600);
    assert_eq!(
        talk.pauses(700),
        [early("two tests timed out"), sent("two tests timed out")]
    );
}
