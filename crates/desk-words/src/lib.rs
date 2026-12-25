//! How what is to be spoken is cut into sentences, wherever it is spoken.

/// The least words a sentence is spoken with: shorter ones ride along with
/// the next.
const LEAST_WORDS: usize = 3;

/// Where the first sentence of `text` ends, in bytes: none while it has no
/// whole one. One at the very end of `text` is whole only if nothing more
/// comes.
pub fn first_sentence(text: &str) -> Option<usize> {
    let mut words = 0;
    let mut was_space = true;
    let mut chars = text.char_indices().peekable();
    while let Some((at, c)) = chars.next() {
        words += usize::from(was_space && !c.is_whitespace());
        was_space = c.is_whitespace();
        let ends = matches!(c, '.' | '!' | '?' | ';' | '\n')
            && chars.peek().is_none_or(|(_, next)| next.is_whitespace());
        if ends && words >= LEAST_WORDS {
            return Some(at + c.len_utf8());
        }
    }
    None
}

/// Text cut at sentence ends, so the first sentence plays while the rest is
/// synthesised. Short fragments ride along with the next sentence.
pub fn sentences(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut rest = text;
    while let Some(end) = first_sentence(rest) {
        let (sentence, after) = rest.split_at(end);
        out.push(sentence.trim().to_string());
        rest = after;
    }
    let rest = rest.trim();
    if !rest.is_empty() {
        match out.last_mut() {
            Some(last) if rest.split_whitespace().count() < LEAST_WORDS => {
                last.push(' ');
                last.push_str(rest);
            }
            _ => out.push(rest.to_string()),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_at_sentence_ends() {
        assert_eq!(
            sentences(
                "The build failed at three today. Two tests timed out! Want me to rerun them?"
            ),
            [
                "The build failed at three today.",
                "Two tests timed out!",
                "Want me to rerun them?"
            ]
        );
    }

    #[test]
    fn keeps_short_fragments_together() {
        assert_eq!(sentences("On it."), ["On it."]);
        assert_eq!(
            sentences("Okay. Done. The suite passed again."),
            ["Okay. Done. The suite passed again."]
        );
        assert_eq!(
            sentences("All green across the board. Yes."),
            ["All green across the board. Yes."]
        );
        assert_eq!(sentences("  "), Vec::<String>::new());
        assert_eq!(
            sentences("version 1.2.3 is out now"),
            ["version 1.2.3 is out now"]
        );
    }

    #[test]
    fn the_first_sentence_is_whole_only_once_it_has_ended() {
        assert_eq!(first_sentence("Two tests timed"), None);
        assert_eq!(first_sentence("Two tests timed out. Then"), Some(20));
        assert_eq!(first_sentence("Okay. Version 1.2 is out! x"), Some(25));
    }
}
