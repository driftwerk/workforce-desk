use std::time::Duration;

use bytes::Bytes;
use http_body_util::{BodyExt as _, Full, LengthLimitError, Limited};
use hyper::Request;
use hyper::client::conn::http1;
use hyper::header::{CONNECTION, CONTENT_TYPE, HOST, HeaderValue, RANGE};
use hyper_util::rt::TokioIo;
use tokio::io::DuplexStream;
use tokio::sync::oneshot;
use tokio::task::JoinSet;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Error as SocketError;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::{WebSocketStream, client_async_with_config};
use workforce_phone_link::Priority;

use crate::keep::Link;
use crate::line::Open;

/// How long what is asked waits for a connection, and its turn on it.
const CONNECTED_WITHIN: Duration = Duration::from_secs(10);
const ANSWER_WITHIN: Duration = Duration::from_secs(30);
/// The most of one answer that is taken.
const MAX_ANSWER: usize = 16 * 1024 * 1024;
const PIPE: usize = 64 * 1024;

/// A socket to the computer's hub.
pub type Socket = WebSocketStream<DuplexStream>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answer {
    pub status: u16,
    pub content_type: Option<String>,
    pub body: Bytes,
}

/// Why there is no answer. Only the first and the last say that the computer
/// never got what was asked.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum Failed {
    #[error("Your computer can't be reached right now.")]
    NotConnected,
    #[error("The connection to your computer was lost.")]
    Lost,
    #[error("Your computer didn't answer in time.")]
    Late,
    #[error("Your computer's answer is too long for the phone.")]
    TooLong,
    #[error("Your computer refused the connection.")]
    Refused,
    #[error("This can't be sent to your computer.")]
    Unsendable,
}

impl Link {
    /// Asks the computer's hub for `target`, a path with its query, and never
    /// asks twice: only the caller knows whether that is safe.
    pub async fn request(
        &self,
        method: &str,
        target: &str,
        body: Option<(&str, Bytes)>,
    ) -> Result<Answer, Failed> {
        let priority = match method {
            "GET" => Priority::Normal,
            _ => Priority::Urgent,
        };
        self.asks(priority, request(method, target, body)?).await
    }

    /// Gives the computer's hub a piece of a file at `target`, behind
    /// everything else that goes there.
    pub async fn give(&self, target: &str, piece: Bytes) -> Result<Answer, Failed> {
        let body = Some(("application/octet-stream", piece));
        self.asks(Priority::Bulk, request("PUT", target, body)?)
            .await
    }

    /// Asks for `most` bytes of the file at `target` from the one `at`, behind
    /// everything else that comes from there.
    pub async fn part(&self, target: &str, at: usize, most: usize) -> Result<Answer, Failed> {
        let mut request = request("GET", target, None)?;
        let range = format!("bytes={at}-{}", at + most - 1);
        let range = HeaderValue::from_str(&range).map_err(|_| Failed::Unsendable)?;
        request.headers_mut().insert(RANGE, range);
        self.asks(Priority::Bulk, request).await
    }

    async fn asks(
        &self,
        priority: Priority,
        request: Request<Full<Bytes>>,
    ) -> Result<Answer, Failed> {
        let stream = self.stream(priority).await?;
        timeout(ANSWER_WITHIN, answered(stream, request))
            .await
            .unwrap_or(Err(Failed::Late))
    }

    /// Opens the hub's socket at `target`.
    pub async fn socket(&self, target: &str, max_message: usize) -> Result<Socket, Failed> {
        if !target.starts_with('/') {
            return Err(Failed::Unsendable);
        }
        let config = WebSocketConfig::default()
            .max_message_size(Some(max_message))
            .max_frame_size(Some(max_message));
        let stream = self.stream(Priority::Normal).await?;
        let opened = client_async_with_config(format!("ws://phone{target}"), stream, Some(config));
        timeout(CONNECTED_WITHIN, opened)
            .await
            .map_err(|_| Failed::Late)?
            .map(|(socket, _)| socket)
            .map_err(|why| match why {
                SocketError::Http(said)
                    if said.status().is_server_error() || said.status().as_u16() == 429 =>
                {
                    Failed::Lost
                }
                SocketError::Http(_) => Failed::Refused,
                SocketError::Url(_) | SocketError::HttpFormat(_) => Failed::Unsendable,
                _ => Failed::Lost,
            })
    }

    async fn stream(&self, priority: Priority) -> Result<DuplexStream, Failed> {
        timeout(CONNECTED_WITHIN, self.opened(priority))
            .await
            .ok()
            .flatten()
            .ok_or(Failed::NotConnected)
    }

    async fn opened(&self, priority: Priority) -> Option<DuplexStream> {
        let (ours, io) = tokio::io::duplex(PIPE);
        let (opened, is_open) = oneshot::channel();
        let mut now = self.now.clone();
        let opens = now
            .wait_for(|now| now.opens.is_some() || now.state.settled())
            .await
            .ok()?
            .opens
            .clone()?;
        let open = Open {
            priority,
            io,
            opened,
        };
        opens.send(open).await.ok()?;
        is_open.await.ok()?;
        Some(ours)
    }
}

fn request(
    method: &str,
    target: &str,
    body: Option<(&str, Bytes)>,
) -> Result<Request<Full<Bytes>>, Failed> {
    if !target.starts_with('/') {
        return Err(Failed::Unsendable);
    }
    let request = Request::builder()
        .method(method)
        .uri(target)
        .header(HOST, "phone")
        .header(CONNECTION, "close");
    match body {
        Some((kind, bytes)) => request.header(CONTENT_TYPE, kind).body(Full::new(bytes)),
        None => request.body(Full::default()),
    }
    .map_err(|_| Failed::Unsendable)
}

async fn answered(stream: DuplexStream, request: Request<Full<Bytes>>) -> Result<Answer, Failed> {
    let (mut asks, connection) = http1::handshake(TokioIo::new(stream))
        .await
        .map_err(|_| Failed::Lost)?;
    let mut carried = JoinSet::new();
    carried.spawn(connection);
    let answer = asks.send_request(request).await.map_err(|_| Failed::Lost)?;
    let status = answer.status().as_u16();
    let content_type = answer
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|kind| kind.to_str().ok())
        .map(str::to_owned);
    let body = Limited::new(answer.into_body(), MAX_ANSWER)
        .collect()
        .await
        .map_err(|why| match why.is::<LengthLimitError>() {
            true => Failed::TooLong,
            false => Failed::Lost,
        })?
        .to_bytes();
    Ok(Answer {
        status,
        content_type,
        body,
    })
}
