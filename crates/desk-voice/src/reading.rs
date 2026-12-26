//! How much of what the person reads comes through a whole listener. Voices may
//! be told apart well and sentences still be lost: to speech that wasn't found,
//! to a turn that ended in the wrong place, or to words that were heard wrong.

use std::time::{Duration, Instant};

use crate::resample::SPEECH_RATE;
use crate::speech::{Heard, Listener};
use crate::trials::{Rate, words};

/// What Test my room has the person read, from the top again and again
/// (`ROOM_COMMANDS` in `src/voice/reading.ts`).
pub const COMMANDS: [&str; 16] = [
    "What's on my board today?",
    "Read me the last message.",
    "Stop.",
    "Atlas, what failed overnight?",
    "Move that card to done.",
    "Who's working on the release?",
    "Remind me at four o'clock.",
    "Say that again, more slowly.",
    "Open the pull request.",
    "Yes, go ahead.",
    "Thanks, that's all for now.",
    "Juno, which tickets are unassigned?",
    "How long is the deploy going to take?",
    "No, not that one.",
    "Show me what changed this morning.",
    "Pause the build.",
];

/// The most of what the person says that may be lost where only they are
/// listened to.
pub const MOST_LOST: f64 = 0.1;
/// The longest a sentence and the pause after it take, in seconds. Whoever is
/// heard reading fewer was reading all the same.
const SLOWEST: f32 = 7.5;
/// As a microphone gives it: 20 ms.
const BLOCK: usize = SPEECH_RATE as usize / 50;

/// What `listener` makes of `audio`, which it is given faster than it was said,
/// and how many samples in. `is_idle` says once all it was given is separated.
pub fn replayed(
    listener: &mut Listener,
    is_idle: &dyn Fn() -> bool,
    audio: &[f32],
) -> Vec<(usize, Heard)> {
    let mut told = Vec::new();
    for (i, block) in audio.chunks(BLOCK).enumerate() {
        let at = (i + 1) * BLOCK;
        listener.feed(block, Instant::now(), &mut |heard| told.push((at, heard)));
        while !is_idle() {
            std::thread::sleep(Duration::from_micros(200));
        }
    }
    told
}

/// How many of the sentences of `read`, read in order and again from the top
/// for `seconds`, didn't come through as `heard`. One did if at least half of
/// its words are there.
pub fn lost(read: &[&str], heard: &str, seconds: f32) -> Rate {
    let least = (seconds / SLOWEST) as usize;
    let heard = words(heard);
    let of_each: Vec<Vec<String>> = read.iter().map(|sentence| words(sentence)).collect();
    let once: usize = of_each.iter().map(Vec::len).sum();
    if once == 0 {
        return Rate::default();
    }
    // As often as it could have been read, had all that was heard been of it.
    let times = heard.len() / once + 2;
    let read: Vec<(usize, &str)> = (0..times)
        .flat_map(|_| &of_each)
        .enumerate()
        .flat_map(|(i, sentence)| sentence.iter().map(move |word| (i, word.as_str())))
        .collect();
    let (until, is_heard) = aligned(&read, &heard);
    let reached = until.checked_sub(1).map_or(0, |last| read[last].0 + 1);
    let came = (0..reached).filter(|i| {
        let of_it = || (0..read.len()).filter(|at| read[*at].0 == *i);
        let there = of_it().filter(|at| is_heard[*at]).count();
        there * 2 >= of_it().count()
    });
    let said = reached.max(least);
    Rate::of(said - came.count(), said)
}

/// How far into `read` whoever was heard as `heard` got, by the fewest words
/// that are then wrong, and which of its words are among them.
fn aligned(read: &[(usize, &str)], heard: &[String]) -> (usize, Vec<bool>) {
    let width = read.len() + 1;
    let mut wrong: Vec<usize> = (0..width).collect();
    for (i, word) in heard.iter().enumerate() {
        wrong.push(i + 1);
        for (j, (_, of)) in read.iter().enumerate() {
            let above = i * width + j;
            let differs = usize::from(word != of);
            let least = (wrong[above] + differs)
                .min(wrong[above + 1] + 1)
                .min(wrong[above + width] + 1);
            wrong.push(least);
        }
    }
    let last = heard.len() * width;
    let until = (0..width).min_by_key(|j| wrong[last + j]).unwrap_or(0);
    let mut is_heard = vec![false; read.len()];
    let (mut i, mut j) = (heard.len(), until);
    while i > 0 && j > 0 {
        let at = |i: usize, j: usize| wrong[i * width + j];
        let is_same = heard[i - 1] == read[j - 1].1;
        if at(i, j) == at(i - 1, j - 1) + usize::from(!is_same) {
            is_heard[j - 1] = is_same;
            (i, j) = (i - 1, j - 1);
        } else if at(i, j) == at(i, j - 1) + 1 {
            j -= 1;
        } else {
            i -= 1;
        }
    }
    (until, is_heard)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn heard(sentences: &[&str]) -> String {
        sentences.join(" ")
    }

    #[test]
    fn the_page_has_the_same_read() {
        let page = include_str!("../../../src/voice/reading.ts").replace('’', "'");
        let (_, list) = page.split_once("ROOM_COMMANDS = [").unwrap();
        let (list, _) = list.split_once("];").unwrap();
        let lines = list.lines().map(str::trim).filter(|line| !line.is_empty());
        let lines: Vec<&str> = lines.map(|line| line.trim_matches([',', '"'])).collect();
        assert_eq!(lines, COMMANDS);
    }

    #[test]
    fn all_that_is_read_comes_through_however_often() {
        let (once, some) = (heard(&COMMANDS), heard(&COMMANDS[..5]));
        assert_eq!(lost(&COMMANDS, &once, 90.0), Rate::of(0, 16));
        let more = format!("{once} {once} {some}");
        assert_eq!(lost(&COMMANDS, &more, 90.0), Rate::of(0, 37));
    }

    #[test]
    fn a_sentence_left_out_is_lost_and_one_half_right_is_not() {
        let mut read = COMMANDS;
        read[4] = "";
        read[9] = "Yes, go.";
        assert_eq!(lost(&COMMANDS, &heard(&read), 90.0), Rate::of(1, 16));
        read[10] = "Tanks at all for no.";
        assert_eq!(lost(&COMMANDS, &heard(&read), 90.0), Rate::of(2, 16));
    }

    #[test]
    fn what_others_say_between_makes_nothing_lost() {
        let sung = COMMANDS.map(|read| format!("{read} and I will always love you"));
        let sung: Vec<&str> = sung.iter().map(String::as_str).collect();
        assert_eq!(lost(&COMMANDS, &heard(&sung), 90.0).errors, 0);
    }

    #[test]
    fn whoever_is_hardly_heard_read_all_the_same() {
        assert_eq!(lost(&COMMANDS, "", 90.0), Rate::of(12, 12));
        let few = heard(&COMMANDS[..3]);
        assert_eq!(lost(&COMMANDS, &few, 90.0), Rate::of(9, 12));
        assert_eq!(lost(&[], "Stop.", 90.0), Rate::default());
    }
}
