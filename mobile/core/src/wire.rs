use desk_mobile_link::Failed;
use futures_util::{SinkExt as _, StreamExt as _};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::mpsc;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;

use crate::hubs::door;

const WAITING: usize = 64;

/// Why there is no answer from a place, as far as it matters to whoever asked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    /// It never got there: it may be asked again.
    NeverLeft,
    /// It may have got there.
    Unknown,
    /// The place doesn't let this phone in.
    Refused,
    /// It can't be asked at all.
    Unsendable,
}

/// Why there is no answer from a place, and the words for it.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{said}")]
pub struct Unanswered {
    pub why: Why,
    pub said: String,
}

impl Unanswered {
    pub fn new(why: Why, said: impl ToString) -> Self {
        Self {
            why,
            said: said.to_string(),
        }
    }
}

impl From<Unanswered> for String {
    fn from(unanswered: Unanswered) -> Self {
        unanswered.said
    }
}

impl From<Failed> for Unanswered {
    fn from(failed: Failed) -> Self {
        let why = match failed {
            Failed::NotConnected => Why::NeverLeft,
            Failed::Lost | Failed::Late | Failed::TooLong => Why::Unknown,
            Failed::Refused => Why::Refused,
            Failed::Unsendable => Why::Unsendable,
        };
        Self::new(why, failed)
    }
}

impl From<door::Failed> for Unanswered {
    fn from(failed: door::Failed) -> Self {
        use door::Failed;
        let why = match failed {
            Failed::Unreachable | Failed::Lost | Failed::TooLong => Why::Unknown,
            Failed::Refused => Why::Refused,
            Failed::Unsendable => Why::Unsendable,
        };
        Self::new(why, failed)
    }
}

/// A socket to a place, by its text frames. It closes once both ends here are
/// dropped; `hears` ends when it has closed.
pub struct Wire {
    pub says: mpsc::Sender<String>,
    pub hears: mpsc::Receiver<String>,
}

impl Wire {
    /// Carries `socket` until either side closes it, or what it was opened to
    /// is `gone`.
    pub(crate) fn over<S>(
        socket: WebSocketStream<S>,
        gone: impl Future<Output = ()> + Send + 'static,
    ) -> Self
    where
        S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    {
        let (says, mut said) = mpsc::channel::<String>(WAITING);
        let (gives, hears) = mpsc::channel(WAITING);
        tokio::spawn(async move {
            let (mut goes, mut comes) = socket.split();
            let listens = async {
                while let Some(Ok(message)) = comes.next().await {
                    if let Message::Text(text) = message
                        && gives.send(text.as_str().to_owned()).await.is_err()
                    {
                        return;
                    }
                }
            };
            let speaks = async {
                while let Some(text) = said.recv().await {
                    if goes.send(Message::text(text)).await.is_err() {
                        return;
                    }
                }
                let _ = goes.close().await;
            };
            tokio::select! {
                () = listens => {}
                () = speaks => {}
                () = gone => {}
            }
        });
        Self { says, hears }
    }
}
