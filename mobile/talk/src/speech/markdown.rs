//! Markdown as something to hear, read while it is still being written:
//! nothing is said of a part before it is clear what it is.

use desk_words::first_sentence;

/// Code within a sentence that is short enough to say.
const SHORT_CODE: usize = 30;
const LINK: &str = "a link";

/// What only works on a screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Shown {
    Code,
    Table,
    Link,
    Exercise,
    Form,
    Chart,
    Map,
    Diagram,
    Picture,
}

impl Shown {
    /// What a fenced block shows, by what it is tagged with.
    fn in_fence(tag: &str) -> Self {
        match tag.split_whitespace().next().unwrap_or_default() {
            "wf-learn" => Self::Exercise,
            "wf-form" => Self::Form,
            "wf-chart" => Self::Chart,
            "wf-table" => Self::Table,
            "wf-map" => Self::Map,
            "wf-diagram" => Self::Diagram,
            "wf-image" => Self::Picture,
            _ => Self::Code,
        }
    }

    pub fn phrase(self) -> &'static str {
        match self {
            Self::Code => "There's code in the chat.",
            Self::Table => "There's a table in the chat.",
            Self::Link => "There's a link in the chat.",
            Self::Exercise => "There's an exercise in the chat.",
            Self::Form => "There's a form in the chat.",
            Self::Chart => "There's a chart in the chat.",
            Self::Map => "There's a map in the chat.",
            Self::Diagram => "There's a diagram in the chat.",
            Self::Picture => "There's a picture in the chat.",
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Piece {
    Sentence(String),
    Shown(Shown),
}

/// What can be said of `text`, which starts a line, and how much of it that
/// deals with, each piece by where it ends. More may come after it unless it
/// `is_over`.
pub fn read(text: &str, is_over: bool) -> (usize, Vec<(usize, Piece)>) {
    read_from(text, true, is_over)
}

/// As [`read`], of `text` that goes on within a line.
pub fn read_on(text: &str, is_over: bool) -> (usize, Vec<(usize, Piece)>) {
    read_from(text, false, is_over)
}

fn read_from(text: &str, starts_line: bool, is_over: bool) -> (usize, Vec<(usize, Piece)>) {
    let mut at = 0;
    let mut pieces = Vec::new();
    while at < text.len() {
        let is_line_start = match at {
            0 => starts_line,
            _ => text[..at].ends_with('\n'),
        };
        let rest = &text[at..];
        let step = match is_line_start.then(|| block(rest, is_over)).flatten() {
            Some(step) => step,
            None => paragraph(rest, is_over),
        };
        let end = at + step.takes;
        pieces.extend(step.says.into_iter().map(|piece| (end, piece)));
        match step.takes {
            0 => break,
            taken => at += taken,
        }
    }
    (at, pieces)
}

/// What the start of a text comes to: nothing taken until more of it is
/// there.
#[derive(Default)]
struct Read {
    takes: usize,
    says: Vec<Piece>,
}

impl Read {
    fn passes(takes: usize) -> Option<Self> {
        Some(Self {
            takes,
            ..Self::default()
        })
    }
}

/// `text` up to its first line's end, and whether that is there.
fn line_of(text: &str) -> (&str, bool) {
    match text.split_once('\n') {
        Some((line, _)) => (line, true),
        None => (text, false),
    }
}

/// The mark that opens or closes a fence, if `line` starts with one. Ticks
/// that close on the same line are code within it.
fn fence_of(line: &str) -> Option<&str> {
    let line = line.trim_start();
    ['`', '~'].into_iter().find_map(|mark| {
        let after = line.trim_start_matches(mark);
        let length = line.len() - after.len();
        let is_fence = length >= 3 && !(mark == '`' && after.contains(mark));
        is_fence.then(|| &line[..length])
    })
}

/// How long the mark of a heading, a quote or an item of a list is, with the
/// space before and after it.
fn mark_of(line: &str) -> Option<usize> {
    let text = line.trim_start();
    let indent = line.len() - text.len();
    let bare = text.trim_start_matches('#');
    let hashes = text.len() - bare.len();
    let digits = text.len() - text.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    let mark = match text.chars().next()? {
        '#' if hashes <= 6 => hashes,
        '>' => return Some(indent + 1),
        '-' | '*' | '+' => 1,
        _ if (1..=3).contains(&digits) && text[digits..].starts_with(['.', ')']) => digits + 1,
        _ => return None,
    };
    text[mark..]
        .starts_with([' ', '\t'])
        .then_some(indent + mark + 1)
}

fn is_rule(line: &str) -> bool {
    let line = line.trim();
    line.len() >= 3
        && ['-', '*', '_', '=']
            .iter()
            .any(|mark| line.chars().all(|c| c == *mark))
}

/// The part of a line of its own that `text` starts with; none for a
/// paragraph's.
fn block(text: &str, is_over: bool) -> Option<Read> {
    let (line, is_whole) = line_of(text);
    let is_whole = is_whole || is_over;
    let length = (line.len() + 1).min(text.len());
    if line.trim().is_empty() {
        return Read::passes(if is_whole { length } else { 0 });
    }
    if let Some(mark) = fence_of(line) {
        return Some(fence(text, line, mark, is_whole, is_over));
    }
    if line.trim_start().starts_with('|') {
        return Some(Read {
            takes: if is_whole { length } else { 0 },
            says: vec![Piece::Shown(Shown::Table)],
        });
    }
    if is_whole && is_rule(line) {
        return Read::passes(length);
    }
    let mark = mark_of(line)?;
    if !line.trim_start().starts_with('#') {
        return Read::passes(mark);
    }
    match is_whole {
        true => {
            let title = line[mark..].trim_end().trim_end_matches('#');
            let (_, says) = read_on(title, true);
            Some(Read {
                takes: length,
                says: says.into_iter().map(|(_, piece)| piece).collect(),
            })
        }
        false => Read::passes(0),
    }
}

/// A fenced block, said to be there as soon as it is clear what it shows.
fn fence(text: &str, line: &str, mark: &str, is_tagged: bool, is_over: bool) -> Read {
    if !is_tagged {
        return Read::default();
    }
    let tag = line.trim_start()[mark.len()..].to_ascii_lowercase();
    let mut end = (line.len() + 1).min(text.len());
    let is_closed = text[end..].split_inclusive('\n').any(|line| {
        end += line.len();
        let is_whole = line.ends_with('\n') || is_over;
        is_whole
            && fence_of(line)
                .is_some_and(|closing| closing.starts_with(mark) && line.trim() == closing)
    });
    Read {
        takes: if is_closed || is_over { end } else { 0 },
        says: vec![Piece::Shown(Shown::in_fence(&tag))],
    }
}

/// How much of `text` is the paragraph it starts with, and whether that is
/// all of it. A line that may come to be a fence isn't of it yet.
fn paragraph_end(text: &str, is_over: bool) -> (usize, bool) {
    let mut at = line_of(text).0.len() + 1;
    while at < text.len() {
        let (line, is_whole) = line_of(&text[at..]);
        let is_whole = is_whole || is_over;
        if fence_of(line).is_some() {
            return (at, is_whole);
        }
        let is_other = match line.trim().is_empty() {
            true => is_whole,
            false => {
                line.trim_start().starts_with('|')
                    || mark_of(line).is_some()
                    || (is_whole && is_rule(line))
            }
        };
        if is_other {
            return (at, true);
        }
        at += line.len() + 1;
    }
    (text.len(), is_over)
}

/// The first sentence of the paragraph that `text` starts with, or what is
/// left of it.
fn paragraph(text: &str, is_over: bool) -> Read {
    let (end, is_whole) = paragraph_end(text, is_over);
    let heard = Heard::of(&text[..end], is_whole);
    let cut = heard
        .first_sentence()
        .filter(|cut| *cut < heard.chars.len());
    let (takes, to) = match (cut, is_whole) {
        (Some(cut), _) => (heard.chars[cut].at, cut),
        (None, true) => (end, heard.chars.len()),
        (None, false) => return Read::default(),
    };
    Read {
        takes,
        says: heard.up_to(to, cut.is_none()),
    }
}

/// A letter to hear, and where in the text it is.
struct Letter {
    c: char,
    at: usize,
    /// Whether it is of code or a link, which no sentence ends within.
    is_inside: bool,
}

/// A paragraph as it is heard, as far as it is clear.
#[derive(Default)]
struct Heard {
    chars: Vec<Letter>,
    /// What is only shown, by how much is heard before it.
    shown: Vec<(usize, Shown)>,
}

impl Heard {
    fn first_sentence(&self) -> Option<usize> {
        let plain: String = self
            .chars
            .iter()
            .map(
                |letter| match letter.is_inside && !letter.c.is_whitespace() {
                    true => 'x',
                    false => letter.c,
                },
            )
            .collect();
        first_sentence(&plain).map(|end| plain[..end].chars().count())
    }

    fn up_to(&self, end: usize, is_last: bool) -> Vec<Piece> {
        let text: String = self.chars[..end].iter().map(|letter| letter.c).collect();
        let text = [".", ",", "!", "?"].iter().fold(
            text.split_whitespace().collect::<Vec<_>>().join(" "),
            |text, mark| text.replace(&format!(" {mark}"), mark),
        );
        let is_said = text.contains(char::is_alphanumeric);
        let is_link = text.trim_matches(|c: char| c.is_ascii_punctuation()) == LINK;
        let sentence = match (is_said, is_link) {
            (false, _) => None,
            (true, true) => Some(Piece::Shown(Shown::Link)),
            (true, false) if is_last && !text.ends_with(['.', '!', '?', ':', ';', '…']) => {
                Some(Piece::Sentence(format!("{text}.")))
            }
            (true, false) => Some(Piece::Sentence(text)),
        };
        let shown = self.shown.iter().filter(|(at, _)| *at <= end);
        sentence
            .into_iter()
            .chain(shown.map(|(_, what)| Piece::Shown(*what)))
            .collect()
    }

    fn hear(&mut self, text: &str, at: usize, is_inside: bool) {
        self.chars.extend(text.chars().map(|c| Letter {
            c: if c == '\n' { ' ' } else { c },
            at,
            is_inside,
        }));
    }

    /// `text`, whose end is there if it `is_whole`. What isn't clear yet ends
    /// it early.
    fn of(text: &str, is_whole: bool) -> Self {
        let mut heard = Self::default();
        let mut at = 0;
        while let Some(c) = text[at..].chars().next() {
            let before = text[..at].chars().next_back();
            let taken = match span(&text[at..], before) {
                Span::Plain => {
                    heard.hear(&text[at..at + c.len_utf8()], at, false);
                    c.len_utf8()
                }
                Span::Silent(length) => length,
                Span::Inside(length, said) => {
                    heard.hear(&said, at, true);
                    length
                }
                Span::Shown(length, what) => {
                    heard.shown.push((heard.chars.len(), what));
                    length
                }
                Span::Open if !is_whole => return heard,
                Span::Open => {
                    let is_mark = matches!(c, '`' | '*' | '_' | '~');
                    if !is_mark {
                        heard.hear(&text[at..at + c.len_utf8()], at, false);
                    }
                    c.len_utf8()
                }
            };
            at += taken;
        }
        heard
    }
}

/// What a text starts with, and how long that is.
enum Span {
    Plain,
    Silent(usize),
    Inside(usize, String),
    Shown(usize, Shown),
    /// Something whose end isn't there.
    Open,
}

fn span(text: &str, before: Option<char>) -> Span {
    let Some(c) = text.chars().next() else {
        return Span::Plain;
    };
    match c {
        '`' => code(text),
        '!' if text.starts_with("![") => match link(&text[1..]) {
            Link::To { length, .. } => Span::Silent(length + 1),
            Link::Open => Span::Open,
            Link::None => Span::Plain,
        },
        '[' => match link(text) {
            Link::To { length, says } => Span::Inside(length, says),
            Link::Open => Span::Open,
            Link::None => Span::Plain,
        },
        '<' => tag(text),
        '\\' => match text[1..].chars().next() {
            Some(next) if next.is_ascii_punctuation() => Span::Inside(2, next.to_string()),
            Some(_) => Span::Plain,
            None => Span::Open,
        },
        'h' if !before.is_some_and(char::is_alphanumeric) => address(text),
        '*' | '_' | '~' => emphasis(text, c, before),
        _ if is_picture(c) => Span::Silent(c.len_utf8()),
        _ => Span::Plain,
    }
}

fn code(text: &str) -> Span {
    let ticks = text.len() - text.trim_start_matches('`').len();
    let mark = &text[..ticks];
    let mut from = ticks;
    while let Some(found) = text[from..].find(mark) {
        let start = from + found;
        let run = text[start..].len() - text[start..].trim_start_matches('`').len();
        if run == ticks {
            let code = text[ticks..start].trim();
            let length = start + ticks;
            return match code.chars().count() <= SHORT_CODE {
                true => Span::Inside(length, code.to_owned()),
                false => Span::Shown(length, Shown::Code),
            };
        }
        from = start + run;
    }
    Span::Open
}

enum Link {
    None,
    Open,
    To { length: usize, says: String },
}

/// Where what `open` begins at the start of `text` is closed by `close`.
fn closed(text: &str, open: char, close: char) -> Option<usize> {
    let mut depth = 0_usize;
    text.char_indices().find_map(|(at, c)| {
        if c == open {
            depth += 1;
        } else if c == close {
            depth = depth.saturating_sub(1);
            return (depth == 0).then_some(at);
        }
        None
    })
}

/// The link `text`, which starts with a bracket, starts with.
fn link(text: &str) -> Link {
    let Some(names) = closed(text, '[', ']') else {
        return Link::Open;
    };
    let after = &text[names + 1..];
    match after.chars().next() {
        None => Link::Open,
        Some('(') => closed(after, '(', ')').map_or(Link::Open, |end| {
            let name = Heard::of(&text[1..names], true);
            Link::To {
                length: names + 1 + end + 1,
                says: name.chars.iter().map(|letter| letter.c).collect(),
            }
        }),
        Some(_) => Link::None,
    }
}

/// Whether `text` starts a web address.
fn is_address(text: &str) -> bool {
    text.starts_with("https://") || text.starts_with("http://")
}

fn tag(text: &str) -> Span {
    let is_tag = text[1..]
        .chars()
        .next()
        .is_none_or(|c| c.is_ascii_alphabetic() || matches!(c, '/' | '!'));
    if !is_tag {
        return Span::Plain;
    }
    match text.find(['>', '\n']) {
        Some(end) if text[end..].starts_with('\n') => Span::Plain,
        Some(end) if is_address(&text[1..]) => Span::Inside(end + 1, LINK.to_owned()),
        Some(end) => Span::Silent(end + 1),
        None => Span::Open,
    }
}

fn address(text: &str) -> Span {
    if !is_address(text) {
        return Span::Plain;
    }
    let end = text
        .find(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | '"'))
        .unwrap_or(text.len());
    let address =
        text[..end].trim_end_matches(['.', ',', ';', ':', '!', '?', ')', ']', '\'', '*', '_']);
    Span::Inside(address.len(), LINK.to_owned())
}

/// Marks beside a word go; those that stand alone, or within one, stay.
fn emphasis(text: &str, mark: char, before: Option<char>) -> Span {
    let marks = text.len() - text.trim_start_matches(mark).len();
    let is_word = |c: Option<char>| c.is_some_and(char::is_alphanumeric);
    let is_space = |c: Option<char>| c.is_none_or(char::is_whitespace);
    let after = text[marks..].chars().next();
    let stays = match mark {
        '~' => marks < 2,
        _ => {
            (is_space(before) && is_space(after))
                || (marks == 1 && is_word(before) && is_word(after))
        }
    };
    let is_name = mark == '_' && is_word(before) && is_word(after);
    match stays || is_name {
        true if marks > 1 => Span::Inside(marks, text[..marks].to_owned()),
        true => Span::Plain,
        false => Span::Silent(marks),
    }
}

fn is_picture(c: char) -> bool {
    matches!(c, '\u{1F000}'..='\u{1FAFF}' | '\u{2600}'..='\u{27BF}' | '\u{2B00}'..='\u{2BFF}' | '\u{FE0F}' | '\u{200D}' | '\u{20E3}')
}
