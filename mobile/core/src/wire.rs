use desk_mobile_link::Failed;
use futures_util::{SinkExt as _, StreamExt as _};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{mpsc, oneshot};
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
    /// The code the place closed it with, if it gave one, by the time `hears`
    /// ends.
    pub closed: oneshot::Receiver<u16>,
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
        let (closes, closed) = oneshot::channel();
        tokio::spawn(async move {
            let (mut goes, mut comes) = socket.split();
            let listens = async {
                while let Some(Ok(message)) = comes.next().await {
                    match message {
                        Message::Text(text) => {
                            if gives.send(text.as_str().to_owned()).await.is_err() {
                                return;
                            }
                        }
                        Message::Close(frame) => {
                            if let Some(frame) = frame {
                                let _ = closes.send(frame.code.into());
                            }
                            return;
                        }
                        _ => {}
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
            tokio::pin!(gone);
            tokio::select! {
                () = listens => {
                    drop(gives);
                    // The place may wait for its close to be answered.
                    tokio::select! {
                        _ = goes.flush() => {}
                        () = gone => {}
                    }
                }
                () = speaks => {}
                () = &mut gone => {}
            }
        });
        Self {
            says,
            hears,
            closed,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::future::pending;
    use std::time::Duration;

    use tokio::time::timeout;
    use tokio_tungstenite::tungstenite::protocol::{CloseFrame, Role};

    use super::*;

    async fn joined() -> (Wire, WebSocketStream<tokio::io::DuplexStream>) {
        joined_until(1024, pending()).await
    }

    async fn joined_until(
        holds: usize,
        gone: impl Future<Output = ()> + Send + 'static,
    ) -> (Wire, WebSocketStream<tokio::io::DuplexStream>) {
        let (ours, theirs) = tokio::io::duplex(holds);
        let ours = WebSocketStream::from_raw_socket(ours, Role::Client, None).await;
        let theirs = WebSocketStream::from_raw_socket(theirs, Role::Server, None).await;
        (Wire::over(ours, gone), theirs)
    }

    #[tokio::test]
    async fn the_code_a_place_closes_with_is_known_once_all_it_said_was_heard() {
        let (mut wire, mut place) = joined().await;
        place.send(Message::text("last")).await.unwrap();
        let close = CloseFrame {
            code: 1008.into(),
            reason: "no".into(),
        };
        place.send(Message::Close(Some(close))).await.unwrap();
        assert_eq!(wire.hears.recv().await.as_deref(), Some("last"));
        assert_eq!(wire.hears.recv().await, None);
        assert_eq!(wire.closed.try_recv(), Ok(1008));
        assert!(matches!(place.next().await, Some(Ok(Message::Close(_)))));

        let (mut wire, place) = joined().await;
        drop(place);
        assert_eq!(wire.hears.recv().await, None);
        assert!(wire.closed.try_recv().is_err());
    }

    #[tokio::test]
    async fn a_close_that_isnt_taken_is_waited_for_no_longer_than_its_place() {
        let (goes, gone) = oneshot::channel::<()>();
        let gone = async move { drop(gone.await) };
        let (mut wire, mut place) = joined_until(4, gone).await;
        place.send(Message::Close(None)).await.unwrap();
        assert_eq!(wire.hears.recv().await, None);
        goes.send(()).unwrap();
        let ends = wire.says.closed();
        assert!(timeout(Duration::from_secs(5), ends).await.is_ok());
    }
}
