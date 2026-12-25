//! What is said aloud of what an agent writes: whole sentences, as soon as
//! each is there, in order and each once, however its words come.

mod markdown;

use std::collections::BTreeSet;

use markdown::{Piece, Shown, read};

/// One answer as it is written, and how far it was said.
#[derive(Debug, Default)]
pub struct Speech {
    text: String,
    /// Where each stream of it starts: a workspace takes back the last alone.
    streams: Vec<usize>,
    /// How much of `text` was dealt with.
    at: usize,
    said: Vec<String>,
    shown: BTreeSet<Shown>,
    /// What was written may be written anew: what was said of it is passed
    /// over until something new comes.
    is_again: bool,
    /// Whole messages said beside what was streamed.
    asides: Vec<String>,
}

impl Speech {
    pub fn text(&self) -> &str {
        &self.text
    }

    /// Whether the agent wrote anything.
    pub fn has_words(&self) -> bool {
        !self.text.trim().is_empty() || !self.asides.is_empty()
    }

    /// A stream of it starts.
    pub fn starts(&mut self) -> Vec<String> {
        let said = self.pauses();
        self.streams.push(self.text.len());
        said
    }

    pub fn adds(&mut self, piece: &str) -> Vec<String> {
        self.text.push_str(piece);
        self.says(false)
    }

    /// The agent does something else before it writes on: a sentence it broke
    /// off is said as it is.
    pub fn pauses(&mut self) -> Vec<String> {
        self.says(true)
    }

    /// The stream under way is taken back, to be written anew.
    pub fn takes_back(&mut self) {
        let start = self.streams.last().copied().unwrap_or(0);
        self.text.truncate(start);
        if self.at > start {
            self.at = start;
            self.is_again = true;
        }
    }

    /// All that was written so far is `whole`, as told after some of it may
    /// have been missed.
    pub fn stands_at(&mut self, whole: &str) -> Vec<String> {
        self.goes_on_in(whole);
        self.says(false)
    }

    /// The answer is over, and was kept as `whole`: all of it, or its last
    /// stream alone.
    pub fn kept_as(&mut self, whole: &str) -> Vec<String> {
        if self.asides.iter().any(|aside| is_same(aside, whole)) {
            return Vec::new();
        }
        self.goes_on_in(whole);
        self.says(true)
    }

    /// The agent says `whole` at once, beside what it streams.
    pub fn tells(&mut self, whole: &str) -> Vec<String> {
        let last = self.streams.last().copied().unwrap_or(0);
        if whole.trim().is_empty()
            || is_same(&self.text, whole)
            || is_same(&self.text[last..], whole)
        {
            return self.pauses();
        }
        let mut said = self.pauses();
        let (_, pieces) = read(whole, true);
        said.extend(self.voiced(pieces));
        self.asides.push(whole.to_owned());
        said
    }

    fn says(&mut self, is_over: bool) -> Vec<String> {
        let is_line_start =
            self.at == 0 || self.streams.contains(&self.at) || self.text[..self.at].ends_with('\n');
        let rest = &self.text[self.at..];
        let (taken, pieces) = match is_line_start {
            true => read(rest, is_over),
            false => markdown::read_on(rest, is_over),
        };
        self.at += taken;
        self.voiced(pieces)
    }

    fn voiced(&mut self, pieces: Vec<Piece>) -> Vec<String> {
        pieces
            .into_iter()
            .filter_map(|piece| match piece {
                Piece::Sentence(text) => {
                    self.is_again &= self.said.contains(&text);
                    (!self.is_again).then(|| {
                        self.said.push(text.clone());
                        text
                    })
                }
                Piece::Shown(what) => self.shown.insert(what).then(|| what.phrase().to_owned()),
            })
            .collect()
    }

    /// Has `whole` for what was written, dealt with as far as it repeats what
    /// was: from the start, or from where a stream started.
    fn goes_on_in(&mut self, whole: &str) {
        let done = &self.text[..self.at];
        let from = std::iter::once(0)
            .chain(self.streams.iter().copied())
            .filter(|start| *start <= self.at && (*start == 0 || *start < self.at))
            .find_map(|start| after(whole, &done[start..]).map(|end| (start, end)));
        let is_known = !done.is_empty() && is_within(whole, done);
        match from {
            Some((start, end)) => {
                self.streams = self
                    .streams
                    .iter()
                    .filter_map(|stream| after(whole, self.text.get(start..*stream)?))
                    .collect();
                self.at = end;
            }
            None if is_known => {
                self.at = whole.len();
                self.streams.clear();
            }
            None => {
                self.at = 0;
                self.streams.clear();
                self.is_again = !self.said.is_empty();
            }
        }
        self.text = whole.to_owned();
    }
}

fn letters(text: &str) -> impl Iterator<Item = char> {
    text.chars().filter(|c| !c.is_whitespace())
}

fn is_same(one: &str, other: &str) -> bool {
    letters(one).eq(letters(other))
}

/// Where `whole` goes on after `start`, whatever the space between their
/// words: none if it doesn't start so.
fn after(whole: &str, start: &str) -> Option<usize> {
    let mut rest = whole
        .char_indices()
        .filter(|(_, c)| !c.is_whitespace())
        .map(|(at, c)| (at + c.len_utf8(), c));
    letters(start).try_fold(0, |_, letter| {
        rest.next()
            .filter(|(_, c)| *c == letter)
            .map(|(end, _)| end)
    })
}

fn is_within(part: &str, whole: &str) -> bool {
    let part: String = letters(part).collect();
    letters(whole).collect::<String>().contains(&part)
}

#[cfg(test)]
mod tests;
