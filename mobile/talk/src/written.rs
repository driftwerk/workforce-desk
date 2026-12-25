use tokio::time::Instant;

use crate::event::Event;
use crate::line::Frame;
use crate::talk::{Act, Reply};

/// An answer as a place streams it, by the frames of its turn.
pub struct Written {
    pub reply: Reply,
    /// What it is kept as.
    pub id: Option<String>,
    doing: Option<String>,
    /// Whether some of it may have been missed.
    pub is_behind: bool,
}

impl Written {
    pub fn new(reply: Reply) -> Self {
        Self {
            reply,
            id: None,
            doing: None,
            is_behind: false,
        }
    }

    /// Takes in what was `said` of an answer that is being written.
    pub fn hears(&mut self, said: &Frame, now: Instant) -> Vec<Act> {
        if said.id.is_some() {
            self.id.clone_from(&said.id);
        }
        let content = said.content.as_deref().unwrap_or_default();
        match said.kind.as_str() {
            "stream_start" => self.reply.goes_on(now, |speech| speech.starts()),
            "stream_delta" if !self.is_behind => {
                self.reply.goes_on(now, |speech| speech.adds(content))
            }
            "stream_discard" => self.reply.goes_on(now, |speech| {
                speech.takes_back();
                Vec::new()
            }),
            "stream_end" => self.reply.goes_on(now, |speech| speech.pauses()),
            "message" => self.reply.goes_on(now, |speech| speech.tells(content)),
            "turn_snapshot" => {
                self.is_behind = false;
                let text = said.text.as_deref().unwrap_or_default();
                self.reply.goes_on(now, |speech| speech.stands_at(text))
            }
            "turn_end" if !self.is_behind => self.reply.goes_on(now, |speech| speech.pauses()),
            "tool_start" => {
                let mut acts = match self.is_behind {
                    true => Vec::new(),
                    false => self.reply.goes_on(now, |speech| speech.pauses()),
                };
                let doing = tool_name(content);
                if !doing.is_empty() && self.doing.as_deref() != Some(&doing) {
                    self.doing = Some(doing.clone());
                    acts.push(Act::Tell(Event::Working { doing }));
                }
                acts
            }
            _ => Vec::new(),
        }
    }
}

/// A tool's name, from the line a turn shows it by: `exec.run: Lists files`,
/// to which a heartbeat adds ` · 12s`.
fn tool_name(line: &str) -> String {
    let name = line.split_once(": ").map_or(line, |(name, _)| name);
    name.split_once(" · ")
        .map_or(name, |(name, _)| name)
        .trim()
        .to_owned()
}
