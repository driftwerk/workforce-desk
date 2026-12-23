//! Who the user is talking to, and when they've stopped: wake by name, then
//! follow-ups without it until a farewell or a stretch of silence. Or, while
//! one conversation holds the microphone, everything said (or only what's
//! held) is for it. Pure, with time passed in, so every rule is tested
//! without audio.

use std::time::{Duration, Instant};

use crate::Utterance;
use crate::address::{addressed, is_farewell, strip_name};

#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// Silence (no one speaking, nothing being said back) that ends a conversation.
    pub follow_up: Duration,
    /// After playback stops, keyword hits are still taken as our own echo.
    pub echo_tail: Duration,
    /// The longest a sent request holds the conversation open waiting for a reply.
    pub reply_wait: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            follow_up: Duration::from_secs(8),
            echo_tail: Duration::from_millis(600),
            reply_wait: Duration::from_secs(90),
        }
    }
}

/// How the microphone is listened to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ListenMode {
    /// Wake on a roster name, then follow-ups until a farewell or silence.
    #[default]
    Names,
    /// Every utterance is for the conversation holding the microphone: no
    /// name, no silence that ends it, no farewell. It lasts until the app
    /// lets the microphone go.
    Open,
    /// Only push-to-talk is heard.
    Held,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Phase {
    Idle,
    /// A name was heard; the request is in this speech segment or the next.
    Named {
        agent: String,
        this_segment: bool,
        resume: Option<String>,
    },
    /// Talking with `agent`: speech is a follow-up.
    Engaged(String),
}

/// What a finished stretch of speech comes to.
#[derive(Debug, Clone, PartialEq)]
pub enum Transcript {
    Request(Utterance),
    NotToThem(NotToThem),
}

/// `name` was heard, but `text` (possibly empty) didn't open with it.
#[derive(Debug, Clone, PartialEq)]
pub struct NotToThem {
    pub name: String,
    pub text: String,
}

impl NotToThem {
    /// What the person is told, since nothing was sent.
    pub fn message(&self) -> String {
        let name = &self.name;
        if self.text.is_empty() {
            format!("Heard “{name}”, but couldn’t make out what was said.")
        } else {
            format!("Heard “{name}”, but what followed wasn’t said to them, so nothing was sent.")
        }
    }
}

pub struct Conversation {
    timing: Timing,
    mode: ListenMode,
    phase: Phase,
    last: Instant,
    in_speech: bool,
    speaking: bool,
    quiet_until: Option<Instant>,
    awaiting: Option<Instant>,
}

impl Conversation {
    pub fn new(timing: Timing, now: Instant) -> Self {
        Self {
            timing,
            mode: ListenMode::Names,
            phase: Phase::Idle,
            last: now,
            in_speech: false,
            speaking: false,
            quiet_until: None,
            awaiting: None,
        }
    }

    pub fn phase(&self) -> &Phase {
        &self.phase
    }

    pub fn mode(&self) -> ListenMode {
        self.mode
    }

    /// Listens this way from now on. Whatever conversation was going on by
    /// name is over: the microphone has a new owner, or is given back.
    pub fn set_mode(&mut self, mode: ListenMode, now: Instant) {
        if self.mode == mode {
            return;
        }
        self.mode = mode;
        self.end();
        self.last = now;
    }

    pub fn is_speaking(&self) -> bool {
        self.speaking
    }

    fn engaged_agent(&self) -> Option<String> {
        match &self.phase {
            Phase::Engaged(a) => Some(a.clone()),
            Phase::Named { resume, .. } => resume.clone(),
            Phase::Idle => None,
        }
    }

    /// The spotter heard `agent`. False when it's taken as our own voice:
    /// during playback and just after it, and when names don't wake us.
    pub fn keyword(&mut self, agent: &str, now: Instant) -> bool {
        if self.mode != ListenMode::Names
            || self.speaking
            || self.quiet_until.is_some_and(|t| now < t)
        {
            return false;
        }
        self.phase = Phase::Named {
            agent: agent.to_string(),
            this_segment: true,
            resume: self.engaged_agent(),
        };
        self.last = now;
        true
    }

    /// The name was heard before this stretch of speech began: what was said
    /// is for them, whether or not it opens with the name.
    pub fn named_before_speech(&mut self) {
        if let Phase::Named { this_segment, .. } = &mut self.phase {
            *this_segment = false;
        }
    }

    /// Speech began. Over playback it may or may not be someone talking: see
    /// [`interrupted`](Self::interrupted).
    pub fn speech_started(&mut self, now: Instant) {
        self.in_speech = true;
        self.last = now;
    }

    /// Someone talked over playback. True when something was playing: stop it.
    pub fn interrupted(&mut self) -> bool {
        let barge = self.speaking;
        if barge {
            self.speaking = false;
            self.quiet_until = None;
        }
        barge
    }

    pub fn speech_ended(&mut self, now: Instant) {
        self.in_speech = false;
        self.last = now;
    }

    /// Whether a finished speech segment is worth transcribing.
    pub fn wants_transcript(&self) -> bool {
        match self.mode {
            ListenMode::Names => self.phase != Phase::Idle,
            ListenMode::Open => true,
            ListenMode::Held => false,
        }
    }

    /// A speech segment's transcript; what to send, if anything.
    pub fn transcript(&mut self, text: &str, now: Instant) -> Option<Transcript> {
        self.last = now;
        let text = text.trim();
        match self.mode {
            ListenMode::Names => {}
            ListenMode::Open => {
                return (!text.is_empty()).then(|| Transcript::Request(Utterance::new(None, text)));
            }
            ListenMode::Held => return None,
        }
        match std::mem::replace(&mut self.phase, Phase::Idle) {
            Phase::Idle => None,
            Phase::Named {
                agent,
                this_segment,
                resume,
            } => {
                let request = match strip_name(text, &agent) {
                    Some(rest) => rest,
                    None if this_segment => {
                        return match resume {
                            Some(was) if !text.is_empty() => self.request(was, None, text, now),
                            resume => {
                                self.phase = resume.map_or(Phase::Idle, Phase::Engaged);
                                Some(Transcript::NotToThem(NotToThem {
                                    name: agent,
                                    text: text.to_string(),
                                }))
                            }
                        };
                    }
                    None => text,
                };
                if request.is_empty() {
                    self.phase = Phase::Named {
                        agent,
                        this_segment: false,
                        resume,
                    };
                    return None;
                }
                self.request(agent.clone(), Some(agent), request, now)
            }
            Phase::Engaged(agent) => self.request(agent, None, text, now),
        }
    }

    /// `text` for `agent`. A farewell ends the conversation; nothing made out
    /// keeps it going, with nothing sent.
    fn request(
        &mut self,
        agent: String,
        named: Option<String>,
        text: &str,
        now: Instant,
    ) -> Option<Transcript> {
        if is_farewell(text) {
            self.end();
            return None;
        }
        self.phase = Phase::Engaged(agent);
        if text.is_empty() {
            return None;
        }
        self.awaiting = Some(now);
        Some(Transcript::Request(Utterance::new(named, text)))
    }

    /// Push-to-talk: always sent. Listening by name, a leading roster name
    /// addresses it; otherwise it is the microphone owner's whatever it
    /// opens with.
    pub fn push_to_talk(
        &mut self,
        text: &str,
        names: &[String],
        now: Instant,
    ) -> Option<Utterance> {
        self.last = now;
        let (agent, text) = match addressed(text, names).filter(|_| self.mode == ListenMode::Names)
        {
            Some((name, rest)) => (Some(name.to_string()), rest),
            None => (None, text.trim()),
        };
        if text.is_empty() {
            return None;
        }
        if matches!(self.phase, Phase::Engaged(_)) {
            if is_farewell(text) {
                self.end();
                return None;
            }
            self.awaiting = Some(now);
        }
        Some(Utterance::new(agent, text))
    }

    pub fn speaking(&mut self) {
        self.speaking = true;
    }

    /// Playback finished: the reply has been said when `replied`, else only
    /// something meanwhile, and the reply is still awaited.
    pub fn spoken(&mut self, now: Instant, replied: bool) {
        self.speaking = false;
        self.quiet_until = Some(now + self.timing.echo_tail);
        self.last = now;
        if replied {
            self.awaiting = None;
        }
    }

    /// Ends the conversation after the silence; true when it did.
    pub fn tick(&mut self, now: Instant) -> bool {
        if self.mode != ListenMode::Names
            || self.phase == Phase::Idle
            || self.in_speech
            || self.speaking
        {
            return false;
        }
        if self
            .awaiting
            .is_some_and(|t| now.duration_since(t) < self.timing.reply_wait)
        {
            return false;
        }
        if now.duration_since(self.last) < self.timing.follow_up {
            return false;
        }
        self.end();
        true
    }

    fn end(&mut self) {
        self.phase = Phase::Idle;
        self.awaiting = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Clock(Instant);

    impl Clock {
        fn at(&self, ms: u64) -> Instant {
            self.0 + Duration::from_millis(ms)
        }
    }

    fn start() -> (Conversation, Clock) {
        let clock = Clock(Instant::now());
        (Conversation::new(Timing::default(), clock.at(0)), clock)
    }

    fn said(
        c: &mut Conversation,
        clock: &Clock,
        from: u64,
        to: u64,
        text: &str,
    ) -> Option<Transcript> {
        c.speech_started(clock.at(from));
        c.speech_ended(clock.at(to));
        c.transcript(text, clock.at(to))
    }

    fn u(agent: Option<&str>, text: &str) -> Option<Utterance> {
        Some(Utterance::new(agent.map(String::from), text))
    }

    fn sent(agent: Option<&str>, text: &str) -> Option<Transcript> {
        u(agent, text).map(Transcript::Request)
    }

    fn not_to(name: &str, text: &str) -> Option<Transcript> {
        Some(Transcript::NotToThem(NotToThem {
            name: name.into(),
            text: text.into(),
        }))
    }

    #[test]
    fn a_name_starts_a_conversation_and_follow_ups_need_no_name() {
        let (mut c, clock) = start();
        c.speech_started(clock.at(0));
        assert!(c.keyword("Atlas", clock.at(500)));
        c.speech_ended(clock.at(2_000));
        assert_eq!(
            c.transcript("Atlas, what failed overnight?", clock.at(2_000)),
            sent(Some("Atlas"), "what failed overnight?")
        );
        c.speaking();
        c.spoken(clock.at(6_000), true);
        assert_eq!(
            said(&mut c, &clock, 7_000, 8_000, "And the night before?"),
            sent(None, "And the night before?")
        );
        assert_eq!(c.phase(), &Phase::Engaged("Atlas".into()));
    }

    #[test]
    fn speech_without_a_name_is_ignored_when_idle() {
        let (mut c, clock) = start();
        assert!(!c.wants_transcript());
        assert_eq!(
            said(&mut c, &clock, 0, 1_000, "what failed overnight"),
            None
        );
    }

    #[test]
    fn a_bare_name_waits_for_the_request() {
        let (mut c, clock) = start();
        c.speech_started(clock.at(0));
        c.keyword("Atlas", clock.at(400));
        c.speech_ended(clock.at(700));
        assert_eq!(c.transcript("Atlas.", clock.at(700)), None);
        assert!(c.wants_transcript());
        assert_eq!(
            said(&mut c, &clock, 1_500, 3_000, "What failed overnight?"),
            sent(Some("Atlas"), "What failed overnight?")
        );
    }

    #[test]
    fn a_name_the_transcript_does_not_open_with_was_a_false_wake() {
        let (mut c, clock) = start();
        c.speech_started(clock.at(0));
        c.keyword("Atlas", clock.at(900));
        c.speech_ended(clock.at(2_000));
        assert_eq!(
            c.transcript("I asked atlas yesterday", clock.at(2_000)),
            not_to("Atlas", "I asked atlas yesterday")
        );
        assert_eq!(c.phase(), &Phase::Idle);
    }

    #[test]
    fn a_name_heard_with_nothing_made_out_says_so() {
        let (mut c, clock) = start();
        c.speech_started(clock.at(0));
        c.keyword("Atlas", clock.at(300));
        c.speech_ended(clock.at(1_000));
        assert_eq!(c.transcript("  ", clock.at(1_000)), not_to("Atlas", ""));
        assert_eq!(c.phase(), &Phase::Idle);
    }

    #[test]
    fn a_name_said_before_its_speech_addresses_what_follows() {
        let (mut c, clock) = start();
        assert!(c.keyword("Robin", clock.at(0)));
        c.speech_started(clock.at(1_300));
        c.speech_ended(clock.at(2_300));
        c.named_before_speech();
        assert_eq!(
            c.transcript("How are you?", clock.at(2_300)),
            sent(Some("Robin"), "How are you?")
        );
        assert_eq!(c.phase(), &Phase::Engaged("Robin".into()));
        assert_eq!(
            said(&mut c, &clock, 4_000, 6_000, "And what's on today?"),
            sent(None, "And what's on today?")
        );
    }

    #[test]
    fn a_name_said_with_no_speech_after_it_times_out() {
        let (mut c, clock) = start();
        assert!(c.keyword("Robin", clock.at(0)));
        assert!(!c.tick(clock.at(7_900)));
        assert!(c.tick(clock.at(8_000)));
        assert_eq!(c.phase(), &Phase::Idle);
    }

    #[test]
    fn being_told_is_said_in_plain_words() {
        let told = |text: &str| {
            NotToThem {
                name: "Robin".into(),
                text: text.into(),
            }
            .message()
        };
        assert_eq!(
            told(""),
            "Heard “Robin”, but couldn’t make out what was said."
        );
        assert_eq!(
            told("I asked robin yesterday"),
            "Heard “Robin”, but what followed wasn’t said to them, so nothing was sent."
        );
    }

    #[test]
    fn a_false_wake_on_a_farewell_ends_the_conversation() {
        let (mut c, clock) = start();
        c.speech_started(clock.at(0));
        c.keyword("Atlas", clock.at(300));
        c.speech_ended(clock.at(1_000));
        c.transcript("Atlas, status?", clock.at(1_000));
        c.speech_started(clock.at(2_000));
        c.keyword("Allan", clock.at(2_300));
        c.speech_ended(clock.at(3_000));
        assert_eq!(c.transcript("Thanks, that's all.", clock.at(3_000)), None);
        assert_eq!(c.phase(), &Phase::Idle);
    }

    #[test]
    fn a_false_wake_mid_conversation_is_a_follow_up() {
        let (mut c, clock) = start();
        c.speech_started(clock.at(0));
        c.keyword("Atlas", clock.at(300));
        c.speech_ended(clock.at(1_000));
        c.transcript("Atlas, status?", clock.at(1_000));
        c.speech_started(clock.at(2_000));
        c.keyword("Allan", clock.at(2_500));
        c.speech_ended(clock.at(3_000));
        assert_eq!(
            c.transcript("ask about it later", clock.at(3_000)),
            sent(None, "ask about it later")
        );
        assert_eq!(c.phase(), &Phase::Engaged("Atlas".into()));
        c.speech_started(clock.at(4_000));
        c.keyword("Allan", clock.at(4_300));
        c.speech_ended(clock.at(5_000));
        assert_eq!(c.transcript("", clock.at(5_000)), not_to("Allan", ""));
        assert_eq!(c.phase(), &Phase::Engaged("Atlas".into()));
    }

    #[test]
    fn nothing_made_out_in_a_conversation_is_not_sent() {
        let (mut c, clock) = start();
        c.speech_started(clock.at(0));
        c.keyword("Atlas", clock.at(300));
        c.speech_ended(clock.at(1_000));
        c.transcript("Atlas, status?", clock.at(1_000));
        assert_eq!(said(&mut c, &clock, 2_000, 3_000, " "), None);
        assert_eq!(c.phase(), &Phase::Engaged("Atlas".into()));
        assert_eq!(
            said(&mut c, &clock, 4_000, 5_000, "and the build?"),
            sent(None, "and the build?")
        );
    }

    #[test]
    fn naming_someone_else_switches_agent() {
        let (mut c, clock) = start();
        c.speech_started(clock.at(0));
        c.keyword("Atlas", clock.at(300));
        c.speech_ended(clock.at(1_000));
        c.transcript("Atlas, status?", clock.at(1_000));
        c.speech_started(clock.at(2_000));
        c.keyword("Allan", clock.at(2_300));
        c.speech_ended(clock.at(3_000));
        assert_eq!(
            c.transcript("Allan, and yours?", clock.at(3_000)),
            sent(Some("Allan"), "and yours?")
        );
        assert_eq!(c.phase(), &Phase::Engaged("Allan".into()));
    }

    #[test]
    fn eight_seconds_of_silence_ends_it() {
        let (mut c, clock) = start();
        c.speech_started(clock.at(0));
        c.keyword("Atlas", clock.at(300));
        c.speech_ended(clock.at(1_000));
        c.transcript("Atlas, status?", clock.at(1_000));
        c.speaking();
        c.spoken(clock.at(3_000), true);
        assert!(!c.tick(clock.at(10_900)));
        assert!(c.tick(clock.at(11_000)));
        assert_eq!(c.phase(), &Phase::Idle);
        assert_eq!(said(&mut c, &clock, 12_000, 13_000, "and then?"), None);
    }

    #[test]
    fn a_bare_name_also_times_out() {
        let (mut c, clock) = start();
        c.speech_started(clock.at(0));
        c.keyword("Atlas", clock.at(300));
        c.speech_ended(clock.at(600));
        c.transcript("Atlas", clock.at(600));
        assert!(c.tick(clock.at(8_600)));
    }

    #[test]
    fn what_is_said_meanwhile_leaves_the_reply_awaited() {
        let (mut c, clock) = start();
        c.speech_started(clock.at(0));
        c.keyword("Atlas", clock.at(300));
        c.speech_ended(clock.at(1_000));
        c.transcript("Atlas, check my email", clock.at(1_000));
        c.speaking();
        c.spoken(clock.at(3_000), false);
        assert!(!c.tick(clock.at(30_000)));
        assert_eq!(c.phase(), &Phase::Engaged("Atlas".into()));
        c.speaking();
        c.spoken(clock.at(40_000), true);
        assert!(!c.tick(clock.at(47_000)));
        assert!(c.tick(clock.at(48_000)));
    }

    #[test]
    fn waiting_for_a_reply_is_not_silence() {
        let (mut c, clock) = start();
        c.speech_started(clock.at(0));
        c.keyword("Atlas", clock.at(300));
        c.speech_ended(clock.at(1_000));
        c.transcript("Atlas, run the suite", clock.at(1_000));
        assert!(!c.tick(clock.at(30_000)));
        c.speaking();
        c.spoken(clock.at(40_000), true);
        assert!(!c.tick(clock.at(47_000)));
        assert!(c.tick(clock.at(48_000)));
    }

    #[test]
    fn a_reply_that_never_comes_lets_it_end() {
        let (mut c, clock) = start();
        c.speech_started(clock.at(0));
        c.keyword("Atlas", clock.at(300));
        c.speech_ended(clock.at(1_000));
        c.transcript("Atlas, run the suite", clock.at(1_000));
        assert!(!c.tick(clock.at(60_000)));
        assert!(c.tick(clock.at(91_000)));
    }

    #[test]
    fn long_speech_is_not_silence() {
        let (mut c, clock) = start();
        c.speech_started(clock.at(0));
        c.keyword("Atlas", clock.at(300));
        assert!(!c.tick(clock.at(15_000)));
    }

    #[test]
    fn thanks_ends_it_without_sending() {
        let (mut c, clock) = start();
        c.speech_started(clock.at(0));
        c.keyword("Atlas", clock.at(300));
        c.speech_ended(clock.at(1_000));
        c.transcript("Atlas, status?", clock.at(1_000));
        assert_eq!(
            said(&mut c, &clock, 2_000, 2_600, "Thanks, that's all."),
            None
        );
        assert_eq!(c.phase(), &Phase::Idle);
    }

    #[test]
    fn our_own_voice_does_not_wake_us() {
        let (mut c, clock) = start();
        c.speaking();
        assert!(!c.keyword("Atlas", clock.at(100)));
        c.spoken(clock.at(1_000), true);
        assert!(!c.keyword("Atlas", clock.at(1_400)));
        assert!(c.keyword("Atlas", clock.at(1_700)));
    }

    #[test]
    fn speech_over_playback_stops_it_only_when_it_interrupts() {
        let (mut c, clock) = start();
        c.speaking();
        c.speech_started(clock.at(200));
        assert!(
            c.is_speaking(),
            "the start of a sound isn't an interruption"
        );
        assert!(!c.keyword("Atlas", clock.at(300)));
        assert!(c.interrupted());
        assert!(!c.is_speaking());
        assert!(c.keyword("Atlas", clock.at(400)));
        c.speech_ended(clock.at(900));
        assert!(!c.interrupted());
    }

    #[test]
    fn push_to_talk_is_always_sent_and_may_name_someone() {
        let (mut c, clock) = start();
        let names = ["Atlas", "Allan"].map(String::from);
        assert_eq!(
            c.push_to_talk("what failed overnight?", &names, clock.at(0)),
            u(None, "what failed overnight?")
        );
        assert_eq!(
            c.push_to_talk("Allan, what's left?", &names, clock.at(0)),
            u(Some("Allan"), "what's left?")
        );
        assert_eq!(c.push_to_talk("  ", &names, clock.at(0)), None);
        assert_eq!(c.phase(), &Phase::Idle);
    }

    fn open(c: &mut Conversation, clock: &Clock) {
        c.set_mode(ListenMode::Open, clock.at(0));
        assert_eq!(c.mode(), ListenMode::Open);
    }

    #[test]
    fn an_open_microphone_sends_everything_without_a_name() {
        let (mut c, clock) = start();
        open(&mut c, &clock);
        assert!(c.wants_transcript());
        assert_eq!(
            said(&mut c, &clock, 0, 1_000, " what failed overnight? "),
            sent(None, "what failed overnight?")
        );
        // A leading name is part of what was said, not who it's for.
        assert_eq!(
            said(&mut c, &clock, 2_000, 3_000, "Allan, and yours?"),
            sent(None, "Allan, and yours?")
        );
        assert_eq!(said(&mut c, &clock, 4_000, 4_300, "  "), None);
    }

    #[test]
    fn an_open_microphone_is_not_ended_by_silence_or_thanks() {
        let (mut c, clock) = start();
        open(&mut c, &clock);
        assert!(!c.keyword("Atlas", clock.at(100)), "names don't wake it");
        assert!(!c.tick(clock.at(600_000)));
        assert_eq!(
            said(&mut c, &clock, 600_000, 601_000, "Thanks, that's all."),
            sent(None, "Thanks, that's all.")
        );
        assert!(!c.tick(clock.at(700_000)));
    }

    #[test]
    fn a_held_microphone_hears_only_push_to_talk() {
        let (mut c, clock) = start();
        c.set_mode(ListenMode::Held, clock.at(0));
        assert!(!c.wants_transcript());
        assert!(!c.keyword("Atlas", clock.at(100)));
        assert_eq!(said(&mut c, &clock, 0, 1_000, "Atlas, status?"), None);
        let names = ["Atlas", "Allan"].map(String::from);
        assert_eq!(
            c.push_to_talk("Allan, what's left?", &names, clock.at(2_000)),
            u(None, "Allan, what's left?")
        );
    }

    #[test]
    fn handing_the_microphone_over_ends_a_conversation_by_name() {
        let (mut c, clock) = start();
        c.speech_started(clock.at(0));
        c.keyword("Atlas", clock.at(300));
        c.speech_ended(clock.at(1_000));
        c.transcript("Atlas, status?", clock.at(1_000));
        assert_eq!(c.phase(), &Phase::Engaged("Atlas".into()));
        open(&mut c, &clock);
        c.set_mode(ListenMode::Names, clock.at(2_000));
        assert_eq!(c.phase(), &Phase::Idle);
        assert_eq!(said(&mut c, &clock, 3_000, 4_000, "and then?"), None);
    }
}
