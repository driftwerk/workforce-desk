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
        if samples.is_empty() {
            return String::new();
        }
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

/// How often it was judged for good.
fn settled(asked: &std::sync::Mutex<Asked>) -> usize {
    let asked = asked.lock().unwrap();
    asked.verified.iter().filter(|asked| asked.3).count()
}

#[test]
fn what_was_said_before_a_long_stretch_is_judged_while_it_is_held() {
    let (judge, asked) = judged(true);
    let says = ["One and", "One and", "two", "two", "three", "three."];
    let mut talk = Talk::with(&says, |listener| listener.with_judge(judge));
    talk.talks(19_300);
    assert_eq!(talk.pauses(400), [early("One and")]);
    assert_eq!(talk.talks(1_000), []);
    assert_eq!(settled(&asked), 1);
    talk.talks(19_000);
    assert_eq!(talk.pauses(1_300).last(), Some(&sent("One and two three.")));
}

#[test]
fn a_long_turn_that_nobody_goes_on_with_is_judged_once_it_ends() {
    let (judge, asked) = judged(true);
    let mut talk = Talk::with(&["One and"], |listener| listener.with_judge(judge));
    talk.talks(19_500);
    assert_eq!(talk.pauses(1_000), [early("One and")]);
    assert_eq!(settled(&asked), 0);
    assert_eq!(talk.pauses(300), [Heard::You, sent("One and")]);
    assert_eq!(settled(&asked), 1);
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
    assert_eq!(talk.pauses(400), []);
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
        [Heard::You, Heard::BargeIn, sent("Wait, delete it.")]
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
        let early = you.then(|| early("Fix the build."));
        assert_eq!(
            talk.pauses(700),
            [early.into_iter().collect(), came_of_it].concat()
        );
        let asked = asked.lock().unwrap();
        let whole: Vec<_> = asked.verified.iter().filter(|asked| asked.3).collect();
        let [&(from, to, None, true)] = whole[..] else {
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
    assert_eq!(talk.pauses(700), [Heard::Ignored]);
}

/// How loud someone else talks.
const OTHERS: f32 = 0.2;

/// Tells the person by how loud they are, a second and a half late.
#[derive(Default)]
struct ByLevel {
    heard: Vec<f32>,
    /// Where the person was last heard, so far as that is known by now.
    last: Option<u64>,
    /// What each part that is judged for good comes to, the last again and
    /// again.
    comes_to: VecDeque<Judged>,
    /// How much it takes to tell whose a stretch is, in samples.
    least: u64,
}

/// The least of the person's voice that is noticed as others talk, in samples.
const NOTICED: usize = RATE as usize / 5;

impl ByLevel {
    fn is_you(level: &f32) -> bool {
        *level > (LOUD + OTHERS) / 2.0
    }
}

impl Judge for ByLevel {
    fn hear(&mut self, samples: &[f32]) {
        let known = |heard: usize| heard.saturating_sub(RATE as usize / 2);
        let was = known(self.heard.len());
        self.heard.extend_from_slice(samples);
        let since = &self.heard[was..known(self.heard.len())];
        let last = since.iter().rposition(Self::is_you);
        let last = last.map(|at| was + at + 1).filter(|end| {
            let from = end.checked_sub(NOTICED);
            from.is_some_and(|from| self.heard[from..*end].iter().all(Self::is_you))
        });
        self.last = last.map(|end| end as u64).or(self.last);
    }
    fn speaking(&mut self, _on: bool) {}
    fn verify(&mut self, from: u64, to: u64, _lead: Option<u64>, commit: bool) -> Judged {
        let said = &self.heard[from as usize..to as usize];
        let audio: Vec<f32> = said.iter().copied().filter(Self::is_you).collect();
        let first = said.iter().position(Self::is_you).unwrap_or_default();
        match (audio.is_empty() || to - from < self.least, commit) {
            (true, _) => Judged::Someone,
            (false, true) => match self.comes_to.len() {
                1 => self.comes_to[0].clone(),
                _ => self.comes_to.pop_front().unwrap(),
            },
            (false, false) => Judged::You {
                audio,
                from: from + first as u64,
            },
        }
    }
    fn heard_you(&self, since: u64) -> Option<u64> {
        self.last.filter(|last| *last >= since)
    }
    fn retune(&mut self, _thresholds: Thresholds) {}
}

fn among_others(says: &[&str], comes_to: Judged) -> Talk {
    in_parts(says, &[comes_to])
}

fn in_parts(says: &[&str], comes_to: &[Judged]) -> Talk {
    let comes_to = comes_to.to_vec().into();
    judged_by(
        says,
        ByLevel {
            comes_to,
            ..ByLevel::default()
        },
    )
}

fn judged_by(says: &[&str], judge: ByLevel) -> Talk {
    Talk::with(says, |listener| listener.with_judge(Box::new(judge)))
}

fn theirs() -> Judged {
    Judged::You {
        audio: vec![LOUD; 10],
        from: 0,
    }
}

/// Theirs, and nothing is left of it once it's separated.
fn theirs_without_words() -> Judged {
    Judged::You {
        audio: Vec::new(),
        from: 0,
    }
}

fn is_told(heard: &[Heard], what: &Heard) -> usize {
    heard.iter().filter(|heard| *heard == what).count()
}

#[test]
fn a_turn_ends_when_the_person_stops_though_others_talk_on() {
    let mut talk = among_others(&["Fix the build."], theirs());
    talk.pauses(300);
    talk.talks(2_000);
    let after = talk.hears(OTHERS, 2_000);
    assert_eq!(is_told(&after, &sent("Fix the build.")), 1, "{after:?}");
    let after = talk.hears(OTHERS, 30_000);
    assert!(
        after.iter().all(|heard| *heard == Heard::Ignored),
        "{after:?}"
    );
    // What the person said, whole, and then without the others' end of it.
    assert_eq!(talk.script.lock().unwrap().transcribed.len(), 2);
    talk.script.lock().unwrap().says = VecDeque::from(["And test it.".to_owned()]);
    talk.talks(2_000);
    let after = talk.hears(OTHERS, 2_000);
    assert_eq!(is_told(&after, &sent("And test it.")), 1, "{after:?}");
}

#[test]
fn others_talking_on_dont_hold_up_a_turn_that_ended_at_a_pause() {
    let mut talk = among_others(&["Fix the build and"], theirs());
    talk.pauses(300);
    talk.talks(2_000);
    assert_eq!(talk.pauses(400), [early("Fix the build and")]);
    let after = talk.hears(OTHERS, 3_000);
    assert_eq!(is_told(&after, &sent("Fix the build and")), 1, "{after:?}");
}

#[test]
fn nobody_else_is_told_to_talk_for_long_nor_at_all_while_desk_does() {
    let mut talk = among_others(&["In other news"], theirs());
    talk.pauses(300);
    let mut told = Vec::new();
    for _ in 0..3_000 {
        talk.listener
            .feed(&[OTHERS; FRAME], Instant::now(), &mut |h| told.push(h));
    }
    let talks: Vec<_> = told
        .iter()
        .filter(|heard| matches!(heard, Heard::Speaking(_)))
        .collect();
    assert_eq!(talks, [&Heard::Speaking(true), &Heard::Speaking(false)]);
    assert!(!told.iter().any(|heard| matches!(heard, Heard::Early(_))));

    let mut talk = among_others(&["In other news"], theirs());
    talk.listener.speaking();
    talk.listener.playing("Two tests timed out again.");
    let mut told = Vec::new();
    for level in [0.0, OTHERS] {
        for _ in 0..500 {
            talk.listener
                .feed(&[level; FRAME], Instant::now(), &mut |h| told.push(h));
        }
    }
    assert_eq!(told, [Heard::Ignored]);
}

#[test]
fn what_cant_be_told_from_what_others_said_is_never_sent() {
    for (behind, comes_to) in [(false, Heard::Unclear), (true, Heard::Lost)] {
        let mut talk = among_others(&["Fix the build."], Judged::Mixed { behind });
        talk.pauses(300);
        talk.talks(1_000);
        assert_eq!(talk.pauses(700), [early("Fix the build."), comes_to]);
    }
}

#[test]
fn what_was_shown_as_theirs_never_goes_without_a_word() {
    let mut talk = among_others(&["Fix the build."], Judged::Someone);
    talk.pauses(300);
    talk.talks(1_000);
    let heard = [early("Fix the build."), Heard::Unclear];
    assert_eq!(talk.pauses(700), heard);
}

#[test]
fn a_long_turn_of_which_a_part_shown_isnt_theirs_after_all_is_never_sent_as_whole() {
    for (parts, comes) in [
        (vec![Judged::Someone, theirs()], Heard::Unclear),
        (vec![theirs(), Judged::Someone], Heard::Unclear),
        (vec![theirs(), theirs()], sent("One. One.")),
        (vec![theirs(), Judged::Someone, theirs()], Heard::Unclear),
        (
            vec![theirs(), theirs_without_words(), theirs()],
            Heard::Unclear,
        ),
        (vec![theirs(), theirs(), theirs()], sent("One. One. One.")),
    ] {
        let mut talk = in_parts(&["One."], &parts);
        talk.pauses(300);
        let before = talk.talks((parts.len() - 1) * 20_000 + 1_000);
        assert_eq!(before.first(), Some(&early("One.")));
        let is_early = |heard: &Heard| matches!(heard, Heard::Early(_));
        assert!(before.iter().all(is_early), "{before:?}");
        let heard = talk.pauses(1_300);
        assert_eq!(heard.last(), Some(&comes), "{parts:?}: {heard:?}");
        let is_sent = |heard: &&Heard| matches!(heard, Heard::Utterance(_));
        let is_whole = comes != Heard::Unclear;
        assert_eq!(heard.iter().filter(is_sent).count(), usize::from(is_whole));
    }
}

#[test]
fn what_was_shown_is_answered_though_all_of_it_sounds_like_its_own_voice() {
    let says = ["Fix the build now.", "Two tests timed out again."];
    let mut talk = among_others(&says, theirs());
    talk.listener.set_lag(Duration::from_secs(2));
    talk.pauses(300);
    talk.listener.speaking();
    talk.listener.playing(says[1]);
    talk.listener.spoken(Instant::now(), true);
    talk.talks(600);
    assert_eq!(talk.pauses(400), [early(says[0])]);
    talk.hears(OTHERS, 400);
    assert_eq!(talk.pauses(700), [Heard::Unclear]);
}

#[test]
fn a_word_too_short_to_be_noticed_as_others_talk_is_heard_when_they_stop() {
    for (word, comes) in [
        (150, vec![early("Stop."), Heard::You, sent("Stop.")]),
        (0, vec![]),
    ] {
        let mut talk = among_others(&["Stop."], theirs());
        talk.pauses(300);
        assert_eq!(talk.hears(OTHERS, 3_000), [Heard::Ignored]);
        talk.talks(word);
        assert_eq!(talk.pauses(1_500), comes);
        let transcribed = &talk.script.lock().unwrap().transcribed;
        assert!(transcribed.first().is_none_or(|seconds| *seconds == 0.15));
    }
}

/// By then a "stop" could stop something else.
#[test]
fn a_word_over_others_talk_is_asked_for_again_once_it_is_too_old_to_act_on() {
    for (then, comes) in [
        (3_000, vec![early("Stop."), Heard::You, sent("Stop.")]),
        (8_000, vec![Heard::Unclear]),
    ] {
        let mut talk = among_others(&["Stop."], theirs());
        talk.pauses(300);
        assert_eq!(talk.hears(OTHERS, 3_000), [Heard::Ignored]);
        talk.talks(150);
        assert_eq!(talk.hears(OTHERS, then), []);
        assert_eq!(talk.pauses(1_500), comes);
    }
}

/// Whose voice it is can't be told by a look at it, only by all they said.
#[test]
fn a_sentence_over_others_stops_desk_as_it_ends_and_not_as_they_do() {
    let judge = ByLevel {
        comes_to: [theirs()].into(),
        least: JUDGED as u64 + 1,
        ..ByLevel::default()
    };
    let mut talk = judged_by(&["No wait, leave it."], judge);
    talk.listener.speaking();
    talk.listener.playing("Two tests timed out again.");
    talk.pauses(300);
    assert_eq!(talk.hears(OTHERS, 3_000), [Heard::Ignored]);
    assert_eq!(talk.talks(1_000), []);
    assert_eq!(
        talk.hears(OTHERS, 3_000),
        [
            Heard::BargeIn,
            early("No wait, leave it."),
            Heard::You,
            sent("No wait, leave it.")
        ]
    );
    assert_eq!(talk.hears(OTHERS, 6_000), []);
    assert_eq!(talk.pauses(1_500), []);
}

#[test]
fn what_was_shown_is_answered_once_the_button_is_let_go() {
    type Changes = fn(&mut Listener, &mut dyn FnMut(Heard));
    let changes: [Changes; 2] = [
        |listener, out| listener.set_judging(None, Instant::now(), out),
        |listener, _| listener.set_mode(ListenMode::Held, Instant::now()),
    ];
    for changes in changes {
        let mut talk = among_others(&["Fix the build."], theirs());
        talk.pauses(300);
        talk.talks(1_000);
        assert_eq!(talk.pauses(400), [early("Fix the build.")]);
        for before in [vec![Heard::Unclear], vec![]] {
            talk.listener.start_push_to_talk(Instant::now());
            let heard = &mut talk.heard;
            changes(&mut talk.listener, &mut |h| heard.push(h));
            assert_eq!(talk.told(), []);
            talk.talks(1_000);
            let heard = &mut talk.heard;
            talk.listener
                .finish_push_to_talk(Instant::now(), &mut |h| heard.push(h));
            let said = vec![Heard::Transcribing, sent("Fix the build.")];
            assert_eq!(talk.told(), [before, said].concat());
        }
    }
}

#[test]
fn what_was_shown_never_goes_without_a_word_as_who_is_heard_changes() {
    for (from, to) in [
        (None, Some(Thresholds::MEASURED)),
        (Some(Thresholds::MEASURED), None),
    ] {
        let mut talk = among_others(&["Fix the build."], theirs());
        let now = Instant::now();
        talk.listener.set_judging(from, now, &mut |_| {});
        talk.pauses(300);
        talk.talks(1_000);
        assert_eq!(talk.pauses(400), [early("Fix the build.")]);
        let heard = &mut talk.heard;
        talk.listener.set_judging(to, now, &mut |h| heard.push(h));
        assert_eq!(talk.told(), [Heard::Unclear]);
        assert_eq!(talk.pauses(2_000), []);
    }
}

#[test]
fn who_is_heard_can_change_and_what_was_being_said_is_dropped() {
    let mut talk = among_others(&["Fix the build."], theirs());
    let judges = |talk: &mut Talk, judging| {
        let heard = &mut talk.heard;
        talk.listener
            .set_judging(judging, Instant::now(), &mut |h| heard.push(h));
        talk.told()
    };
    talk.pauses(300);
    talk.talks(1_000);
    assert_eq!(judges(&mut talk, Some(Thresholds::MEASURED)), []);
    assert_eq!(judges(&mut talk, None), [Heard::Nothing]);
    assert_eq!(judges(&mut talk, None), []);
    talk.pauses(1_000);
    talk.hears(OTHERS, 1_000);
    let sends = [early("Fix the build."), sent("Fix the build.")];
    assert_eq!(talk.pauses(700), sends);
    assert_eq!(judges(&mut talk, Some(Thresholds::MEASURED)), []);
    talk.hears(OTHERS, 1_000);
    assert_eq!(talk.pauses(700), [Heard::Ignored]);
    talk.talks(1_000);
    let theirs = [
        vec![early("Fix the build."), Heard::You],
        vec![sends[1].clone()],
    ];
    assert_eq!(talk.pauses(700), theirs.concat());
}

#[test]
fn what_is_held_to_say_is_sent_whole_though_who_is_heard_changes_meanwhile() {
    for (from, to) in [
        (None, Some(Thresholds::MEASURED)),
        (Some(Thresholds::MEASURED), None),
    ] {
        let mut talk = among_others(&["Fix the build."], theirs());
        let now = Instant::now();
        talk.listener.set_judging(from, now, &mut |_| {});
        talk.listener.start_push_to_talk(now);
        talk.hears(OTHERS, 1_000);
        let heard = &mut talk.heard;
        talk.listener.set_judging(to, now, &mut |h| heard.push(h));
        assert_eq!(talk.told(), []);
        talk.hears(OTHERS, 1_000);
        let heard = &mut talk.heard;
        talk.listener
            .finish_push_to_talk(now, &mut |h| heard.push(h));
        assert_eq!(talk.told(), [Heard::Transcribing, sent("Fix the build.")]);
    }
}

#[test]
fn a_turn_begun_under_a_judge_isnt_sent_unjudged_after_a_hold() {
    let mut talk = among_others(&["Others.", "Fix the build."], theirs());
    let now = Instant::now();
    talk.hears(OTHERS, 1_000);
    talk.pauses(300);
    talk.told();
    talk.listener.start_push_to_talk(now);
    let heard = &mut talk.heard;
    talk.listener.set_judging(None, now, &mut |h| heard.push(h));
    talk.hears(OTHERS, 1_000);
    let heard = &mut talk.heard;
    talk.listener
        .finish_push_to_talk(now, &mut |h| heard.push(h));
    let sent = |heard: &&Heard| matches!(heard, Heard::Utterance(_));
    assert_eq!(talk.told().iter().filter(sent).count(), 1);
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
