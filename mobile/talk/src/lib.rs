//! One spoken conversation with one agent, at a paired computer or a hub.
//!
//! A [`Conversation`] takes what the person says and gives back what happens,
//! as [`Event`]s. It knows nothing of sound or of a page, and goes on without
//! either. Its rules hold no connection and no clock ([`talk::Talk`]): one set
//! for a hub, which streams what its agents write, and one for a computer,
//! which doesn't. This is the thin part around them that has both.
//!
//! While it is open it owns what is sent to its agent. The page hands it what
//! its outbox holds and what is typed meanwhile, and has all of it back, with
//! what became of each message, as it closes.

mod base;
mod clock;
mod computer;
mod event;
mod hub;
mod keep;
mod line;
mod messages;
mod recent;
mod rows;
mod speech;
mod talk;
#[cfg(test)]
mod tests;
mod way;
mod written;

use std::sync::Arc;
use std::time::{Duration, SystemTime};

use desk_mobile_core::{Unanswered, Why, Wire};
use desk_mobile_link::Answer;
use serde_json::Map;
use tokio::sync::{mpsc, oneshot};
use tokio::task::{AbortHandle, JoinHandle, JoinSet};
use tokio::time::{sleep_until, timeout};
use uuid::Uuid;

pub use event::{Asked, End, Event, Step};
pub use messages::{Outgoing, Standing};
pub use way::{Coming, Reached, Way};

use clock::Clock;
use messages::Message;
use talk::{Act, Ask, Input, Talk};

/// How long a conversation that closes waits for a turn to be asked to stop.
const STOPS_WITHIN: Duration = Duration::from_secs(2);

/// The person has to say first what becomes of the message `id`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("a message to this agent waits for you")]
pub struct Unsettled {
    pub id: Uuid,
}

enum Command {
    Say { message: Outgoing, is_spoken: bool },
    Stop,
    Wake,
    Outbox(oneshot::Sender<Vec<Outgoing>>),
    Close(oneshot::Sender<Vec<Outgoing>>),
}

/// A conversation that is open. Dropped, it ends at once, and what it had is
/// known to nobody: [`Conversation::close`] hands that back.
pub struct Conversation {
    agent: String,
    commands: mpsc::UnboundedSender<Command>,
    runs: JoinHandle<()>,
}

impl Drop for Conversation {
    fn drop(&mut self) {
        self.runs.abort();
    }
}

impl Conversation {
    /// Opens a conversation with `agent`, on the runtime this is called on.
    /// What the page's outbox `held` for the agent goes first, in its order;
    /// it isn't opened over a message that is the person's to settle.
    pub fn open(
        way: Arc<dyn Way>,
        agent: &str,
        held: Vec<Outgoing>,
    ) -> Result<(Self, mpsc::UnboundedReceiver<Event>), Unsettled> {
        Self::open_by(Clock::by(SystemTime::now), way, agent, held)
    }

    fn open_by(
        mut clock: Clock,
        way: Arc<dyn Way>,
        agent: &str,
        held: Vec<Outgoing>,
    ) -> Result<(Self, mpsc::UnboundedReceiver<Event>), Unsettled> {
        let held: Vec<Outgoing> = held
            .into_iter()
            .filter(|message| message.agent == agent)
            .map(taken_over)
            .collect();
        if let Some(theirs) = held.iter().find(|message| message.state.is_theirs()) {
            return Err(Unsettled { id: theirs.id });
        }
        let (now, _) = clock.now();
        let talk: Box<dyn Talk> = match way.is_hub() {
            true => Box::new(hub::Hub::new(agent.to_owned(), held, now)),
            false => Box::new(computer::Computer::new(agent.to_owned(), held, now)),
        };
        let (commands, commanded) = mpsc::unbounded_channel();
        let (tells, told) = mpsc::unbounded_channel();
        let shell = Shell {
            clock,
            way,
            talk,
            tells,
            wire: Line::Shut,
            asks: JoinSet::new(),
            says: None,
        };
        let conversation = Self {
            agent: agent.to_owned(),
            commands,
            runs: tokio::spawn(shell.runs(commanded)),
        };
        Ok((conversation, told))
    }

    /// The person said `text`, as the message `id`. It goes once what was said
    /// before has, and not at all if it can't within 20 seconds.
    pub fn say(&self, id: Uuid, text: &str) {
        let message = Outgoing {
            id,
            agent: self.agent.clone(),
            text: text.to_owned(),
            at: humantime::format_rfc3339_millis(SystemTime::now()).to_string(),
            state: Standing::Waiting,
            tried: false,
            why: None,
            again: None,
            rest: Map::new(),
        };
        self.has(message, true);
    }

    /// The person typed `message` in this conversation. It goes in order with
    /// what is said, and waits for as long as it takes.
    pub fn typed(&self, message: Outgoing) {
        self.has(taken_over(message), false);
    }

    fn has(&self, message: Outgoing, is_spoken: bool) {
        if message.agent == self.agent && !message.text.trim().is_empty() {
            let _ = self.commands.send(Command::Say { message, is_spoken });
        }
    }

    /// The person interrupts: the turn under way is stopped, and nothing more
    /// of it is said. What waits to be sent still goes.
    pub fn stop(&self) {
        let _ = self.commands.send(Command::Stop);
    }

    /// The phone slept or the app was held, and goes on: what was said too long
    /// ago is given back before anything is sent, and the place is connected to
    /// anew at once.
    pub fn wake(&self) {
        let _ = self.commands.send(Command::Wake);
    }

    /// Every message it was handed or given, and how each stands, as the
    /// page's outbox has them.
    pub async fn outbox(&self) -> Vec<Outgoing> {
        let (says, said) = oneshot::channel();
        let _ = self.commands.send(Command::Outbox(says));
        said.await.unwrap_or_default()
    }

    /// Ends it, and hands back every message, which are the page's from here
    /// on: nothing more is sent but a stop the person asked for, which is given
    /// two seconds. What was said and can't be sent now is the person's to send
    /// again.
    pub async fn close(self) -> Vec<Outgoing> {
        let (says, said) = oneshot::channel();
        let _ = self.commands.send(Command::Close(says));
        said.await.unwrap_or_default()
    }
}

/// `message` as a conversation takes it from the page: one that was on its
/// way, or that a computer holds, may have arrived.
fn taken_over(message: Outgoing) -> Outgoing {
    match message.state {
        Standing::Sending | Standing::Held => Outgoing {
            state: Standing::Waiting,
            tried: true,
            ..message
        },
        _ => message,
    }
}

enum Line {
    Shut,
    Opening(Coming<Wire>),
    Open(Wire),
}

impl Line {
    async fn next(&mut self) -> Input {
        match self {
            Self::Shut => std::future::pending().await,
            Self::Opening(opening) => match opening.await {
                Ok(wire) => {
                    *self = Self::Open(wire);
                    Input::Opened
                }
                Err(unanswered) => {
                    tracing::debug!(why = %unanswered, "a conversation isn't connected");
                    *self = Self::Shut;
                    Input::Shut {
                        is_refused: unanswered.why == Why::Refused,
                    }
                }
            },
            Self::Open(wire) => match wire.hears.recv().await {
                Some(text) => Input::Heard(text),
                None => {
                    *self = Self::Shut;
                    Input::Shut { is_refused: false }
                }
            },
        }
    }
}

struct Shell {
    clock: Clock,
    way: Arc<dyn Way>,
    talk: Box<dyn Talk>,
    tells: mpsc::UnboundedSender<Event>,
    wire: Line,
    asks: Asks,
    /// The latest message on its way.
    says: Option<(Ask, AbortHandle)>,
}

type Asks = JoinSet<(Ask, Result<Answer, Unanswered>)>;

/// The next answer to what was asked, but for what was given up.
async fn answered(asks: &mut Asks) -> (Ask, Result<Answer, Unanswered>) {
    loop {
        match asks.join_next().await {
            Some(Ok(answered)) => return answered,
            Some(Err(_)) => {}
            None => std::future::pending().await,
        }
    }
}

impl Shell {
    async fn runs(mut self, mut commands: mpsc::UnboundedReceiver<Command>) {
        self.takes(Input::Woken);
        loop {
            let due = self.talk.due().map(|due| self.clock.timer(due));
            let wakes = async {
                match due {
                    Some(due) => sleep_until(due).await,
                    None => std::future::pending().await,
                }
            };
            let input = tokio::select! {
                command = commands.recv() => match command {
                    Some(Command::Say { message, is_spoken }) => {
                        let (now, _) = self.clock.now();
                        Input::Say(Message::new(message, is_spoken, now))
                    }
                    Some(Command::Stop) => Input::Stop,
                    Some(Command::Wake) => Input::Awake,
                    Some(Command::Outbox(says)) => {
                        let _ = says.send(self.talk.outbox());
                        continue;
                    }
                    Some(Command::Close(says)) => {
                        let left = self.talk.closes();
                        let _ = timeout(STOPS_WITHIN, self.ends()).await;
                        let _ = says.send(left);
                        return;
                    }
                    None => return,
                },
                input = self.wire.next() => input,
                (ask, answer) = answered(&mut self.asks) => Input::Answered(ask, answer),
                () = wakes => Input::Woken,
            };
            self.takes(input);
        }
    }

    fn takes(&mut self, input: Input) {
        let (now, date) = self.clock.now();
        self.talk
            .takes(input, now, date)
            .into_iter()
            .for_each(|act| self.does(act));
    }

    fn does(&mut self, act: Act) {
        match act {
            Act::Tell(event) => {
                let _ = self.tells.send(event);
            }
            Act::Open(target) => self.wire = Line::Opening(self.way.connect(target)),
            Act::Shut => self.wire = Line::Shut,
            Act::Send(text) => self.sends(text),
            Act::Ask {
                ask,
                method,
                target,
                body,
            } => {
                let answer = self.way.ask(method, target, body);
                let asked = self.asks.spawn(async move { (ask, answer.await) });
                if let Ask::Say(_) = ask {
                    self.says = Some((ask, asked));
                }
            }
            Act::GiveUp(ask) => {
                if let Some((_, asked)) = self.says.take_if(|(says, _)| *says == ask) {
                    asked.abort();
                }
            }
        }
    }

    /// Sends nothing more, and lets what stops a turn out: over the
    /// connection, which closes once all it was given has left, or asked.
    async fn ends(&mut self) {
        if let Some((_, asked)) = self.says.take() {
            asked.abort();
        }
        if let Some(stop) = self.talk.still_stops(self.clock.now().0) {
            self.does(stop);
        }
        if let Line::Open(Wire { says, mut hears }) = std::mem::replace(&mut self.wire, Line::Shut)
        {
            drop(says);
            while hears.recv().await.is_some() {}
        }
        while self.talk.is_stopping() && answered(&mut self.asks).await.0 != Ask::Stop {}
    }

    /// A connection that takes nothing more is as good as gone, and is known
    /// to be by its silence.
    fn sends(&mut self, text: String) {
        if let Line::Open(wire) = &self.wire
            && wire.says.try_send(text).is_err()
        {
            tracing::debug!("a connection takes nothing more");
        }
    }
}
