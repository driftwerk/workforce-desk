use std::time::Duration;

use workforce_phone_link::envelope::{Opening, Reason};
use workforce_phone_link::{Access, Connection, Event, Introduction, LinkKeys};

use crate::known::{Code, Known};
use crate::meet::{Greeting, Meeting, Met, hello};
use crate::wire::Dial;

const WORDS_WITHIN: Duration = Duration::from_secs(10);
/// A little longer than a code lasts.
const ALLOWED_WITHIN: Duration = Duration::from_secs(150);

/// Why a code connected nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotPaired {
    /// It ran out or was used.
    Expired,
    /// The person said no on the computer.
    Declined,
    /// The relay, or the computer behind it, can't be reached.
    Unreachable,
    UpdatePhone,
    UpdateComputer,
    Failed,
}

impl From<Reason> for NotPaired {
    fn from(reason: Reason) -> Self {
        match reason {
            Reason::Refused | Reason::Ended => Self::Expired,
            Reason::UpdatePhone => Self::UpdatePhone,
            Reason::UpdateComputer => Self::UpdateComputer,
            Reason::Broke => Self::Failed,
            _ => Self::Unreachable,
        }
    }
}

/// Pairs with the computer that shows `code`, as the phone called `name`.
/// `words` is given the three for the person to compare. Dropped, it gives up.
pub async fn pair(
    code: &Code,
    name: &str,
    dial: &Dial,
    words: impl FnOnce([&'static str; 3]),
) -> Result<(Known, Greeting), NotPaired> {
    let keys = LinkKeys::generate().map_err(|_| NotPaired::Failed)?;
    let access = Access::Offer {
        offer: code.offer,
        secret: code.secret.clone(),
        introduction: Introduction::new(name, None),
    };
    let link = Connection::dial(&code.room, &keys, &code.key, &access, &hello())
        .map_err(|_| NotPaired::Failed)?;
    let opening = Opening::offer(code.room, code.offer, &code.secret);
    let mut meeting = Meeting::new(link, dial(code.relay.clone(), opening).await?);
    match meeting.next(WORDS_WITHIN).await? {
        Event::Words(shown) => words(shown.0),
        _ => return Err(NotPaired::Failed),
    }
    match meeting.welcomed(ALLOWED_WITHIN).await? {
        Met::Ready(_, greeting, Some(paired)) => {
            let known = Known {
                relay: code.relay.clone(),
                room: code.room,
                key: code.key,
                phone: paired.phone,
                pass: paired.pass,
                keys,
            };
            Ok((known, greeting))
        }
        Met::Declined => Err(NotPaired::Declined),
        Met::UpdatePhone => Err(NotPaired::UpdatePhone),
        Met::UpdateComputer => Err(NotPaired::UpdateComputer),
        Met::Ready(..) | Met::Removed(_) => Err(NotPaired::Failed),
    }
}
