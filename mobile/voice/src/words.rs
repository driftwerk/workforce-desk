//! Every sentence Desk says of its own, and the few words that command it.

use desk_voice::barge::{Cut, Verdict, judge};

use crate::view::Everyone;

pub const LOST: &str = "I've lost the connection. I'll keep trying.";
pub const NOT_REACHED: &str = "I can't reach it yet. I'll keep trying.";
pub const BACK: &str = "Back.";
pub const WHERE_WERE_WE: &str = "Where were we.";
pub const IN_THE_CHAT: &str = "There's an answer waiting in the chat.";
pub const BUSY: &str = "It's busy. I'll pass that on when it's free.";
pub const NOT_THERE: &str = "That didn't get there. It's in the chat.";
pub const UNSURE: &str = "I can't tell whether that got there. Have a look at the chat.";
pub const ON_HOLD: &str = "That's on hold for now.";
pub const SIGN_IN: &str = "It needs you to sign in. Do that in Desk on your computer.";
pub const NOTHING_TO_READ: &str = "Done. There was nothing to read out.";
pub const MORE: &str = "There's more. It's in the chat.";
pub const LATER: &str = "It has that, and answers when it's ready.";
pub const DONE: &str = "Done.";
pub const FAILED: &str = "Something went wrong with that one.";
pub const STOPPED: &str = "Stopped.";
pub const NOT_STOPPED: &str = "It may still be working on that.";
pub const HELD_LONG: &str = "That was a minute, so I stopped listening.";
pub const LEFT: &str = "What you said is in the chat. It isn't sent.";
pub const SAY_AGAIN: &str = "Say that again?";
pub const REFUSES_PHONE: &str = "This phone isn't allowed in there any more.";
pub const MAY_NOT_HEAR: &str =
    "This phone may not listen to this agent. Allow it in Desk on your computer.";
pub const UPDATE_DESK: &str = "Desk on that computer needs an update first.";
pub const TOO_OLD: &str = "That workspace is too old to talk with.";
pub const GIVES_UP: &str = "I still can't reach it, so I'll stop here.";
pub const IDLE: &str = "Nobody has spoken for a while, so I'll stop listening.";
pub const TOO_HOT: &str = "The phone is too hot. I'll stop here.";
/// Shown, not said.
pub const IS_HOT: &str = "The phone is getting hot.";
pub const NOT_MADE_OUT: &str = "I heard something, but couldn’t make out any words.";
pub const NOT_KEPT: &str =
    "This phone couldn’t save your message. Keep the app open until it’s sent.";

/// That Desk no longer tells the person from others, and so listens only while
/// they hold to talk.
pub fn cant_tell(why: Everyone) -> &'static str {
    match why {
        Everyone::TooHot => "The phone is hot, so I can't tell your voice. Hold to talk.",
        Everyone::Behind => {
            "I missed what you just said: I can't keep up with telling your voice. Hold to talk."
        }
        Everyone::NotTested | Everyone::NotPassed | Everyone::LosesThem => {
            "I can't tell your voice in this setup. Hold to talk."
        }
        Everyone::Off | Everyone::NotTaught | Everyone::NoModels | Everyone::NotStarted => {
            "I can't tell your voice now. Hold to talk."
        }
    }
}

/// What a tool does: what its agent is doing with it, and what it wants to do.
struct Does {
    tools: &'static [&'static str],
    doing: &'static str,
    wants: &'static str,
}

const DOES: [Does; 7] = [
    Does {
        tools: &[
            "bash",
            "exec.run",
            "shell",
            "code.build",
            "code.cargo",
            "code.git",
        ],
        doing: "running a command",
        wants: "run a command",
    },
    Does {
        tools: &["read", "grep", "glob", "code.read", "code.search"],
        doing: "reading files",
        wants: "read files",
    },
    Does {
        tools: &[
            "edit",
            "multiedit",
            "write",
            "notebookedit",
            "apply_patch",
            "code.edit",
        ],
        doing: "changing files",
        wants: "change files",
    },
    Does {
        tools: &["websearch", "web_search", "web.search"],
        doing: "searching the web",
        wants: "search the web",
    },
    Does {
        tools: &["webfetch", "web_fetch", "web.fetch", "browser.navigate"],
        doing: "reading a web page",
        wants: "open a web page",
    },
    Does {
        tools: &["email.inbox", "email.read", "email.search"],
        doing: "reading your email",
        wants: "read your email",
    },
    Does {
        tools: &["email.send", "email.forward"],
        doing: "writing an email",
        wants: "send an email",
    },
];

fn does(tool: &str) -> Option<&'static Does> {
    let tool = tool.trim().to_lowercase();
    DOES.iter().find(|does| does.tools.contains(&tool.as_str()))
}

/// What an agent is doing with `tool`, where that has words.
pub fn doing(tool: &str) -> Option<&'static str> {
    does(tool).map(|does| does.doing)
}

pub fn still_on_it(tool: Option<&str>) -> String {
    match tool.and_then(doing) {
        Some(doing) => format!("Still on it. It's {doing}."),
        None => "Still on it.".to_owned(),
    }
}

/// That it needs an approval: never what for, but by the kind of `tool`.
pub fn needs_approval(tool: Option<&str>) -> String {
    match tool.and_then(does) {
        Some(Does { wants, .. }) => {
            format!("It wants to {wants}, and needs your approval. It's on the screen.")
        }
        None => "It needs your approval. It's on the screen.".to_owned(),
    }
}

/// What something the person said asks of Desk itself, if that is all it says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Meaning {
    /// It has no words but such as "um".
    Nothing,
    Wait,
    Quiet,
    Stop,
    /// As [`Meaning::Stop`], but may as well answer a question.
    Cancel,
    Message,
}

const COMMANDS: [(Meaning, &[&str]); 4] = [
    (
        Meaning::Wait,
        &[
            "wait",
            "wait a second",
            "wait a minute",
            "hold on",
            "hang on",
            "one second",
            "one sec",
            "one moment",
            "just a second",
            "just a moment",
        ],
    ),
    (
        Meaning::Quiet,
        &[
            "be quiet",
            "quiet",
            "stop talking",
            "shush",
            "that's enough",
        ],
    ),
    (Meaning::Stop, &["stop", "stop it", "stop that"]),
    (
        Meaning::Cancel,
        &[
            "cancel",
            "cancel it",
            "cancel that",
            "never mind",
            "nevermind",
            "forget it",
        ],
    ),
];
/// What may be said around a command and changes nothing of it.
const AROUND: [&str; 5] = ["please", "okay", "ok", "hey", "desk"];

pub fn meaning(said: &str) -> Meaning {
    if judge(said, "", Cut::Whole) == Verdict::Noise {
        return Meaning::Nothing;
    }
    let mut words: Vec<String> = said
        .to_lowercase()
        .replace('’', "'")
        .split(|c: char| !c.is_alphanumeric() && c != '\'')
        .filter(|word| !word.is_empty() && !AROUND.contains(word))
        .map(str::to_owned)
        .collect();
    let half = words.len() / 2;
    if half > 0 && words[..half] == words[half..] {
        words.truncate(half);
    }
    let said = words.join(" ");
    let command = COMMANDS
        .iter()
        .find(|(_, all)| all.contains(&said.as_str()));
    command.map_or(Meaning::Message, |(meaning, _)| *meaning)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_is_all_that_was_said() {
        for (said, means) in [
            ("Um...", Meaning::Nothing),
            ("", Meaning::Nothing),
            ("Wait.", Meaning::Wait),
            ("Hold on, please.", Meaning::Wait),
            ("Stop talking.", Meaning::Quiet),
            ("That’s enough", Meaning::Quiet),
            ("Stop! Stop!", Meaning::Stop),
            ("Okay, stop.", Meaning::Stop),
            ("Never mind", Meaning::Cancel),
            ("Stop the build.", Meaning::Message),
            ("Wait for the tests", Meaning::Message),
            ("Yes.", Meaning::Message),
            ("Please", Meaning::Message),
        ] {
            assert_eq!(meaning(said), means, "{said}");
        }
    }

    #[test]
    fn a_tool_is_named_by_what_it_does_or_not_at_all() {
        assert_eq!(
            still_on_it(Some("Read")),
            "Still on it. It's reading files."
        );
        for tool in [None, Some("mcp__x__y")] {
            assert_eq!(still_on_it(tool), "Still on it.");
        }
        assert!(needs_approval(Some("Bash")).starts_with("It wants to run a command,"));
        assert_eq!(
            needs_approval(Some("mcp__x__y")),
            "It needs your approval. It's on the screen."
        );
    }
}
