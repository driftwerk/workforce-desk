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
    /// Where each piece of it that was dealt with ends.
    ends: Vec<usize>,
    /// How much of `text` was told of, and whether that isn't how it starts
    /// any more.
    told: usize,
    is_rewritten: bool,
    /// What was written may be written anew: what was said of it is passed
    /// over until something new comes.
    is_again: bool,
    /// Whole messages said beside what was streamed.
    asides: Vec<String>,
}

impl Speech {
    /// What was written since this was last asked, or all of it if it was
    /// written anew.
    pub fn news(&mut self) -> Option<(String, bool)> {
        let is_anew = std::mem::take(&mut self.is_rewritten) && self.told > 0;
        let from = if is_anew { 0 } else { self.told };
        let has_news = is_anew || self.text.len() > from;
        self.told = self.text.len();
        has_news.then(|| (self.text[from..].to_owned(), is_anew))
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

    /// What was written so far isn't said, but for a sentence that goes on.
    pub fn passes_over(&mut self) {
        if self.text.trim_end().ends_with(['.', '!', '?', '…']) {
            self.pauses();
        }
    }

    /// The stream under way is taken back, to be written anew.
    pub fn takes_back(&mut self) {
        let start = self.streams.last().copied().unwrap_or(0);
        self.is_rewritten |= self.told > start;
        self.text.truncate(start);
        self.ends.retain(|end| *end <= start);
        if self.at > start {
            self.at = start;
            self.is_again = true;
        }
    }

    /// All that was written so far is `whole`, as told after some of it may
    /// have been missed.
    pub fn stands_at(&mut self, whole: &str) -> Vec<String> {
        if !self.goes_back_to(whole) {
            self.goes_on_in(whole);
        }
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
        self.ends
            .extend(pieces.iter().map(|(end, _)| self.at + end));
        self.at += taken;
        self.voiced(pieces)
    }

    fn voiced(&mut self, pieces: Vec<(usize, Piece)>) -> Vec<String> {
        pieces
            .into_iter()
            .filter_map(|(_, piece)| match piece {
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

    /// Has `whole` for what was written, if that is less than was dealt with:
    /// from the last piece that ends within it, whose next was said already.
    fn goes_back_to(&mut self, whole: &str) -> bool {
        let starts = std::iter::once(0).chain(self.streams.iter().copied());
        let found = starts.filter(|start| *start <= self.at).find_map(|start| {
            let done = &self.text[start..self.at];
            let end = after(done, whole).filter(|_| after(whole, done).is_none())?;
            Some((start, start + end))
        });
        let Some((start, end)) = found else {
            return false;
        };
        let ends = self.ends.iter().copied();
        let last = ends.filter(|at| (start..=end).contains(at)).max();
        let kept = |at: usize| after(whole, self.text.get(start..at)?);
        self.at = last.and_then(kept).unwrap_or(0);
        self.streams = self.streams.iter().filter_map(|at| kept(*at)).collect();
        self.ends = self.ends.iter().filter_map(|at| kept(*at)).collect();
        self.is_again = true;
        self.is_written(whole);
        true
    }

    fn is_written(&mut self, whole: &str) {
        let told = self.text.get(..self.told);
        self.is_rewritten |= told.is_none_or(|told| !whole.starts_with(told));
        whole.clone_into(&mut self.text);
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
                self.ends.clear();
                self.at = end;
            }
            None if is_known => {
                self.at = whole.len();
                self.ends.clear();
                self.streams.clear();
            }
            None => {
                self.at = 0;
                self.ends.clear();
                self.streams.clear();
                self.is_again = !self.said.is_empty();
            }
        }
        self.is_written(whole);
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
