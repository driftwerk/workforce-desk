use std::collections::HashMap;
use std::future::poll_fn;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::task::{Context, Poll};
use std::time::Instant;

use bytes::{Buf as _, Bytes, BytesMut};
use tokio::io::{AsyncRead as _, AsyncWrite as _, DuplexStream, ReadBuf};
use tokio::sync::{mpsc, oneshot};
use workforce_phone_link::envelope::Reason;
use workforce_phone_link::{
    Connection, Event, LinkError, MAX_CHUNK, Priority, ResetReason, StreamId,
};

use crate::wire::Way;

/// A stream to open, and this end of it.
pub(crate) struct Open {
    pub(crate) priority: Priority,
    pub(crate) io: DuplexStream,
    /// Told once it is open. Nothing is opened for whoever stopped waiting.
    pub(crate) opened: oneshot::Sender<()>,
}

/// Carries the streams that `opens` gives until the connection ends: why. Each
/// message that comes counts as `heard`.
pub(crate) async fn carry(
    mut link: Connection,
    mut way: Way,
    mut opens: mpsc::Receiver<Open>,
    heard: &AtomicU64,
) -> Reason {
    let mut streams = Streams::of_a_phone();
    let mut waiting: Option<Open> = None;
    let mut going: Option<Bytes> = None;
    loop {
        if let Some(open) = waiting.take().filter(|open| !open.opened.is_closed()) {
            match link.open(open.priority, Bytes::new()) {
                Ok(id) => {
                    streams.add(id, open.io);
                    let _ = open.opened.send(());
                }
                Err(LinkError::TooManyStreams) => waiting = Some(open),
                Err(_) => return Reason::Broke,
            }
        }
        if going.is_none() {
            match link.outgoing(Instant::now()) {
                Ok(message) => going = message.map(Bytes::from),
                Err(_) => return Reason::Broke,
            }
        }
        tokio::select! {
            came = way.comes.recv() => match came {
                Some(Ok(message)) => {
                    heard.fetch_add(1, Ordering::Relaxed);
                    match link.receive(&message, Instant::now()) {
                        Ok(event) => streams.hear(event),
                        Err(why) => {
                            tracing::warn!(error = %why, "a computer's connection failed");
                            return Reason::Broke;
                        }
                    }
                }
                Some(Err(reason)) => return reason,
                None => return Reason::Lost,
            },
            room = way.goes.reserve(), if going.is_some() => match (room, going.take()) {
                (Ok(room), Some(message)) => room.send(message),
                _ => return Reason::Lost,
            },
            Some(open) = opens.recv(), if waiting.is_none() => waiting = Some(open),
            () = given_up(&mut waiting), if waiting.is_some() => {}
            () = streams.moved(&mut link) => {}
        }
    }
}

async fn given_up(waiting: &mut Option<Open>) {
    if let Some(open) = waiting {
        open.opened.closed().await;
    }
}

/// One stream between the connection and whoever opened it.
struct Stream {
    io: DuplexStream,
    /// What came and wasn't taken yet: a window of it at most.
    heard: BytesMut,
    heard_all: bool,
    shut: bool,
    said_all: bool,
    cancels: bool,
}

/// Whoever opened a stream let go of it.
struct LetGo;

/// The streams of a connection, by either end.
#[derive(Default)]
pub(crate) struct Streams {
    open: HashMap<StreamId, Stream>,
    /// Whether one let go of before the other end has said all it will is
    /// cancelled there. A computer's isn't: it lets go once it has answered.
    cancels: bool,
}

impl Streams {
    fn of_a_phone() -> Self {
        Self {
            cancels: true,
            ..Self::default()
        }
    }

    pub(crate) fn add(&mut self, id: StreamId, io: DuplexStream) {
        let stream = Stream {
            io,
            heard: BytesMut::new(),
            heard_all: false,
            shut: false,
            said_all: false,
            cancels: self.cancels,
        };
        self.open.insert(id, stream);
    }

    pub(crate) fn hear(&mut self, event: Option<Event>) {
        match event {
            Some(Event::Data(id, data)) => {
                if let Some(stream) = self.open.get_mut(&id) {
                    stream.heard.extend_from_slice(&data);
                }
            }
            Some(Event::Ended(id)) => {
                if let Some(stream) = self.open.get_mut(&id) {
                    stream.heard_all = true;
                }
            }
            Some(Event::Reset(id, _)) => {
                self.open.remove(&id);
            }
            _ => {}
        }
    }

    /// Moves what can be moved between the streams and `link`, or waits until
    /// something can.
    pub(crate) async fn moved(&mut self, link: &mut Connection) {
        poll_fn(|cx| {
            let mut moved = false;
            self.open
                .retain(|id, stream| match stream.turn(*id, link, cx) {
                    Ok(did) => {
                        moved |= did;
                        !(stream.said_all && stream.shut)
                    }
                    Err(LetGo) => {
                        link.reset(*id, ResetReason::Cancelled);
                        moved = true;
                        false
                    }
                });
            if moved {
                Poll::Ready(())
            } else {
                Poll::Pending
            }
        })
        .await;
    }
}

impl Stream {
    fn turn(
        &mut self,
        id: StreamId,
        link: &mut Connection,
        cx: &mut Context<'_>,
    ) -> Result<bool, LetGo> {
        let took = self.give(id, link, cx)?;
        let said = self.take(id, link, cx)?;
        Ok(took || said)
    }

    /// Gives on what came, and says it was taken only once it was: a reader
    /// that stops holds up the computer, and not this phone's memory.
    fn give(
        &mut self,
        id: StreamId,
        link: &mut Connection,
        cx: &mut Context<'_>,
    ) -> Result<bool, LetGo> {
        let mut moved = false;
        while !self.heard.is_empty() {
            match Pin::new(&mut self.io).poll_write(cx, &self.heard) {
                Poll::Ready(Ok(n)) if n > 0 => {
                    self.heard.advance(n);
                    link.took(id, n);
                    moved = true;
                }
                Poll::Ready(_) => return Err(LetGo),
                Poll::Pending => return Ok(moved),
            }
        }
        if self.heard_all && !self.shut && Pin::new(&mut self.io).poll_shutdown(cx).is_ready() {
            self.shut = true;
            moved = true;
        }
        Ok(moved)
    }

    /// Takes what is to be sent a little at a time, so that what is more
    /// urgent still overtakes the rest of it.
    fn take(
        &mut self,
        id: StreamId,
        link: &mut Connection,
        cx: &mut Context<'_>,
    ) -> Result<bool, LetGo> {
        let room = link.capacity(id).min(MAX_CHUNK);
        if link.queued(id) > 0 {
            return Ok(false);
        }
        if self.said_all || room == 0 {
            return if self.is_cancelled(cx) {
                Err(LetGo)
            } else {
                Ok(false)
            };
        }
        let mut chunk = [0; MAX_CHUNK];
        let mut read = ReadBuf::new(&mut chunk[..room]);
        match Pin::new(&mut self.io).poll_read(cx, &mut read) {
            Poll::Pending => return Ok(false),
            Poll::Ready(Err(_)) => return Err(LetGo),
            Poll::Ready(Ok(())) => {}
        }
        let sent = if read.filled().is_empty() {
            if self.is_cancelled(cx) {
                return Err(LetGo);
            }
            self.said_all = true;
            link.end(id)
        } else {
            link.send(id, Bytes::copy_from_slice(read.filled()))
        };
        sent.map(|()| true).map_err(|_| LetGo)
    }

    /// Whether whoever opened it is gone, and not only done with sending: then
    /// it takes nothing any more, not even no bytes.
    fn is_cancelled(&mut self, cx: &mut Context<'_>) -> bool {
        self.cancels
            && !self.heard_all
            && matches!(
                Pin::new(&mut self.io).poll_write(cx, &[]),
                Poll::Ready(Err(_))
            )
    }
}
