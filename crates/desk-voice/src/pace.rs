//! When a pause ends a turn.

use std::time::{Duration, Instant};

use crate::resample::SPEECH_RATE;

/// How much quiet ends a turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Pace {
    /// After this much, what was said so far is heard.
    pub look: Duration,
    /// After this much, the turn is over.
    pub end: Duration,
    /// The same, where the words break off mid-sentence or can't be told to
    /// be whole.
    pub unfinished: Duration,
}

impl Pace {
    /// A conversation where each answer is waited for.
    pub const TALK: Pace = Pace {
        look: Duration::from_millis(300),
        end: Duration::from_millis(600),
        unfinished: Duration::from_millis(1_200),
    };

    /// A learner's: two seconds, to think of the next word.
    pub(crate) const LEARNER: Pace = Pace {
        look: Duration::from_millis(700),
        end: Duration::from_secs(2),
        unfinished: Duration::from_secs(2),
    };

    /// How much more quiet than `look` ends a turn, in samples.
    pub(crate) fn wait(&self, is_whole: bool) -> u64 {
        let quiet = if is_whole { self.end } else { self.unfinished };
        samples(quiet.saturating_sub(self.look))
    }
}

/// When a turn's end was known, counted from when they stopped talking.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TurnTimes {
    pub ended: Instant,
    /// The last of its words was heard.
    pub words: Duration,
    /// The turn was taken to be over.
    pub decided: Duration,
    /// Whose voice it was was known, where that is judged.
    pub judged: Option<Duration>,
}

pub(crate) const fn samples(time: Duration) -> u64 {
    time.as_millis() as u64 * SPEECH_RATE as u64 / 1_000
}

/// English words that a sentence goes on after.
const JOINING: [&str; 27] = [
    "a", "about", "an", "and", "because", "but", "er", "erm", "for", "from", "if", "into", "my",
    "of", "or", "our", "so", "than", "the", "their", "to", "uh", "um", "when", "while", "with",
    "your",
];

/// Whether `text` (English) breaks off mid-sentence, whatever ends it.
pub(crate) fn is_unfinished(text: &str) -> bool {
    text.split(|c: char| !c.is_alphanumeric() && c != '\'' && c != '’')
        .rfind(|word| !word.is_empty())
        .is_some_and(|last| JOINING.contains(&last.to_lowercase().as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sentence_that_ends_on_a_joining_word_is_unfinished() {
        for text in ["Fix the build and", "Look at the.", "It's, um...", "SO"] {
            assert!(is_unfinished(text), "{text}");
        }
        for text in ["", "...", "Fix the build.", "Play the band", "No, don't"] {
            assert!(!is_unfinished(text), "{text}");
        }
    }

    #[test]
    fn a_pause_is_counted_from_where_the_first_look_was() {
        assert_eq!(Pace::TALK.wait(true), 4_800);
        assert_eq!(Pace::TALK.wait(false), 14_400);
        assert_eq!(Pace::LEARNER.wait(true), 20_800);
    }
}
