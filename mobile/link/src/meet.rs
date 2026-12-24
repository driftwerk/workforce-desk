use std::time::{Duration, Instant};

use bytes::Bytes;
use tokio::time::timeout;
use workforce_phone_link::envelope::{Opening, Reason};
use workforce_phone_link::{Access, Connection, Event, Hello, LinkError, Paired, Welcome};

use crate::known::Known;
use crate::wire::{Dial, Way};

/// The version of the requests this app makes.
const PROTOCOL: u32 = 1;
const ANSWER_WITHIN: Duration = Duration::from_secs(10);
const FAREWELL_WITHIN: Duration = Duration::from_secs(3);

/// What a computer says of itself as it lets this phone in.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Greeting {
    /// What it is called, where it says.
    pub computer: Option<String>,
    /// Whether this phone may start things there, as of now.
    pub may_run: bool,
}

/// A connection before anything is asked over it.
pub(crate) struct Meeting {
    link: Box<Connection>,
    way: Way,
}

/// What comes of dialing.
pub(crate) enum Met {
    Ready(Meeting, Greeting, Option<Paired>),
    Declined,
    /// The person removed this phone there: it erases what it keeps, and then
    /// says so with [`Meeting::erased`].
    Removed(Meeting),
    UpdatePhone,
    UpdateComputer,
}

pub(crate) fn hello() -> Hello {
    Hello {
        protocol: PROTOCOL,
        features: Vec::new(),
    }
}

fn broke(why: LinkError) -> Reason {
    tracing::warn!(error = %why, "a computer's connection failed");
    Reason::Broke
}

/// Reaches a computer this phone is paired with.
pub(crate) async fn meet(known: &Known, dial: &Dial) -> Result<Met, Reason> {
    let access = Access::Paired { phone: known.phone };
    let link =
        Connection::dial(&known.room, &known.keys, &known.key, &access, &hello()).map_err(broke)?;
    let opening = Opening::paired(known.room, known.phone, known.pass.clone());
    let way = dial(known.relay.clone(), opening).await?;
    Meeting::new(link, way).welcomed(ANSWER_WITHIN).await
}

impl Meeting {
    pub(crate) fn new(link: Connection, way: Way) -> Self {
        Self {
            link: Box::new(link),
            way,
        }
    }

    /// What the computer says next, once it has been sent all there is to say.
    pub(crate) async fn next(&mut self, within: Duration) -> Result<Event, Reason> {
        let event = async {
            loop {
                self.send_all().await?;
                let message = self.way.comes.recv().await.unwrap_or(Err(Reason::Lost))?;
                if let Some(event) = self.link.receive(&message, Instant::now()).map_err(broke)? {
                    return Ok(event);
                }
            }
        };
        timeout(within, event).await.unwrap_or(Err(Reason::Quiet))
    }

    pub(crate) async fn welcomed(mut self, within: Duration) -> Result<Met, Reason> {
        Ok(match self.next(within).await? {
            Event::Welcomed(Welcome::Ready {
                computer,
                may_run,
                paired,
                ..
            }) => Met::Ready(self, Greeting { computer, may_run }, paired),
            Event::Welcomed(Welcome::Declined) => Met::Declined,
            Event::Welcomed(Welcome::Removed) => Met::Removed(self),
            Event::Welcomed(Welcome::UpdatePhone) => Met::UpdatePhone,
            Event::Welcomed(Welcome::UpdateComputer) => Met::UpdateComputer,
            _ => return Err(Reason::Broke),
        })
    }

    async fn send_all(&mut self) -> Result<(), Reason> {
        while let Some(message) = self.link.outgoing(Instant::now()).map_err(broke)? {
            self.way
                .goes
                .send(Bytes::from(message))
                .await
                .map_err(|_| Reason::Lost)?;
        }
        Ok(())
    }

    /// Tells the computer that what this phone kept of it is gone, and waits
    /// for the connection to close behind it.
    pub(crate) async fn erased(mut self) -> Result<(), Reason> {
        self.link.erased().map_err(broke)?;
        let said = async {
            self.send_all().await?;
            drop(self.way.goes);
            while let Some(Ok(_)) = self.way.comes.recv().await {}
            Ok(())
        };
        timeout(FAREWELL_WITHIN, said)
            .await
            .unwrap_or(Err(Reason::Quiet))
    }

    pub(crate) fn into_parts(self) -> (Connection, Way) {
        (*self.link, self.way)
    }
}
