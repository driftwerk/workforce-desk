//! A computer, and the relay in front of it.

use std::collections::VecDeque;
use std::convert::Infallible;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use bytes::Bytes;
use futures_util::{SinkExt as _, StreamExt as _};
use http_body_util::{BodyExt as _, Full};
use hyper::body::Incoming;
use hyper::header::{CONNECTION, CONTENT_TYPE, SEC_WEBSOCKET_ACCEPT, SEC_WEBSOCKET_KEY, UPGRADE};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use tokio::io::DuplexStream;
use tokio::sync::{Notify, mpsc};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::Role;
use uuid::Uuid;
use workforce_phone_link::envelope::{Opening, Reason};
use workforce_phone_link::{
    Admission, Connection, Event, LinkKeys, Paired, RoomId, Secret, Welcome, Who, Words,
};

use crate::known::{Code, Known};
use crate::line::Streams;
use crate::wire::{Dial, Way};

pub(crate) const LONG: usize = 3 * 1024 * 1024;

/// What the next phone to dial meets.
pub(crate) enum Next {
    /// The relay turns it away.
    Closed(Reason),
    Welcomed(Welcome),
    /// The computer never says a word.
    Silent,
}

pub(crate) struct Computer {
    keys: LinkKeys,
    phone_keys: LinkKeys,
    room: RoomId,
    phone: Uuid,
    secret: Secret,
    next: Mutex<VecDeque<Next>>,
    pub(crate) dials: AtomicUsize,
    pub(crate) erased: AtomicBool,
    pub(crate) words: Mutex<Option<Words>>,
    pub(crate) asked: Arc<Mutex<Vec<String>>>,
    /// Ends the connection there is.
    pub(crate) hang_up: Notify,
    /// Said as each connection ends.
    pub(crate) left: Notify,
}

/// Lets a phone in, with what it keeps where it was just paired.
pub(crate) fn ready(paired: Option<Paired>) -> Welcome {
    Welcome::Ready {
        protocol: 1,
        features: Vec::new(),
        computer: Some("Studio".into()),
        may_run: true,
        paired,
    }
}

impl Computer {
    /// One that welcomes a phone, once `next` has happened in turn.
    pub(crate) fn new(next: impl IntoIterator<Item = Next>) -> Arc<Self> {
        Arc::new(Self {
            keys: LinkKeys::generate().unwrap(),
            phone_keys: LinkKeys::generate().unwrap(),
            room: RoomId([7; 32]),
            phone: Uuid::from_u128(1),
            secret: Secret::generate(),
            next: Mutex::new(next.into_iter().collect()),
            dials: AtomicUsize::new(0),
            erased: AtomicBool::new(false),
            words: Mutex::new(None),
            asked: Arc::default(),
            hang_up: Notify::new(),
            left: Notify::new(),
        })
    }

    pub(crate) fn code(&self) -> Code {
        Code {
            relay: "https://relay.example".parse().unwrap(),
            room: self.room,
            key: self.keys.public(),
            offer: Uuid::from_u128(2),
            secret: self.secret.clone(),
            computer: None,
        }
    }

    pub(crate) fn known(&self) -> Known {
        let code = self.code();
        Known {
            relay: code.relay,
            room: code.room,
            key: code.key,
            phone: self.phone,
            pass: Secret::generate(),
            keys: self.phone_keys.clone(),
        }
    }

    pub(crate) fn dialed(&self) -> usize {
        self.dials.load(Ordering::SeqCst)
    }

    pub(crate) fn dial(self: &Arc<Self>) -> Dial {
        let computer = Arc::clone(self);
        Arc::new(move |_, opening| {
            let computer = Arc::clone(&computer);
            Box::pin(async move { computer.dialed_by(opening) })
        })
    }

    fn dialed_by(self: Arc<Self>, opening: Opening) -> Result<Way, Reason> {
        self.dials.fetch_add(1, Ordering::SeqCst);
        let next = self.next.lock().unwrap().pop_front();
        let welcome = match next.unwrap_or(Next::Welcomed(self.lets_in(&opening))) {
            Next::Closed(reason) => return Err(reason),
            Next::Welcomed(welcome) => Some(welcome),
            Next::Silent => None,
        };
        let (to_phone, comes) = mpsc::channel(4);
        let (goes, from_phone) = mpsc::channel(4);
        tokio::spawn(async move {
            let reason = self.answer(&opening, welcome, &to_phone, from_phone).await;
            self.left.notify_one();
            let _ = to_phone.send(Err(reason)).await;
        });
        Ok(Way { comes, goes })
    }

    fn lets_in(&self, opening: &Opening) -> Welcome {
        ready(matches!(opening.who(), Who::Offer(_)).then(|| Paired {
            phone: self.phone,
            pass: Secret::generate(),
        }))
    }

    async fn answer(
        &self,
        opening: &Opening,
        welcome: Option<Welcome>,
        to_phone: &mpsc::Sender<Result<Bytes, Reason>>,
        mut from_phone: mpsc::Receiver<Bytes>,
    ) -> Reason {
        let admission = match opening.who() {
            Who::Phone(phone) => Admission::Paired {
                phone,
                key: self.phone_keys.public(),
            },
            Who::Offer(offer) => Admission::Offer {
                offer,
                key: self.secret.offer_key(),
            },
        };
        let mut link = Connection::answer(&self.room, &self.keys, &admission).unwrap();
        let mut streams = Streams::default();
        loop {
            while let Some(message) = link.outgoing(Instant::now()).unwrap() {
                if to_phone.send(Ok(message.into())).await.is_err() {
                    return Reason::Ended;
                }
            }
            let event = tokio::select! {
                message = from_phone.recv() => match message {
                    Some(message) => link.receive(&message, Instant::now()).unwrap(),
                    None => return Reason::Ended,
                },
                () = self.hang_up.notified() => return Reason::Lost,
                () = streams.moved(&mut link) => None,
            };
            match event {
                Some(Event::Greeted(_)) => self.greet(&mut link, welcome.as_ref()),
                Some(Event::Introduced { words, .. }) => {
                    *self.words.lock().unwrap() = Some(words);
                    self.greet(&mut link, welcome.as_ref());
                }
                Some(Event::Opened { stream, .. }) => {
                    let (ours, theirs) = tokio::io::duplex(16 * 1024);
                    streams.add(stream, ours);
                    tokio::spawn(serve(theirs, Arc::clone(&self.asked)));
                }
                Some(Event::Erased) => self.erased.store(true, Ordering::SeqCst),
                other => streams.hear(other),
            }
        }
    }

    fn greet(&self, link: &mut Connection, welcome: Option<&Welcome>) {
        if let Some(welcome) = welcome {
            link.welcome(welcome).unwrap();
        }
    }
}

async fn serve(io: DuplexStream, asked: Arc<Mutex<Vec<String>>>) {
    let hub = service_fn(move |request| hub(request, Arc::clone(&asked)));
    let _ = http1::Builder::new()
        .serve_connection(TokioIo::new(io), hub)
        .with_upgrades()
        .await;
}

async fn hub(
    request: Request<Incoming>,
    asked: Arc<Mutex<Vec<String>>>,
) -> Result<Response<Full<Bytes>>, Infallible> {
    let path = request.uri().path().to_owned();
    asked.lock().unwrap().push(path.clone());
    if let Some(key) = request.headers().get(SEC_WEBSOCKET_KEY).cloned() {
        return Ok(match path.as_str() {
            "/ws/echo" => {
                tokio::spawn(echo(request));
                Response::builder()
                    .status(StatusCode::SWITCHING_PROTOCOLS)
                    .header(UPGRADE, "websocket")
                    .header(CONNECTION, "Upgrade")
                    .header(SEC_WEBSOCKET_ACCEPT, derive_accept_key(key.as_bytes()))
            }
            _ => Response::builder().status(StatusCode::FORBIDDEN),
        }
        .body(Full::default())
        .unwrap());
    }
    let sent = request.collect().await.unwrap().to_bytes();
    let (status, body) = match path.as_str() {
        "/echo" => (StatusCode::OK, sent),
        "/long" => (StatusCode::OK, vec![7; LONG].into()),
        "/too-long" => (StatusCode::OK, vec![7; 16 * 1024 * 1024 + 1].into()),
        "/never" => std::future::pending().await,
        _ => (StatusCode::FORBIDDEN, Bytes::from_static(b"no")),
    };
    Ok(Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "text/plain")
        .body(Full::new(body))
        .unwrap())
}

async fn echo(request: Request<Incoming>) {
    let io = hyper::upgrade::on(request).await.unwrap();
    let mut socket = WebSocketStream::from_raw_socket(TokioIo::new(io), Role::Server, None).await;
    while let Some(Ok(message)) = socket.next().await {
        if !message.is_close() && socket.send(message).await.is_err() {
            return;
        }
    }
}
