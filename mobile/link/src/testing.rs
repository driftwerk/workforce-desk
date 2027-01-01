//! A computer, and the relay in front of it, for tests.

use std::collections::{HashMap, VecDeque};
use std::convert::Infallible;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bytes::Bytes;
use futures_util::{FutureExt as _, SinkExt as _, StreamExt as _};
use http_body_util::{BodyExt as _, Full};
use hyper::body::Incoming;
use hyper::header::{
    CONNECTION, CONTENT_TYPE, RANGE, SEC_WEBSOCKET_ACCEPT, SEC_WEBSOCKET_KEY, UPGRADE,
};
use hyper::http::request::Parts;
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
    Admission, Connection, Event, LinkKeys, Paired, PublicKey, ResetReason, RoomId, Secret,
    Welcome, Who, Words,
};

use crate::known::{Code, Known};
use crate::line::Streams;
use crate::wire::{Dial, Way};

pub const LONG: usize = 3 * 1024 * 1024;

/// What the next phone to dial meets.
pub enum Next {
    /// The relay turns it away.
    Closed(Reason),
    Welcomed(Welcome),
    /// The computer never says a word.
    Silent,
    /// The person takes this long to say no.
    Declined(Duration),
    /// The computer says it removed the phone, and is gone before it hears
    /// that it erased itself.
    RemovedAndLost,
}

/// The files a computer was given, by their paths.
pub type Files = Arc<Mutex<HashMap<String, Vec<u8>>>>;

pub struct Computer {
    keys: LinkKeys,
    /// The keys of the phones it knows.
    phones: Mutex<HashMap<Uuid, PublicKey>>,
    room: RoomId,
    secret: Secret,
    next: Mutex<VecDeque<Next>>,
    pub dials: AtomicUsize,
    pub erased: AtomicBool,
    pub words: Mutex<Option<Words>>,
    /// The key each phone was introduced by, in turn.
    pub introduced: Mutex<Vec<PublicKey>>,
    /// How many of what it was asked were let go of before it answered.
    pub cancelled: AtomicUsize,
    pub asked: Arc<Mutex<Vec<String>>>,
    pub files: Files,
    /// How much of a file it has when the connection next ends, before it says
    /// so.
    pub drops_at: Mutex<Option<usize>>,
    /// Ends the connection there is.
    pub hang_up: Notify,
    /// Said as each connection ends.
    pub left: Notify,
}

/// Lets a phone in, with what it keeps where it was just paired.
pub fn ready(paired: Option<Paired>) -> Welcome {
    Welcome::Ready {
        protocol: 1,
        features: Vec::new(),
        computer: Some("Studio".into()),
        may_run: true,
        paired,
    }
}

/// What a phone that was just paired keeps.
pub fn paired() -> Paired {
    Paired {
        phone: Uuid::new_v4(),
        pass: Secret::generate(),
    }
}

impl Computer {
    /// One that welcomes a phone, once `next` has happened in turn.
    pub fn new(next: impl IntoIterator<Item = Next>) -> Arc<Self> {
        Arc::new(Self {
            keys: LinkKeys::generate().unwrap(),
            phones: Mutex::default(),
            room: RoomId([7; 32]),
            secret: Secret::generate(),
            next: Mutex::new(next.into_iter().collect()),
            dials: AtomicUsize::new(0),
            erased: AtomicBool::new(false),
            words: Mutex::new(None),
            introduced: Mutex::default(),
            cancelled: AtomicUsize::new(0),
            asked: Arc::default(),
            files: Arc::default(),
            drops_at: Mutex::new(None),
            hang_up: Notify::new(),
            left: Notify::new(),
        })
    }

    pub fn code(&self) -> Code {
        Code {
            relay: "https://relay.example".parse().unwrap(),
            room: self.room,
            key: self.keys.public(),
            offer: Uuid::from_u128(2),
            secret: self.secret.clone(),
            computer: None,
        }
    }

    /// What a phone that paired with it before keeps.
    pub fn known(&self) -> Known {
        let code = self.code();
        let keys = LinkKeys::generate().unwrap();
        let Paired { phone, pass } = paired();
        self.phones.lock().unwrap().insert(phone, keys.public());
        Known {
            relay: code.relay,
            room: code.room,
            key: code.key,
            phone,
            pass,
            keys,
        }
    }

    pub fn dialed(&self) -> usize {
        self.dials.load(Ordering::SeqCst)
    }

    pub fn dial(self: &Arc<Self>) -> Dial {
        let computer = Arc::clone(self);
        Arc::new(move |_, opening| {
            let computer = Arc::clone(&computer);
            Box::pin(async move { computer.dialed_by(opening) })
        })
    }

    fn dialed_by(self: Arc<Self>, opening: Opening) -> Result<Way, Reason> {
        self.dials.fetch_add(1, Ordering::SeqCst);
        let next = self.next.lock().unwrap().pop_front();
        let next = next.unwrap_or(Next::Welcomed(self.lets_in(&opening)));
        if let Next::Closed(reason) = next {
            return Err(reason);
        }
        let (to_phone, comes) = mpsc::channel(4);
        let (goes, from_phone) = mpsc::channel(4);
        tokio::spawn(async move {
            let reason = self.answer(&opening, next, &to_phone, from_phone).await;
            self.left.notify_one();
            let _ = to_phone.send(Err(reason)).await;
        });
        Ok(Way { comes, goes })
    }

    fn lets_in(&self, opening: &Opening) -> Welcome {
        ready(matches!(opening.who(), Who::Offer(_)).then(paired))
    }

    async fn answer(
        self: &Arc<Self>,
        opening: &Opening,
        next: Next,
        to_phone: &mpsc::Sender<Result<Bytes, Reason>>,
        mut from_phone: mpsc::Receiver<Bytes>,
    ) -> Reason {
        let admission = match opening.who() {
            Who::Phone(phone) => Admission::Paired {
                phone,
                key: self.phones.lock().unwrap()[&phone],
            },
            Who::Offer(offer) => Admission::Offer {
                offer,
                key: self.secret.offer_key(),
            },
        };
        let hears = !matches!(next, Next::RemovedAndLost);
        let (welcome, after) = match next {
            Next::Welcomed(welcome) => (Some(welcome), Duration::ZERO),
            Next::RemovedAndLost => (Some(Welcome::Removed), Duration::ZERO),
            Next::Declined(after) => (Some(Welcome::Declined), after),
            Next::Closed(_) | Next::Silent => (None, Duration::ZERO),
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
                Some(Event::Introduced { key, words, .. }) => {
                    self.introduced.lock().unwrap().push(key);
                    if let Some(Welcome::Ready {
                        paired: Some(paired),
                        ..
                    }) = &welcome
                    {
                        self.phones.lock().unwrap().insert(paired.phone, key);
                    }
                    *self.words.lock().unwrap() = Some(words);
                    while let Some(message) = link.outgoing(Instant::now()).unwrap() {
                        let _ = to_phone.send(Ok(message.into())).await;
                    }
                    tokio::time::sleep(after).await;
                    self.greet(&mut link, welcome.as_ref());
                }
                Some(Event::Opened { stream, .. }) => {
                    let (ours, theirs) = tokio::io::duplex(16 * 1024);
                    streams.add(stream, ours);
                    tokio::spawn(serve(theirs, Arc::clone(self)));
                }
                Some(Event::Erased) if hears => {
                    self.erased.store(true, Ordering::SeqCst);
                    return Reason::Ended;
                }
                Some(Event::Erased) => return Reason::Lost,
                other => {
                    if let Some(Event::Reset(_, ResetReason::Cancelled)) = &other {
                        self.cancelled.fetch_add(1, Ordering::SeqCst);
                    }
                    streams.hear(other);
                }
            }
        }
    }

    fn greet(&self, link: &mut Connection, welcome: Option<&Welcome>) {
        if let Some(welcome) = welcome {
            link.welcome(welcome).unwrap();
        }
    }
}

async fn serve(io: DuplexStream, computer: Arc<Computer>) {
    let hub = service_fn(move |request| hub(request, Arc::clone(&computer)));
    let _ = http1::Builder::new()
        .serve_connection(TokioIo::new(io), hub)
        .with_upgrades()
        .await;
}

async fn hub(
    request: Request<Incoming>,
    computer: Arc<Computer>,
) -> Result<Response<Full<Bytes>>, Infallible> {
    let path = request.uri().path().to_owned();
    let is_filed = path.contains("/files/");
    let what = match is_filed {
        true => request.uri().to_string(),
        false => path.clone(),
    };
    computer.asked.lock().unwrap().push(what);
    if let Some(key) = request.headers().get(SEC_WEBSOCKET_KEY).cloned() {
        return Ok(match path.as_str() {
            "/ws/echo" | "/ws/deaf" => {
                tokio::spawn(match path.as_str() {
                    "/ws/echo" => echo(request).boxed(),
                    _ => deaf(request).boxed(),
                });
                Response::builder()
                    .status(StatusCode::SWITCHING_PROTOCOLS)
                    .header(UPGRADE, "websocket")
                    .header(CONNECTION, "Upgrade")
                    .header(SEC_WEBSOCKET_ACCEPT, derive_accept_key(key.as_bytes()))
            }
            "/ws/busy" => Response::builder().status(StatusCode::TOO_MANY_REQUESTS),
            _ => Response::builder().status(StatusCode::FORBIDDEN),
        }
        .body(Full::default())
        .unwrap());
    }
    if is_filed {
        let (asked, piece) = request.into_parts();
        let piece = piece.collect().await.unwrap().to_bytes();
        let (answer, has) = {
            let mut files = computer.files.lock().unwrap();
            let answer = filed(&asked, &piece, &mut files);
            (answer, files.get(&path).map_or(0, Vec::len))
        };
        let drops = computer
            .drops_at
            .lock()
            .unwrap()
            .take_if(|at| has >= *at)
            .is_some();
        if drops {
            computer.hang_up.notify_one();
            std::future::pending::<()>().await;
        }
        return Ok(answer);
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

/// Takes and gives a file as a computer's hub does.
fn filed(
    asked: &Parts,
    piece: &[u8],
    files: &mut HashMap<String, Vec<u8>>,
) -> Response<Full<Bytes>> {
    let path = asked.uri.path();
    let number = |name: &str| -> usize {
        let query = asked.uri.query().unwrap_or_default();
        let named = query.split('&').find_map(|pair| pair.strip_prefix(name));
        named.unwrap().parse().unwrap()
    };
    let has = files.get(path).cloned();
    let (status, body) = match (asked.method.as_str(), has) {
        ("PUT", _) => {
            let file = files.entry(path.to_owned()).or_default();
            if number("at=") == file.len() {
                file.extend_from_slice(piece);
            }
            let said = match file.len() == number("size=") {
                true => r#"{"file":{"artifact_id":"f1"}}"#.to_owned(),
                false => format!(r#"{{"had":{}}}"#, file.len()),
            };
            (StatusCode::OK, said.into())
        }
        ("DELETE", _) => {
            files.remove(path);
            (StatusCode::NO_CONTENT, Bytes::new())
        }
        (_, Some(file)) => {
            let range = asked.headers[RANGE].to_str().unwrap();
            let (first, last) = range["bytes=".len()..].split_once('-').unwrap();
            let first: usize = first.parse().unwrap();
            let end = file.len().min(last.parse::<usize>().unwrap() + 1);
            match first < file.len() {
                true => (
                    StatusCode::PARTIAL_CONTENT,
                    Bytes::copy_from_slice(&file[first..end]),
                ),
                false => (StatusCode::RANGE_NOT_SATISFIABLE, Bytes::new()),
            }
        }
        _ => (StatusCode::NOT_FOUND, r#"{"error":"no such file"}"#.into()),
    };
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "application/json")
        .body(Full::new(body))
        .unwrap()
}

async fn deaf(request: Request<Incoming>) {
    let _unread = hyper::upgrade::on(request).await.unwrap();
    std::future::pending().await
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
