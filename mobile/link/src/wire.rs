use std::sync::{Arc, OnceLock};
use std::time::Duration;

use bytes::Bytes;
use futures_util::future::BoxFuture;
use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt as _, StreamExt as _};
use rustls_platform_verifier::BuilderVerifierExt as _;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::mpsc;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, WebSocketConfig};
use tokio_tungstenite::{Connector, WebSocketStream, connect_async_tls_with_config};
use workforce_phone_link::MAX_MESSAGE;
use workforce_phone_link::envelope::{Opening, Reason, RelayAddress, text};

const CONNECT_WITHIN: Duration = Duration::from_secs(15);
const WRITE_WITHIN: Duration = Duration::from_secs(10);
/// How long the relay may say nothing: three of its pings.
const QUIET_WITHIN: Duration = Duration::from_secs(60);
const FAREWELL_WITHIN: Duration = Duration::from_secs(2);
/// Few, so that what is urgent still overtakes what waits behind them.
const ON_THEIR_WAY: usize = 4;

/// The encrypted messages of one connection, each way. Letting go of `goes`
/// closes it, once what was sent has gone.
pub struct Way {
    pub comes: mpsc::Receiver<Result<Bytes, Reason>>,
    pub goes: mpsc::Sender<Bytes>,
}

/// How a phone gets a [`Way`] to the computer whose relay and room it names.
pub type Dial =
    Arc<dyn Fn(RelayAddress, Opening) -> BoxFuture<'static, Result<Way, Reason>> + Send + Sync>;

/// Dials the relay itself.
pub fn over_the_relay() -> Dial {
    Arc::new(|relay, opening| {
        Box::pin(async move { dial(&relay.phone_url(), &opening, tls()?).await })
    })
}

/// The system's own trust, as Safari has it.
#[expect(
    deprecated,
    reason = "ring, as in Desk: the provider with post-quantum keys needs a C library built for \
              iOS, and what TLS carries here is encrypted end to end already"
)]
fn tls() -> Result<Connector, Reason> {
    static CONFIG: OnceLock<Arc<rustls::ClientConfig>> = OnceLock::new();
    if let Some(config) = CONFIG.get() {
        return Ok(Connector::Rustls(Arc::clone(config)));
    }
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .and_then(|builder| builder.with_platform_verifier())
        .map(|builder| builder.with_no_client_auth())
        .map_err(|why| {
            tracing::error!(error = %why, "no TLS for the relay");
            Reason::Lost
        })?;
    Ok(Connector::Rustls(Arc::clone(
        CONFIG.get_or_init(|| Arc::new(config)),
    )))
}

async fn dial(url: &str, opening: &Opening, connector: Connector) -> Result<Way, Reason> {
    let opening = text(opening)?;
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_MESSAGE))
        .max_frame_size(Some(MAX_MESSAGE));
    let dialed = connect_async_tls_with_config(url, Some(config), true, Some(connector));
    let (mut socket, _) = timeout(CONNECT_WITHIN, dialed)
        .await
        .map_err(|_| Reason::Quiet)?
        .map_err(|why| {
            tracing::info!(error = %why, "the relay couldn't be reached");
            Reason::Lost
        })?;
    timeout(WRITE_WITHIN, socket.send(Message::text(opening)))
        .await
        .map_err(|_| Reason::TooSlow)?
        .map_err(|_| Reason::Lost)?;
    Ok(carried(socket))
}

fn carried<S>(socket: WebSocketStream<S>) -> Way
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let (sink, stream) = socket.split();
    let (goes, going) = mpsc::channel(ON_THEIR_WAY);
    let (coming, comes) = mpsc::channel(ON_THEIR_WAY);
    tokio::spawn(send_all(sink, going));
    tokio::spawn(hear_all(stream, coming));
    Way { comes, goes }
}

async fn send_all<S>(
    mut sink: SplitSink<WebSocketStream<S>, Message>,
    mut going: mpsc::Receiver<Bytes>,
) where
    S: AsyncRead + AsyncWrite + Unpin,
{
    while let Some(message) = going.recv().await {
        let sent = timeout(WRITE_WITHIN, sink.send(Message::Binary(message))).await;
        if !matches!(sent, Ok(Ok(()))) {
            return;
        }
    }
    let close = Message::Close(Some(CloseFrame {
        code: Reason::Ended.code().into(),
        reason: "".into(),
    }));
    let _ = timeout(FAREWELL_WITHIN, sink.send(close)).await;
}

async fn hear_all<S>(
    mut stream: SplitStream<WebSocketStream<S>>,
    coming: mpsc::Sender<Result<Bytes, Reason>>,
) where
    S: AsyncRead + AsyncWrite + Unpin,
{
    loop {
        let heard = tokio::select! {
            heard = next_of(&mut stream) => heard,
            () = coming.closed() => return,
        };
        let over = heard.is_err();
        if coming.send(heard).await.is_err() || over {
            return;
        }
    }
}

async fn next_of<S>(stream: &mut SplitStream<WebSocketStream<S>>) -> Result<Bytes, Reason>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    loop {
        let message = timeout(QUIET_WITHIN, stream.next())
            .await
            .map_err(|_| Reason::Quiet)?
            .and_then(Result::ok)
            .ok_or(Reason::Lost)?;
        match message {
            Message::Binary(message) => return Ok(message),
            Message::Close(frame) => {
                return Err(
                    frame.map_or(Reason::Ended, |frame| Reason::from_code(frame.code.into()))
                );
            }
            Message::Text(_) | Message::Ping(_) | Message::Pong(_) | Message::Frame(_) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use tokio::net::{TcpListener, TcpStream};
    use tokio_tungstenite::accept_async;
    use uuid::Uuid;
    use workforce_phone_link::{RoomId, Secret};

    use super::*;

    async fn relayed() -> (Way, WebSocketStream<TcpStream>) {
        let relay = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}/v1/phone", relay.local_addr().unwrap());
        let opening = Opening::paired(RoomId([1; 32]), Uuid::nil(), Secret::generate());
        let (way, theirs) = tokio::join!(dial(&url, &opening, Connector::Plain), async {
            accept_async(relay.accept().await.unwrap().0).await.unwrap()
        });
        (way.unwrap(), theirs)
    }

    #[tokio::test]
    async fn the_opening_goes_first_and_then_only_encrypted_messages() {
        let (mut way, mut relay) = relayed().await;
        way.goes.send(Bytes::from_static(b"ours")).await.unwrap();
        let opening = relay.next().await.unwrap().unwrap().into_text().unwrap();
        assert!(serde_json::from_str::<Opening>(&opening).is_ok());
        let ours = relay.next().await.unwrap().unwrap();
        assert_eq!(ours, Message::Binary(Bytes::from_static(b"ours")));

        relay.send(Message::text("{}")).await.unwrap();
        relay.send(Message::binary(&b"theirs"[..])).await.unwrap();
        assert_eq!(way.comes.recv().await.unwrap().unwrap(), &b"theirs"[..]);
    }

    #[tokio::test]
    async fn the_relay_says_why_it_closes() {
        let (mut way, mut relay) = relayed().await;
        let close = CloseFrame {
            code: Reason::Away.code().into(),
            reason: "".into(),
        };
        relay.close(Some(close)).await.unwrap();
        assert_eq!(way.comes.recv().await, Some(Err(Reason::Away)));
        assert_eq!(way.comes.recv().await, None);
    }

    #[tokio::test]
    async fn letting_go_sends_what_was_said_and_closes() {
        let (way, mut relay) = relayed().await;
        way.goes.send(Bytes::from_static(b"last")).await.unwrap();
        drop(way.goes);
        relay.next().await.unwrap().unwrap();
        assert!(relay.next().await.unwrap().unwrap().is_binary());
        let Message::Close(Some(close)) = relay.next().await.unwrap().unwrap() else {
            panic!("it didn't close");
        };
        assert_eq!(u16::from(close.code), Reason::Ended.code());
    }

    #[tokio::test]
    async fn a_relay_that_isnt_there_is_lost() {
        let free = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}/", free.local_addr().unwrap());
        drop(free);
        let opening = Opening::paired(RoomId([1; 32]), Uuid::nil(), Secret::generate());
        let dialed = dial(&url, &opening, Connector::Plain).await;
        assert_eq!(dialed.err(), Some(Reason::Lost));
    }
}
