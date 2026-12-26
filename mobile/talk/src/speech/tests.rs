use super::*;

fn said(text: &str) -> Vec<String> {
    let mut speech = Speech::default();
    let mut all = speech.starts();
    all.extend(speech.adds(text));
    all.extend(speech.pauses());
    all
}

/// What is said of `text` as it comes in pieces of `size` letters.
fn said_in_pieces(text: &str, size: usize) -> Vec<String> {
    let letters: Vec<char> = text.chars().collect();
    let mut speech = Speech::default();
    let mut all = speech.starts();
    for piece in letters.chunks(size) {
        all.extend(speech.adds(&piece.iter().collect::<String>()));
    }
    all.extend(speech.pauses());
    all
}

const ANSWERS: [(&str, &[&str]); 25] = [
    (
        "Two tests failed overnight.",
        &["Two tests failed overnight."],
    ),
    (
        "Okay. Done. The suite passed again. Want more?",
        &["Okay. Done. The suite passed again.", "Want more?"],
    ),
    (
        "It is at version 1.2.3 now, e.g. on staging",
        &["It is at version 1.2.3 now, e.g.", "on staging."],
    ),
    (
        "## Overnight\n\nThe **nightly** build _failed_. See [TASK-101](https://example.com/x/TASK-101. a) for it.",
        &[
            "Overnight.",
            "The nightly build failed.",
            "See TASK-101 for it.",
        ],
    ),
    (
        "**It is all done.** Shall I *go on now?* Yes.",
        &["It is all done.", "Shall I go on now?", "Yes."],
    ),
    (
        "Failures:\n- auth suite\n- `flaky_login. x` test\n1. rerun it all. Then wait.\n   And rest",
        &[
            "Failures:",
            "auth suite.",
            "flaky_login. x test.",
            "rerun it all.",
            "Then wait. And rest.",
        ],
    ),
    (
        "Here's the fix:\n\n```rust\nfn main() {}\n// It runs. All of it.\n```\n\nIt compiles now.\n```sh\nls\n```",
        &[
            "Here's the fix:",
            "There's code in the chat.",
            "It compiles now.",
        ],
    ),
    (
        "Unclosed:\n```\nlet x = 1;\nand. so. on. it. goes",
        &["Unclosed:", "There's code in the chat."],
    ),
    (
        "````md\n```\ninner. text is here.\n```\n````\nAfter it all.",
        &["There's code in the chat.", "After it all."],
    ),
    (
        "Pick one:\n```wf-form\n{\"a\": \"b. c d e.\"}\n```\nThen say so.",
        &["Pick one:", "There's a form in the chat.", "Then say so."],
    ),
    (
        "Results are in:\n\n| test | status |\n|---|---|\n| auth. is. so. | red |\n\nOne is red.",
        &[
            "Results are in:",
            "There's a table in the chat.",
            "One is red.",
        ],
    ),
    (
        "Run `cargo test -p desk-voice --test pipeline -- --ignored` again now.",
        &["Run again now.", "There's code in the chat."],
    ),
    (
        "Logs are at https://ci.example.com/run/42?a=b. Look at them.",
        &["Logs are at a link.", "Look at them."],
    ),
    (
        "https://ci.example.com/run/42",
        &["There's a link in the chat."],
    ),
    (
        "See this:\n\n<https://ci.example.com/run>\n\nThat was it.",
        &["See this:", "There's a link in the chat.", "That was it."],
    ),
    (
        "Use snake_case_names, 5 * 3 and 2*3*4 here",
        &["Use snake_case_names, 5 * 3 and 2*3*4 here."],
    ),
    (
        "Done ✅ and good\n\n---\n\n![chart. of. it all.](a.png)<br>All is green 🎉.",
        &["Done and good.", "All is green."],
    ),
    (
        "> It said no.\n> And then yes.",
        &["It said no.", "And then yes."],
    ),
    (
        "Is 3 < 5 and a[0] fine? I [think. so. too] yes",
        &["Is 3 < 5 and a[0] fine?", "I [think. so.", "too] yes."],
    ),
    (
        "An open [bracket. that never. closes at all. so",
        &["An open [bracket.", "that never. closes at all.", "so."],
    ),
    (
        "A lone ` tick. stays quiet here",
        &["A lone tick.", "stays quiet here."],
    ),
    (
        "First one here\nsame line. Second is here.\r\n\r\nThird",
        &["First one here same line.", "Second is here.", "Third."],
    ),
    (
        "Costs \\$5 \\*each\\*. That is all.",
        &["Costs $5 *each*.", "That is all."],
    ),
    (
        "```inline``` code. is here. now",
        &["inline code. is here.", "now."],
    ),
    ("  \n\n", &[]),
];

#[test]
fn an_answer_is_said_in_whole_sentences_without_what_only_works_on_a_screen() {
    for (text, expected) in ANSWERS {
        assert_eq!(said(text), expected, "{text}");
    }
}

#[test]
fn it_is_said_the_same_however_its_words_come() {
    for (text, expected) in ANSWERS {
        for size in 1..text.chars().count().max(2) {
            assert_eq!(said_in_pieces(text, size), expected, "by {size}: {text}");
        }
    }
}

#[test]
fn a_sentence_comes_out_as_soon_as_it_is_whole() {
    let mut speech = Speech::default();
    speech.starts();
    assert_eq!(
        speech.adds("The build failed at three."),
        Vec::<String>::new()
    );
    assert_eq!(speech.adds(" T"), ["The build failed at three."]);
    assert_eq!(
        speech.adds("wo tests timed out:\n\n```sh\n"),
        ["Two tests timed out:", "There's code in the chat."]
    );
    assert_eq!(speech.adds("ls\n"), Vec::<String>::new());
    assert_eq!(speech.adds("```\n\nThat is it.\n"), ["That is it."]);
}

#[test]
fn what_it_broke_off_for_a_tool_is_said_as_it_is() {
    let mut speech = Speech::default();
    speech.starts();
    speech.adds("Let me check");
    assert_eq!(speech.pauses(), ["Let me check."]);
    assert_eq!(speech.starts(), Vec::<String>::new());
    assert_eq!(speech.adds("I found the file. "), ["I found the file."]);
}

#[test]
fn a_stream_taken_back_is_not_said_twice_and_leaves_what_came_before() {
    let mut speech = Speech::default();
    speech.starts();
    speech.adds("Let me check that. ");
    speech.starts();
    assert_eq!(speech.adds("It is all green. The fi"), ["It is all green."]);
    assert!(speech.news().is_some_and(|(_, is_anew)| !is_anew));
    speech.takes_back();
    assert_eq!(speech.news(), Some(("Let me check that. ".into(), true)));
    speech.starts();
    assert_eq!(
        speech.adds("It is all green. Nothing is left. "),
        ["Nothing is left."]
    );
}

#[test]
fn a_snapshot_neither_repeats_nor_drops_anything() {
    let whole = "Let me check that.I found it here. The rest is fine. And so on it went.";
    for cut in 0..whole.len() {
        let mut speech = Speech::default();
        let mut all = speech.starts();
        let first = cut.min(18);
        all.extend(speech.adds(&whole[..first]));
        if cut > 18 {
            all.extend(speech.starts());
            all.extend(speech.adds(&whole[18..cut]));
        }
        for missed in [0, 1, 20] {
            let to = (cut + missed).min(whole.len());
            all.extend(speech.stands_at(&whole[..to]));
        }
        let to = (cut + 20).min(whole.len());
        all.extend(speech.adds(&whole[to..]));
        all.extend(speech.pauses());
        assert_eq!(
            all.join(" ").replace("that. I", "that.I"),
            whole,
            "cut at {cut}"
        );
    }
}

#[test]
fn an_answer_read_afterwards_is_said_from_where_it_was_left() {
    let speech = || {
        let mut speech = Speech::default();
        speech.starts();
        speech.adds("Let me check that. ");
        speech.pauses();
        speech.starts();
        assert_eq!(speech.adds("One is here. Two is"), ["One is here."]);
        speech
    };
    let rest = ["Two is there.", "Three is gone."];
    let last = "One is here.\nTwo is there. Three is gone.";
    assert_eq!(speech().kept_as(last), rest);
    assert_eq!(
        speech().kept_as(&format!("Let me check that.\n\n{last}")),
        rest
    );
    assert_eq!(speech().kept_as("One is here."), Vec::<String>::new());
    assert_eq!(
        speech().kept_as("It went another way."),
        ["It went another way."]
    );
    assert_eq!(
        Speech::default().kept_as(last),
        ["One is here.", rest[0], rest[1]]
    );
}

#[test]
fn a_whole_message_is_said_once_beside_what_is_streamed() {
    let mut speech = Speech::default();
    speech.starts();
    speech.adds("Looking into it now. ");
    assert_eq!(speech.tells("Looking into it now."), Vec::<String>::new());
    assert_eq!(
        speech.tells("Still on it, all well"),
        ["Still on it, all well."]
    );
    assert_eq!(
        speech.kept_as("Still on it, all well"),
        Vec::<String>::new()
    );
    assert_eq!(
        speech.kept_as("Looking into it now. It is done now."),
        ["It is done now."]
    );
}

#[test]
fn a_snapshot_behind_what_was_said_neither_repeats_nor_breaks_off() {
    let whole = "One is here now. Two is there now. Three is gone now. And that is it. ";
    let said = [
        "One is here now.",
        "Two is there now.",
        "Three is gone now.",
        "And that is it.",
    ];
    for cut in 0..whole.len() {
        for back in 0..=cut {
            let mut speech = Speech::default();
            let mut all = speech.starts();
            all.extend(speech.adds(&whole[..cut]));
            all.extend(speech.stands_at(&whole[..back]));
            all.extend(speech.adds(&whole[back..]));
            all.extend(speech.pauses());
            assert_eq!(all, said, "cut at {cut}, back to {back}");
        }
    }
}

/// Texts of pieces that markdown is made of, whether or not they make sense.
fn odd_texts() -> impl Iterator<Item = String> {
    const PIECES: [&str; 34] = [
        "```",
        "````",
        "~~~",
        "`",
        "\n",
        "\n\n",
        " ",
        ". ",
        "word",
        "Two more words. ",
        "|",
        "| a | b |\n",
        "- ",
        "1. ",
        "# ",
        "> ",
        "**",
        "_",
        "[",
        "](",
        ")",
        "https://x.example/a.b",
        "<",
        ">",
        "---",
        "\n---\n",
        "![",
        "\\",
        "rust\n",
        "wf-form\n",
        "!",
        "é ",
        "\r\n",
        "    ",
    ];
    let mut seed = 7_u64;
    let mut next = move |below: usize| {
        seed = seed
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        usize::try_from(seed >> 33).unwrap() % below
    };
    (0..4000).map(move |_| (0..=next(14)).map(|_| PIECES[next(PIECES.len())]).collect())
}

#[test]
fn odd_markdown_is_said_the_same_however_its_words_come() {
    for text in odd_texts() {
        let whole = said(&text);
        for size in [1, 2, 3, 5, 8] {
            assert_eq!(said_in_pieces(&text, size), whole, "by {size}: {text:?}");
        }
    }
}
