//! What Desk and this computer's hub say about the Mac's calendars: the
//! calls the hub queues, and the calendars and events answered, in the
//! hub's own words and shapes.

use std::sync::atomic::{AtomicU8, Ordering};

use chrono::{DateTime, Days, FixedOffset, NaiveDate, NaiveTime, TimeDelta, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const ACCESS_OFF: &str = "Calendar access is off for Desk. Turn it on in System Settings › Privacy & Security › Calendars.";
pub const NO_CALENDAR: &str = "That calendar isn't on this Mac any more.";
pub const NO_EVENT: &str = "That event isn't on this Mac any more.";
pub const READ_ONLY: &str = "That calendar can only be read.";
const NEEDS_TIME: &str = "A new event needs a time.";
const ENDS_FIRST: &str = "An event has to end after it starts.";
const WINDOW_BACKWARDS: &str = "That window ends before it starts.";
const NO_EVENT_NAMED: &str = "That change names an occurrence but no event.";

/// Whether Desk may see this Mac's calendars.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Access {
    Granted,
    /// macOS 14's "Add Events Only": Desk may add events but see none.
    WriteOnly,
    Denied,
    /// The Mac's own settings (whoever manages it) keep every app out.
    Restricted,
    NotAsked,
    /// Not a Mac: there are no such calendars here.
    Unsupported,
}

/// What the person answered when asked, while Desk runs: the system's own
/// status may keep saying they were never asked for a while after.
#[derive(Debug, Default)]
pub struct Answered(AtomicU8);

const UNANSWERED: u8 = 0;
const YES: u8 = 1;
const NO: u8 = 2;

impl Answered {
    pub const fn new() -> Self {
        Self(AtomicU8::new(UNANSWERED))
    }

    pub fn said(&self, granted: bool) {
        self.0
            .store(if granted { YES } else { NO }, Ordering::Release);
    }

    /// Desk's access as the `system` says it, or as the person answered
    /// while it still says they were never asked. Once the system says
    /// anything else the answer is forgotten, so a later revoke or reset
    /// is believed.
    pub fn access(&self, system: Access) -> Access {
        match (system, self.0.load(Ordering::Acquire)) {
            (Access::NotAsked, YES) => Access::Granted,
            (Access::NotAsked, NO) => Access::Denied,
            (Access::NotAsked, _) => Access::NotAsked,
            (other, _) => {
                self.0.store(UNANSWERED, Ordering::Release);
                other
            }
        }
    }
}

/// Whether a store made under `made_under` is made again now Desk's access
/// is `now`, or after it `lapsed` since: one made before Desk was allowed
/// (here, or in System Settings) may keep showing no calendars.
pub fn remade(made_under: Access, lapsed: bool, now: Access) -> bool {
    now == Access::Granted && (lapsed || made_under != Access::Granted)
}

/// What kind of account a calendar is kept in, as the hub groups them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Icloud,
    Google,
    Exchange,
    Caldav,
    Subscribed,
    Local,
    Birthdays,
    Other,
}

/// A calendar's own type, as EventKit says it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CalendarType {
    Local,
    CalDav,
    Exchange,
    Subscription,
    Birthday,
    Other,
}

/// The type of the account a calendar is in, as EventKit says it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceType {
    Local,
    Exchange,
    CalDav,
    MobileMe,
    Subscribed,
    Birthdays,
    Other,
}

impl Kind {
    /// A calendar's kind from its type and its account's: a CalDAV account
    /// called iCloud is iCloud, one named for Google or a Gmail address is
    /// Google.
    pub fn of(calendar: CalendarType, source: SourceType, source_title: &str) -> Self {
        let title = source_title.to_lowercase();
        let google = ["google", "@gmail.com", "@googlemail.com"]
            .iter()
            .any(|w| title.contains(w));
        match (calendar, source) {
            (CalendarType::Birthday, _) | (_, SourceType::Birthdays) => Self::Birthdays,
            (CalendarType::Subscription, _) | (_, SourceType::Subscribed) => Self::Subscribed,
            (CalendarType::Exchange, _) | (_, SourceType::Exchange) => Self::Exchange,
            (CalendarType::Local, _) | (_, SourceType::Local) => Self::Local,
            (_, SourceType::MobileMe) => Self::Icloud,
            (CalendarType::CalDav, _) | (_, SourceType::CalDav) if title == "icloud" => {
                Self::Icloud
            }
            (CalendarType::CalDav, _) | (_, SourceType::CalDav) if google => Self::Google,
            (CalendarType::CalDav, _) | (_, SourceType::CalDav) => Self::Caldav,
            _ => Self::Other,
        }
    }
}

/// One of the Mac's event calendars.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Calendar {
    pub id: String,
    pub name: String,
    /// Its account's name: "iCloud", an address.
    pub source: String,
    pub kind: Kind,
    /// `#rrggbb`, when it has a colour.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub colour: Option<String>,
    pub writable: bool,
}

/// `#rrggbb` of sRGB components from 0 to 1.
pub fn hex([r, g, b]: [f64; 3]) -> String {
    let byte = |c: f64| (c.clamp(0.0, 1.0) * 255.0).round() as u8;
    format!("#{:02x}{:02x}{:02x}", byte(r), byte(g), byte(b))
}

/// When an event is, as EventKit keeps it: an all-day event's instants
/// are its first day's start and its last day's end on this Mac's clock.
#[derive(Debug, Clone, PartialEq)]
pub struct Times {
    pub all_day: bool,
    pub start: DateTime<Utc>,
    pub end: DateTime<Utc>,
    /// The IANA zone a timed event is in; none when it floats.
    pub zone: Option<String>,
}

/// When an event is, as the hub says it: a timed event's instants, or an
/// all-day event's dates with `until` exclusive.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum When {
    Timed {
        start: DateTime<FixedOffset>,
        end: DateTime<FixedOffset>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        zone: Option<String>,
    },
    AllDay {
        date: NaiveDate,
        until: NaiveDate,
    },
}

/// The start of `date` on `local`'s clock: the first hour it has, when a
/// change of clocks skips midnight.
fn midnight<Z: TimeZone>(date: NaiveDate, local: &Z) -> DateTime<Utc> {
    (0..3)
        .find_map(|h| {
            let at = date.and_time(NaiveTime::from_hms_opt(h, 0, 0)?);
            local.from_local_datetime(&at).earliest()
        })
        .map_or_else(|| date.and_time(NaiveTime::MIN).and_utc(), |d| d.to_utc())
}

impl When {
    /// `times` as the hub says them, an all-day event's dates on `local`'s
    /// clock.
    pub fn of<Z: TimeZone>(times: &Times, local: &Z) -> Self {
        if times.all_day {
            let date = times.start.with_timezone(local).date_naive();
            let last = (times.end - TimeDelta::seconds(1))
                .with_timezone(local)
                .date_naive()
                .max(date);
            Self::AllDay {
                date,
                until: last + Days::new(1),
            }
        } else {
            Self::Timed {
                start: times.start.fixed_offset(),
                end: times.end.fixed_offset(),
                zone: times.zone.clone(),
            }
        }
    }

    /// The instants EventKit keeps for it: an all-day event from its first
    /// day's start to its last day's last second on `local`'s clock.
    pub fn times<Z: TimeZone>(&self, local: &Z) -> Result<Times, String> {
        match self {
            Self::Timed { start, end, zone } => (end > start)
                .then(|| Times {
                    all_day: false,
                    start: start.to_utc(),
                    end: end.to_utc(),
                    zone: zone.clone(),
                })
                .ok_or_else(|| ENDS_FIRST.to_string()),
            Self::AllDay { date, until } => (until > date)
                .then(|| Times {
                    all_day: true,
                    start: midnight(*date, local),
                    end: midnight(*until, local) - TimeDelta::seconds(1),
                    zone: None,
                })
                .ok_or_else(|| ENDS_FIRST.to_string()),
        }
    }
}

/// A guest's answer to an invitation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Response {
    Accepted,
    Declined,
    Tentative,
    NeedsAction,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Attendee {
    pub email: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub response: Option<Response>,
}

/// The address of a guest's `mailto:` link; none for any other link.
pub fn email_of(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once(':')?;
    if !scheme.eq_ignore_ascii_case("mailto") {
        return None;
    }
    let address = rest.split('?').next().unwrap_or_default();
    let address = percent_encoding::percent_decode_str(address)
        .decode_utf8()
        .ok()?;
    let address = address.trim();
    address.contains('@').then(|| address.to_string())
}

/// An event (or one occurrence of a repeating one) as read from the Mac.
#[derive(Debug, Clone, PartialEq)]
pub struct Found {
    pub id: String,
    pub uid: Option<String>,
    /// Which occurrence it is, when it repeats or was moved off its series.
    pub occurrence: Option<DateTime<Utc>>,
    pub title: String,
    pub times: Times,
    pub location: Option<String>,
    pub notes: Option<String>,
    pub url: Option<String>,
    pub cancelled: bool,
    /// Its availability is free.
    pub free: bool,
    /// The person, as one of its guests, said no.
    pub declined: bool,
    pub attendees: Vec<Attendee>,
}

/// An event as the hub is told of it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Event {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub occurrence: Option<DateTime<Utc>>,
    pub title: String,
    pub when: When,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    pub busy: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub attendees: Vec<Attendee>,
}

/// The events of `found` the hub is told of: none cancelled, each busy
/// unless it is free or the person said no to it.
pub fn events<Z: TimeZone>(found: Vec<Found>, local: &Z) -> Vec<Event> {
    found
        .into_iter()
        .filter(|f| !f.cancelled)
        .map(|f| Event {
            when: When::of(&f.times, local),
            busy: !f.free && !f.declined,
            id: f.id,
            uid: f.uid,
            occurrence: f.occurrence,
            title: f.title,
            location: f.location,
            notes: f.notes,
            url: f.url,
            attendees: f.attendees,
        })
        .collect()
}

/// Which occurrences a change reaches.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Span {
    This,
    Future,
}

/// An event on the Mac: the whole of it (its first occurrence, for a
/// series), or its occurrence at `at`, which starts at `starts` when the
/// hub last saw it moved off that date.
#[derive(Debug, Clone, PartialEq)]
pub struct Existing {
    pub id: String,
    pub at: Option<DateTime<Utc>>,
    pub starts: Option<DateTime<Utc>>,
}

/// How near an occurrence's date must be to the one asked for.
const SAME_OCCURRENCE: TimeDelta = TimeDelta::seconds(1);
/// How far either side of an occurrence's date it is looked for.
const LOOKED_AROUND: TimeDelta = TimeDelta::days(1);

impl Existing {
    /// Whether the event `id` read, of occurrence `occurrence`, is this one.
    pub fn is(&self, id: &str, occurrence: Option<DateTime<Utc>>) -> bool {
        id == self.id
            && self
                .at
                .is_none_or(|at| occurrence.is_some_and(|o| (o - at).abs() < SAME_OCCURRENCE))
    }

    /// The window an occurrence at `at` is looked for in.
    pub fn around(at: DateTime<Utc>) -> (DateTime<Utc>, DateTime<Utc>) {
        (at - LOOKED_AROUND, at + LOOKED_AROUND)
    }

    /// The windows its occurrence is looked for in, in turn: around its
    /// date, then around where it was moved to.
    pub fn windows(&self) -> Vec<(DateTime<Utc>, DateTime<Utc>)> {
        self.at
            .into_iter()
            .chain(
                self.starts
                    .filter(|s| self.at.is_some_and(|at| (*s - at).abs() >= LOOKED_AROUND)),
            )
            .map(Self::around)
            .collect()
    }
}

/// An event made, or changed, on calendar `calendar`: only what is said
/// changes.
#[derive(Debug, Clone, PartialEq)]
pub struct Save {
    pub calendar: String,
    /// None for a new one.
    pub event: Option<Existing>,
    pub span: Span,
    pub title: Option<String>,
    pub times: Option<Times>,
    pub notes: Option<String>,
    pub location: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Remove {
    pub calendar: String,
    pub event: Existing,
    pub span: Span,
}

/// One call the hub queued.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Call {
    pub id: String,
    /// How long the hub still waits for its answer, in milliseconds.
    #[serde(default)]
    pub left_ms: Option<Value>,
    #[serde(flatten)]
    pub op: Op,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Op {
    Calendars,
    Events {
        calendar: String,
        from: DateTime<FixedOffset>,
        to: DateTime<FixedOffset>,
    },
    Save(SaveCall),
    Remove(RemoveCall),
}

impl Op {
    /// The call's name, as the hub says it.
    pub const fn name(&self) -> &'static str {
        match self {
            Self::Calendars => "calendars",
            Self::Events { .. } => "events",
            Self::Save(_) => "save",
            Self::Remove(_) => "remove",
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct SaveCall {
    calendar: String,
    event: Option<String>,
    occurrence: Option<DateTime<FixedOffset>>,
    starts: Option<DateTime<FixedOffset>>,
    span: Span,
    title: Option<String>,
    when: Option<When>,
    notes: Option<String>,
    location: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RemoveCall {
    calendar: String,
    event: String,
    occurrence: Option<DateTime<FixedOffset>>,
    starts: Option<DateTime<FixedOffset>>,
    span: Span,
}

/// The event a call names, of `event`, `occurrence` and where that
/// occurrence `starts` now.
fn existing(
    event: Option<String>,
    occurrence: Option<DateTime<FixedOffset>>,
    starts: Option<DateTime<FixedOffset>>,
) -> Result<Option<Existing>, String> {
    match (event, occurrence) {
        (None, None) => Ok(None),
        (None, Some(_)) => Err(NO_EVENT_NAMED.to_string()),
        (Some(id), at) => Ok(Some(Existing {
            id,
            at: at.map(|a| a.to_utc()),
            starts: at.and(starts).map(|s| s.to_utc()),
        })),
    }
}

impl SaveCall {
    pub fn save<Z: TimeZone>(self, local: &Z) -> Result<Save, String> {
        let event = existing(self.event, self.occurrence, self.starts)?;
        if event.is_none() && self.when.is_none() {
            return Err(NEEDS_TIME.to_string());
        }
        Ok(Save {
            calendar: self.calendar,
            event,
            span: self.span,
            title: self.title,
            times: self.when.map(|w| w.times(local)).transpose()?,
            notes: self.notes,
            location: self.location,
        })
    }
}

impl RemoveCall {
    pub fn remove(self) -> Result<Remove, String> {
        let event =
            existing(Some(self.event), self.occurrence, self.starts)?.ok_or(NO_EVENT_NAMED)?;
        Ok(Remove {
            calendar: self.calendar,
            event,
            span: self.span,
        })
    }
}

/// An events call's window, or why it can't be read.
pub fn window(
    from: DateTime<FixedOffset>,
    to: DateTime<FixedOffset>,
) -> Result<(DateTime<Utc>, DateTime<Utc>), String> {
    (to > from)
        .then(|| (from.to_utc(), to.to_utc()))
        .ok_or_else(|| WINDOW_BACKWARDS.to_string())
}
