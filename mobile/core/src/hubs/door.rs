use std::time::Duration;

use bytes::Bytes;
use desk_mobile_link::{Answer, tls};
use desk_net::pairing::{PairedAs, person, text};
use desk_net::{READ_TIMEOUT, Unanswered, at, read_capped};
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE, HeaderValue, LOCATION};
use reqwest::{Client, Method, RequestBuilder, Response, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Error as SocketError;
use tokio_tungstenite::tungstenite::client::IntoClientRequest as _;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async_tls_with_config};
use zeroize::Zeroizing;

use crate::page::MAX_MESSAGE;

pub(super) const ANSWER_WITHIN: Duration = Duration::from_secs(30);
/// The slowest a file is let go, in bytes a second.
const SLOWEST: u64 = 32 * 1024;
/// The person waits for it.
const REVOKED_WITHIN: Duration = Duration::from_secs(10);
const OPENED_WITHIN: Duration = Duration::from_secs(10);

/// What a hub knows this phone by. Deliberately not `Debug`.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub(super) struct Token(Zeroizing<String>);

impl Token {
    /// None for what no request could carry.
    pub(super) fn new(token: String) -> Option<Self> {
        let token = Zeroizing::new(token);
        let sendable = !token.is_empty() && token.bytes().all(|b| b.is_ascii_graphic());
        sendable.then_some(Self(token))
    }

    fn header(&self) -> Result<HeaderValue, Failed> {
        let bearer = Zeroizing::new(format!("Bearer {}", *self.0));
        let mut header = HeaderValue::from_str(&bearer).map_err(|_| Failed::Unsendable)?;
        header.set_sensitive(true);
        Ok(header)
    }
}

/// Why a hub gave no answer. None says where it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub(crate) enum Failed {
    #[error("The workspace can't be reached right now.")]
    Unreachable,
    #[error("The connection to the workspace was lost.")]
    Lost,
    #[error("The workspace's answer is too long for the phone.")]
    TooLong,
    #[error("The workspace refused the connection.")]
    Refused,
    #[error("This can't be sent to the workspace.")]
    Unsendable,
}

impl From<Unanswered> for Failed {
    fn from(why: Unanswered) -> Self {
        match why {
            Unanswered::Unsent(_) => Self::Unsendable,
            Unanswered::Unreachable(_) => Self::Unreachable,
            Unanswered::TooBig => Self::TooLong,
            Unanswered::BrokeOff(_) | Unanswered::Status(_) | Unanswered::Unreadable => Self::Lost,
        }
    }
}

/// What a hub makes of the token.
pub(super) enum Look {
    Known {
        person: Option<PairedAs>,
        /// What the hub knows them by.
        id: Option<String>,
        workspace: Option<String>,
    },
    /// The token is nobody's there.
    Nobody,
    Unreachable,
    /// It answered, but not who this is.
    Unwell,
}

/// The way into a hub: where it is, and the token that opens it.
#[derive(Clone)]
pub(crate) struct Door {
    pub(super) client: Client,
    pub(super) uploads: Client,
    pub(super) hub: Url,
    pub(super) token: Token,
}

impl Door {
    /// Asks the hub for `target`, a path with its query, and never asks
    /// twice: only the caller knows whether that is safe.
    pub async fn request(
        &self,
        method: &str,
        target: &str,
        body: Option<(&str, Bytes)>,
    ) -> Result<Answer, Failed> {
        let method = Method::from_bytes(method.as_bytes()).map_err(|_| Failed::Unsendable)?;
        let request = self.asks(&self.client, method, target)?;
        let request = match body {
            Some((kind, bytes)) => request.header(CONTENT_TYPE, kind).body(bytes),
            None => request,
        };
        answer(sent(request.timeout(ANSWER_WITHIN)).await?, MAX_MESSAGE).await
    }

    /// Gives the hub a file, which may take as long as a slow network needs.
    pub async fn upload(&self, target: &str, kind: &str, file: Bytes) -> Result<Answer, Failed> {
        let goes_within = Duration::from_secs(file.len() as u64 / SLOWEST);
        let request = self
            .asks(&self.uploads, Method::POST, target)?
            .timeout(ANSWER_WITHIN + goes_within)
            .header(CONTENT_TYPE, kind)
            .body(file);
        answer(sent(request).await?, MAX_MESSAGE).await
    }

    /// A file of the hub's, of `most` bytes. One it keeps elsewhere is asked
    /// for there, once and without the token.
    pub async fn download(&self, target: &str, most: usize) -> Result<Answer, Failed> {
        let request = self.asks(&self.client, Method::GET, target)?;
        let response = sent(request.timeout(READ_TIMEOUT)).await?;
        let response = match self.elsewhere(&response)? {
            Some(url) => sent(self.client.get(url).timeout(READ_TIMEOUT)).await?,
            None => response,
        };
        answer(response, most).await
    }

    fn asks(
        &self,
        client: &Client,
        method: Method,
        target: &str,
    ) -> Result<RequestBuilder, Failed> {
        Ok(client
            .request(method, self.at(target)?)
            .header(AUTHORIZATION, self.token.header()?))
    }

    /// Where `response` says that what was asked for is, if not here: only
    /// where it is as safe to go as to the hub.
    fn elsewhere(&self, response: &Response) -> Result<Option<Url>, Failed> {
        if !response.status().is_redirection() {
            return Ok(None);
        }
        response
            .headers()
            .get(LOCATION)
            .and_then(|to| response.url().join(to.to_str().ok()?).ok())
            .filter(|to| to.scheme() == self.hub.scheme() || to.scheme() == "https")
            .map(Some)
            .ok_or(Failed::Lost)
    }

    /// Opens the hub's socket at `target`.
    pub async fn socket(
        &self,
        target: &str,
    ) -> Result<WebSocketStream<MaybeTlsStream<TcpStream>>, Failed> {
        let mut url = self.at(target)?;
        let (scheme, connector) = match url.scheme() {
            "https" => (
                "wss",
                Some(tls::connector().map_err(|_| Failed::Unreachable)?),
            ),
            _ => ("ws", None),
        };
        url.set_scheme(scheme).map_err(|()| Failed::Unsendable)?;
        let mut request = url
            .as_str()
            .into_client_request()
            .map_err(|_| Failed::Unsendable)?;
        request
            .headers_mut()
            .insert(AUTHORIZATION, self.token.header()?);
        let config = WebSocketConfig::default()
            .max_message_size(Some(MAX_MESSAGE))
            .max_frame_size(Some(MAX_MESSAGE));
        let opened = connect_async_tls_with_config(request, Some(config), true, connector);
        timeout(OPENED_WITHIN, opened)
            .await
            .map_err(|_| Failed::Unreachable)?
            .map(|(socket, _)| socket)
            .map_err(|why| match why {
                SocketError::Http(said)
                    if said.status().is_server_error()
                        || said.status() == StatusCode::TOO_MANY_REQUESTS =>
                {
                    Failed::Unreachable
                }
                SocketError::Http(_) => Failed::Refused,
                _ => Failed::Unreachable,
            })
    }

    fn at(&self, target: &str) -> Result<Url, Failed> {
        let (path, query) = match target.split_once('?') {
            Some((path, query)) => (path, Some(query)),
            None => (target, None),
        };
        at(&self.hub, path, query).map_err(|_| Failed::Unsendable)
    }

    pub(super) async fn look(&self) -> Look {
        match self.request("GET", "/api/me", None).await {
            Ok(answer) if answer.status == StatusCode::OK => {
                match serde_json::from_slice::<Value>(&answer.body) {
                    Ok(me) if me.is_object() => Look::Known {
                        person: person(&me),
                        id: text(&me["id"]),
                        workspace: text(&me["workspace"]),
                    },
                    _ => Look::Unwell,
                }
            }
            Ok(answer) if answer.status == StatusCode::UNAUTHORIZED => Look::Nobody,
            Ok(_) | Err(Failed::TooLong | Failed::Unsendable) => Look::Unwell,
            Err(_) => Look::Unreachable,
        }
    }

    /// Asks for the token that is to take this one's place.
    pub(super) async fn renew(&self) -> Renewal {
        #[derive(Deserialize)]
        struct Renewed {
            token: String,
        }
        match self.request("POST", "/api/pair/device/rotate", None).await {
            Ok(answer) if answer.status == StatusCode::OK => {
                serde_json::from_slice::<Renewed>(&answer.body)
                    .ok()
                    .and_then(|renewed| Token::new(renewed.token))
                    .map_or(Renewal::Later, Renewal::New)
            }
            Ok(answer) if answer.status == StatusCode::CONFLICT => Renewal::Superseded,
            _ => Renewal::Later,
        }
    }

    /// Asks the hub to forget this phone.
    pub(super) async fn revoke(&self) -> Revoked {
        let asked = self.request("POST", "/api/pair/device/revoke-self", None);
        match timeout(REVOKED_WITHIN, asked).await {
            Ok(Ok(answer)) if answer.status == StatusCode::OK => {
                let said = serde_json::from_slice::<Value>(&answer.body);
                match said.is_ok_and(|said| said["revoked"] == true) {
                    true => Revoked::Yes,
                    false => Revoked::Unheard,
                }
            }
            Ok(Ok(answer)) if answer.status == StatusCode::UNAUTHORIZED => Revoked::Nobody,
            _ => Revoked::Unheard,
        }
    }
}

async fn sent(request: RequestBuilder) -> Result<Response, Failed> {
    request.send().await.map_err(|_| Failed::Unreachable)
}

async fn answer(mut response: Response, most: usize) -> Result<Answer, Failed> {
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|kind| kind.to_str().ok())
        .map(str::to_owned);
    Ok(Answer {
        status: response.status().as_u16(),
        content_type,
        body: read_capped(&mut response, most).await?.into(),
    })
}

pub(super) enum Revoked {
    Yes,
    /// The token was nobody's there already.
    Nobody,
    Unheard,
}

pub(super) enum Renewal {
    New(Token),
    /// The hub gave a newer one before, which never came: this one works,
    /// and can't be renewed.
    Superseded,
    Later,
}

/// How hubs are reached, and which may be.
#[derive(Clone)]
pub(super) struct Reach {
    pub(super) client: Client,
    /// For what takes longer to send than any answer may take.
    pub(super) uploads: Client,
    pub(super) allows: fn(&Url) -> bool,
}

impl Reach {
    /// Over https alone, whatever address is typed.
    pub(super) fn over_https() -> Self {
        tls::install();
        Self {
            client: desk_net::remote(),
            uploads: desk_net::uploading(false),
            allows: |hub| hub.scheme() == "https",
        }
    }

    pub(super) fn door(&self, hub: &Url, token: &Token) -> Door {
        Door {
            client: self.client.clone(),
            uploads: self.uploads.clone(),
            hub: hub.clone(),
            token: token.clone(),
        }
    }
}
