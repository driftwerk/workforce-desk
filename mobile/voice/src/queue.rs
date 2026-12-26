use std::collections::{BTreeMap, VecDeque};

use desk_words::sentences;
use uuid::Uuid;

/// How much of its queue the voice has at once: what it says, and the next,
/// which it makes meanwhile.
const AHEAD: usize = 2;

/// Where something waits to be said, before how long it has.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Rank {
    First,
    /// Answers, and what Desk says of its own.
    InTurn,
    /// What the agent says without being asked.
    Last,
}

/// Whose words a line has.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Whose {
    /// The agent's, in answer to a message where it is known to which.
    Agent(Option<Uuid>),
    Desk,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Say {
    /// One sentence.
    Words(String),
    Tone,
}

/// Something to be said.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    pub say: Say,
    pub whose: Whose,
    /// It only fills the wait for an answer: it isn't said again.
    pub is_meanwhile: bool,
    at: (Rank, u64),
    is_unwanted: bool,
}

impl Line {
    pub fn words(&self) -> Option<&str> {
        match &self.say {
            Say::Words(words) => Some(words),
            Say::Tone => None,
        }
    }

    pub fn answers(&self) -> Option<Uuid> {
        match self.whose {
            Whose::Agent(id) => id,
            Whose::Desk => None,
        }
    }
}

/// What is to be said, in order, and what of it the voice was given and
/// hasn't said yet.
#[derive(Debug, Default)]
pub struct Queue {
    waits: BTreeMap<(Rank, u64), Line>,
    given: VecDeque<Line>,
    count: u64,
}

impl Queue {
    pub fn push(&mut self, rank: Rank, whose: Whose, text: &str) {
        for text in sentences(text) {
            self.add(rank, whose, Say::Words(text), false);
        }
    }

    fn add(&mut self, rank: Rank, whose: Whose, say: Say, is_meanwhile: bool) {
        self.count += 1;
        let line = Line {
            say,
            whose,
            is_meanwhile,
            at: (rank, self.count),
            is_unwanted: false,
        };
        self.waits.insert(line.at, line);
    }

    /// Adds what only fills a wait.
    pub fn meanwhile(&mut self, say: Say) {
        self.add(Rank::First, Whose::Desk, say, true);
    }

    /// The next to give to the voice, if it has room.
    pub fn give(&mut self) -> Option<Line> {
        if self.given.len() >= AHEAD {
            return None;
        }
        let (_, line) = self.waits.pop_first()?;
        self.given.push_back(line.clone());
        Some(line)
    }

    /// What the voice says now, or is about to.
    pub fn now(&self) -> Option<&Line> {
        self.given.front()
    }

    /// The voice has said the first it was given.
    pub fn said(&mut self) -> Option<Line> {
        self.given.pop_front()
    }

    /// The voice won't say the first `count` it was given: those still wanted
    /// wait again, where they were.
    pub fn dropped(&mut self, count: usize) {
        let count = count.min(self.given.len());
        for line in self.given.drain(..count) {
            if !line.is_unwanted && !line.is_meanwhile {
                self.waits.insert(line.at, line);
            }
        }
    }

    /// Nothing of it is wanted any more: the messages it answered.
    pub fn clear(&mut self) -> Vec<Uuid> {
        let waits = std::mem::take(&mut self.waits);
        let answered: Vec<Uuid> = waits
            .values()
            .chain(self.given.iter().filter(|line| !line.is_unwanted))
            .filter_map(Line::answers)
            .collect();
        self.given
            .iter_mut()
            .for_each(|line| line.is_unwanted = true);
        answered
    }

    /// Takes out what Desk has yet to say of `text`; whether that was all.
    pub fn takes_back(&mut self, text: &str) -> bool {
        let (lines, before) = (sentences(text), self.waits.len());
        self.waits.retain(|_, line| {
            let is_it = |words| lines.iter().any(|line| line == words);
            line.whose != Whose::Desk || !line.words().is_some_and(is_it)
        });
        before - self.waits.len() == lines.len()
    }

    pub fn is_given(&self) -> bool {
        !self.given.is_empty()
    }

    /// Whether anything of the answer to `id` is still to be said.
    pub fn answers(&self, id: Uuid) -> bool {
        let mut lines = self.waits.values().chain(&self.given);
        lines.any(|line| !line.is_unwanted && line.answers() == Some(id))
    }

    pub fn is_empty(&self) -> bool {
        self.waits.is_empty() && self.given.is_empty()
    }

    /// How many letters of the agent's own wait to be said.
    pub fn agents(&self) -> usize {
        let waits = self.waits.values();
        waits
            .filter(|line| line.whose != Whose::Desk)
            .filter_map(Line::words)
            .map(str::len)
            .sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(queue: &mut Queue) -> Vec<String> {
        std::iter::from_fn(|| {
            let line = queue.give()?;
            queue.said();
            line.words().map(str::to_owned)
        })
        .collect()
    }

    fn queue() -> Queue {
        let mut queue = Queue::default();
        queue.push(Rank::Last, Whose::Agent(None), "By the way it rains.");
        queue.push(Rank::InTurn, Whose::Desk, "One of it here. Two of it here.");
        queue.push(Rank::InTurn, Whose::Desk, "Three of it here.");
        queue
    }

    #[test]
    fn the_voice_has_two_at_most_and_what_wasnt_asked_for_comes_last() {
        let mut queue = queue();
        assert!(queue.give().is_some() && queue.give().is_some());
        assert_eq!(queue.give(), None);
        queue.said();
        queue.said();
        assert_eq!(
            texts(&mut queue),
            ["Three of it here.", "By the way it rains."]
        );
        assert!(queue.is_empty());
    }

    #[test]
    fn what_wasnt_said_waits_where_it_was() {
        let mut queue = queue();
        queue.give();
        queue.dropped(1);
        let first = queue.give().unwrap();
        assert_eq!(first.words(), Some("One of it here."));
        queue.give();
        queue.said();
        // One given after the voice had dropped those before it.
        queue.dropped(1);
        assert_eq!(texts(&mut queue)[0], "Two of it here.");
    }

    #[test]
    fn what_isnt_wanted_or_only_filled_a_wait_isnt_said_again() {
        let mut queue = Queue::default();
        let id = Uuid::new_v4();
        queue.push(
            Rank::InTurn,
            Whose::Agent(Some(id)),
            "An answer of some length.",
        );
        queue.give();
        assert_eq!(queue.clear(), [id]);
        assert!(queue.clear().is_empty());
        queue.dropped(1);
        assert!(queue.is_empty());
        queue.meanwhile(Say::Tone);
        queue.give();
        queue.dropped(1);
        assert!(queue.is_empty());
    }
}
