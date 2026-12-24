//! The Mac's calendars through EventKit, in Desk's own process. Its event
//! store belongs to one thread of its own, which runs each call in turn.

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};

use block2::RcBlock;
use chrono::{DateTime, Utc};
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::Bool;
use objc2_core_graphics::{CGColor, CGColorRenderingIntent, CGColorSpace, kCGColorSpaceSRGB};
use objc2_event_kit::{
    EKAuthorizationStatus, EKCalendar, EKCalendarType, EKEntityType, EKEvent, EKEventAvailability,
    EKEventStatus, EKEventStore, EKEventStoreChangedNotification, EKParticipant,
    EKParticipantStatus, EKSourceType, EKSpan,
};
use objc2_foundation::{
    NSArray, NSDate, NSError, NSNotification, NSNotificationCenter, NSOperatingSystemVersion,
    NSProcessInfo, NSString, NSTimeZone,
};
use tokio::sync::oneshot;

use super::Store;
use super::protocol::{
    ACCESS_OFF, Access, Answered, Attendee, Calendar, CalendarType, Existing, Found, Kind,
    NO_CALENDAR, NO_EVENT, READ_ONLY, Remove, Response, Save, SourceType, Span, Times, email_of,
    hex, remade,
};

const UNREACHED: &str = "Desk couldn't reach this Mac's calendars.";
const NEVER_ANSWERED: &str = "EventKit never answered Desk's question.";

type Job = Box<dyn FnOnce(&EKEventStore) + Send>;

/// The Mac's event store, on its own thread.
pub struct EventKit {
    jobs: mpsc::Sender<Job>,
}

/// What the person answered when Desk asked, as EventKit's completion
/// said it.
static ANSWERED: Answered = Answered::new();

/// Whether Desk may see the Mac's events: write-only access (macOS 14)
/// lets it see none.
pub fn status() -> Access {
    // SAFETY: a class method that only reads Desk's authorization.
    let said = unsafe { EKEventStore::authorizationStatusForEntityType(EKEntityType::Event) };
    let system = match said {
        EKAuthorizationStatus::FullAccess => Access::Granted,
        EKAuthorizationStatus::WriteOnly => Access::WriteOnly,
        EKAuthorizationStatus::NotDetermined => Access::NotAsked,
        EKAuthorizationStatus::Restricted => Access::Restricted,
        _ => Access::Denied,
    };
    ANSWERED.access(system)
}

impl EventKit {
    /// The store, `changed` run each time EventKit says its calendars or
    /// events changed (or Desk's access to them).
    pub fn new(changed: impl Fn() + Send + Sync + 'static) -> Self {
        let (jobs, taken) = mpsc::channel::<Job>();
        if let Err(e) = std::thread::Builder::new()
            .name("desk-calendars".into())
            .spawn(move || serve(&taken, changed))
        {
            tracing::warn!(error = %e, "the Mac's calendars' thread couldn't start");
        }
        Self { jobs }
    }

    /// `job` run on the store's thread: what it returns.
    async fn run<T: Send + 'static>(
        &self,
        job: impl FnOnce(&EKEventStore) -> T + Send + 'static,
    ) -> Result<T, String> {
        let (tx, rx) = oneshot::channel();
        self.jobs
            .send(Box::new(move |store| {
                let _ = tx.send(job(store));
            }))
            .map_err(|_| UNREACHED.to_string())?;
        rx.await.map_err(|_| UNREACHED.to_string())
    }
}

/// `read`, unless Desk lost full access while it ran: then EventKit's
/// empty answer isn't the calendars' truth.
fn still_allowed<T>(read: T) -> Result<T, String> {
    match status() {
        Access::Granted => Ok(read),
        _ => Err(ACCESS_OFF.to_string()),
    }
}

/// The store's thread: EventKit's changes told, each job run in turn.
fn serve(jobs: &mpsc::Receiver<Job>, changed: impl Fn() + Send + Sync + 'static) {
    let lapsed = Arc::new(AtomicBool::new(false));
    let lapsing = Arc::clone(&lapsed);
    let told: RcBlock<dyn Fn(NonNull<NSNotification>)> =
        RcBlock::new(move |_: NonNull<NSNotification>| {
            if status() != Access::Granted {
                lapsing.store(true, Ordering::Release);
            }
            changed();
        });
    let center = NSNotificationCenter::defaultCenter();
    // SAFETY: EventKit's own notification name; the block only runs
    // `changed`, which may run on any thread, and is kept by the center.
    let _observer = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(EKEventStoreChangedNotification),
            None,
            None,
            &told,
        )
    };
    // SAFETY: a new store, which never asks the person anything, its
    // accounts read again where they may be out of date.
    let made = || unsafe {
        let store = EKEventStore::new();
        store.refreshSourcesIfNecessary();
        store
    };
    let (mut store, mut made_under) = (made(), status());
    for job in jobs {
        let now = status();
        if remade(made_under, lapsed.swap(false, Ordering::AcqRel), now) {
            tracing::info!(was = ?made_under, "the Mac's calendars are read afresh now Desk may see them");
            store = made();
        }
        made_under = now;
        if catch_unwind(AssertUnwindSafe(|| autoreleasepool(|_| job(&store)))).is_err() {
            tracing::warn!("a call on the Mac's calendars failed");
        }
    }
}

/// What EventKit said when the person answered: whether they allowed it,
/// and its error's domain and code.
struct Said {
    granted: bool,
    error: Option<(String, isize)>,
}

/// Whether this Mac asks for full access to events (macOS 14 and later).
fn asks_full_access() -> bool {
    NSProcessInfo::processInfo().isOperatingSystemAtLeastVersion(NSOperatingSystemVersion {
        majorVersion: 14,
        minorVersion: 0,
        patchVersion: 0,
    })
}

/// Asks the person for Desk to see their events: macOS 14's full access,
/// or macOS 13's access.
#[allow(deprecated)]
fn ask_for_events(store: &EKEventStore, done: &RcBlock<dyn Fn(Bool, *mut NSError)>) {
    let done = RcBlock::as_ptr(done);
    // SAFETY: `done` is a valid block for the call; EventKit copies it.
    unsafe {
        if asks_full_access() {
            store.requestFullAccessToEventsWithCompletion(done);
        } else {
            store.requestAccessToEntityType_completion(EKEntityType::Event, done);
        }
    }
}

fn instant(date: &NSDate) -> DateTime<Utc> {
    DateTime::from_timestamp_millis((date.timeIntervalSince1970() * 1000.0).round() as i64)
        .unwrap_or_default()
}

fn date(at: DateTime<Utc>) -> Retained<NSDate> {
    NSDate::dateWithTimeIntervalSince1970(at.timestamp_millis() as f64 / 1000.0)
}

/// Text EventKit keeps, none when empty.
fn text(s: Option<Retained<NSString>>) -> Option<String> {
    s.map(|s| s.to_string()).filter(|s| !s.is_empty())
}

/// `s` for EventKit to keep, none when empty.
fn kept(s: &str) -> Option<Retained<NSString>> {
    (!s.is_empty()).then(|| NSString::from_str(s))
}

/// `colour`'s sRGB components.
fn srgb(colour: &CGColor) -> Option<[f64; 3]> {
    // SAFETY: a constant CoreGraphics defines.
    let space = CGColorSpace::with_name(Some(unsafe { kCGColorSpaceSRGB }))?;
    // SAFETY: both are valid; no options are given.
    let matched = unsafe {
        CGColor::new_copy_by_matching_to_color_space(
            Some(&space),
            CGColorRenderingIntent::RenderingIntentDefault,
            Some(colour),
            None,
        )
    }?;
    let n = CGColor::number_of_components(Some(&matched));
    let parts = CGColor::components(Some(&matched));
    if n < 3 || parts.is_null() {
        return None;
    }
    // SAFETY: CoreGraphics points at the colour's `n` components, which
    // live as long as `matched`.
    let parts = unsafe { std::slice::from_raw_parts(parts, n) };
    Some([parts[0], parts[1], parts[2]])
}

fn calendar_type(t: EKCalendarType) -> CalendarType {
    match t {
        EKCalendarType::Local => CalendarType::Local,
        EKCalendarType::CalDAV => CalendarType::CalDav,
        EKCalendarType::Exchange => CalendarType::Exchange,
        EKCalendarType::Subscription => CalendarType::Subscription,
        EKCalendarType::Birthday => CalendarType::Birthday,
        _ => CalendarType::Other,
    }
}

fn source_type(t: EKSourceType) -> SourceType {
    match t {
        EKSourceType::Local => SourceType::Local,
        EKSourceType::Exchange => SourceType::Exchange,
        EKSourceType::CalDAV => SourceType::CalDav,
        EKSourceType::MobileMe => SourceType::MobileMe,
        EKSourceType::Subscribed => SourceType::Subscribed,
        EKSourceType::Birthdays => SourceType::Birthdays,
        _ => SourceType::Other,
    }
}

fn calendar_of(c: &EKCalendar) -> Calendar {
    // SAFETY: getters of a calendar of the store, on its thread.
    unsafe {
        let (source, source_kind) = c.source().map_or((String::new(), SourceType::Other), |s| {
            (s.title().to_string(), source_type(s.sourceType()))
        });
        Calendar {
            id: c.calendarIdentifier().to_string(),
            name: c.title().to_string(),
            kind: Kind::of(calendar_type(c.r#type()), source_kind, &source),
            source,
            colour: c.CGColor().and_then(|c| srgb(&c)).map(hex),
            writable: c.allowsContentModifications(),
        }
    }
}

fn response(status: EKParticipantStatus) -> Option<Response> {
    match status {
        EKParticipantStatus::Accepted => Some(Response::Accepted),
        EKParticipantStatus::Declined => Some(Response::Declined),
        EKParticipantStatus::Tentative => Some(Response::Tentative),
        EKParticipantStatus::Pending => Some(Response::NeedsAction),
        _ => None,
    }
}

fn attendee(p: &EKParticipant) -> Option<Attendee> {
    // SAFETY: getters of a participant of an event of the store.
    unsafe {
        Some(Attendee {
            email: email_of(&p.URL().absoluteString()?.to_string())?,
            name: text(p.name()),
            response: response(p.participantStatus()),
        })
    }
}

fn found(e: &EKEvent) -> Option<Found> {
    // SAFETY: getters of an event of the store, on its thread.
    unsafe {
        let attendees = e.attendees().map(|a| a.to_vec()).unwrap_or_default();
        let repeats = e.hasRecurrenceRules() || e.isDetached();
        Some(Found {
            id: e.eventIdentifier()?.to_string(),
            uid: text(e.calendarItemExternalIdentifier()),
            occurrence: repeats
                .then(|| e.occurrenceDate())
                .flatten()
                .map(|d| instant(&d)),
            title: e.title().to_string(),
            times: Times {
                all_day: e.isAllDay(),
                start: instant(&e.startDate()),
                end: instant(&e.endDate()),
                zone: e.timeZone().map(|z| z.name().to_string()),
            },
            location: text(e.location()),
            notes: text(e.notes()),
            url: e.URL().and_then(|u| text(u.absoluteString())),
            cancelled: e.status() == EKEventStatus::Canceled,
            free: e.availability() == EKEventAvailability::Free,
            declined: attendees.iter().any(|p| {
                p.isCurrentUser() && p.participantStatus() == EKParticipantStatus::Declined
            }),
            attendees: attendees.iter().filter_map(|p| attendee(p)).collect(),
        })
    }
}

fn calendar_in(store: &EKEventStore, id: &str) -> Result<Retained<EKCalendar>, String> {
    // SAFETY: a lookup in the store, on its thread.
    unsafe { store.calendarWithIdentifier(&NSString::from_str(id)) }
        .ok_or_else(|| NO_CALENDAR.to_string())
}

fn writable(store: &EKEventStore, id: &str) -> Result<Retained<EKCalendar>, String> {
    let calendar = calendar_in(store, id)?;
    // SAFETY: a getter of a calendar of the store.
    if unsafe { calendar.allowsContentModifications() } {
        Ok(calendar)
    } else {
        Err(READ_ONLY.to_string())
    }
}

fn events_in(
    store: &EKEventStore,
    calendar: &EKCalendar,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Retained<NSArray<EKEvent>> {
    let calendars = NSArray::from_slice(&[calendar]);
    // SAFETY: the store's own predicate, searched in the store.
    unsafe {
        let predicate = store.predicateForEventsWithStartDate_endDate_calendars(
            &date(from),
            &date(to),
            Some(&calendars),
        );
        store.eventsMatchingPredicate(&predicate)
    }
}

/// `event` on `calendar`: the whole of it, or its occurrence asked for.
fn event_in(
    store: &EKEventStore,
    calendar: &EKCalendar,
    event: &Existing,
) -> Result<Retained<EKEvent>, String> {
    // SAFETY: lookups in the store and getters of what they find.
    unsafe {
        let found = match event.at {
            None => store.eventWithIdentifier(&NSString::from_str(&event.id)),
            Some(_) => event.windows().into_iter().find_map(|(from, to)| {
                events_in(store, calendar, from, to).iter().find(|e| {
                    e.eventIdentifier().is_some_and(|id| {
                        event.is(&id.to_string(), e.occurrenceDate().map(|d| instant(&d)))
                    })
                })
            }),
        };
        let on = calendar.calendarIdentifier();
        found
            .filter(|e| e.calendar().is_some_and(|c| c.calendarIdentifier() == on))
            .ok_or_else(|| NO_EVENT.to_string())
    }
}

fn span(span: Span) -> EKSpan {
    match span {
        Span::This => EKSpan::ThisEvent,
        Span::Future => EKSpan::FutureEvents,
    }
}

fn failed(e: &NSError) -> String {
    format!(
        "This Mac's Calendar didn't do it: {}",
        e.localizedDescription()
    )
}

/// When `event` is: a timed one's zone kept unless one is said.
fn set_times(event: &EKEvent, times: &Times) -> Result<(), String> {
    let zone = match (&times.zone, times.all_day) {
        (Some(z), false) => Some(
            NSTimeZone::timeZoneWithName(&NSString::from_str(z))
                .ok_or_else(|| format!("This Mac doesn't know the time zone {z}."))?,
        ),
        _ => None,
    };
    // SAFETY: setters of an event of the store, on its thread.
    unsafe {
        event.setAllDay(times.all_day);
        if times.all_day || zone.is_some() {
            event.setTimeZone(zone.as_deref());
        }
        event.setStartDate(Some(&date(times.start)));
        event.setEndDate(Some(&date(times.end)));
    }
    Ok(())
}

fn saved(store: &EKEventStore, save: &Save) -> Result<String, String> {
    let calendar = writable(store, &save.calendar)?;
    let event = match &save.event {
        Some(existing) => event_in(store, &calendar, existing)?,
        // SAFETY: a new event of the store, on its calendar.
        None => unsafe {
            let event = EKEvent::eventWithEventStore(store);
            event.setCalendar(Some(&calendar));
            event
        },
    };
    if let Some(times) = &save.times {
        set_times(&event, times)?;
    }
    // SAFETY: setters of an event of the store, then saved in it.
    unsafe {
        if let Some(title) = &save.title {
            event.setTitle(Some(&NSString::from_str(title)));
        }
        if let Some(notes) = &save.notes {
            event.setNotes(kept(notes).as_deref());
        }
        if let Some(location) = &save.location {
            event.setLocation(kept(location).as_deref());
        }
        store
            .saveEvent_span_commit_error(&event, span(save.span), true)
            .map_err(|e| failed(&e))?;
        event
            .eventIdentifier()
            .map(|id| id.to_string())
            .ok_or_else(|| "This Mac's Calendar saved it without an id.".to_string())
    }
}

fn removed(store: &EKEventStore, remove: &Remove) -> Result<(), String> {
    let calendar = writable(store, &remove.calendar)?;
    let event = event_in(store, &calendar, &remove.event)?;
    // SAFETY: an event of the store, removed from it.
    unsafe { store.removeEvent_span_commit_error(&event, span(remove.span), true) }
        .map_err(|e| failed(&e))
}

impl Store for EventKit {
    fn access(&self) -> Access {
        status()
    }

    async fn request(&self) -> Access {
        let (tx, rx) = oneshot::channel::<Said>();
        let asked = self
            .run(move |store| {
                let tx = Mutex::new(Some(tx));
                let done: RcBlock<dyn Fn(Bool, *mut NSError)> =
                    RcBlock::new(move |granted: Bool, error: *mut NSError| {
                        // SAFETY: EventKit's error, when there is one, lives
                        // while its completion runs.
                        let error =
                            unsafe { error.as_ref() }.map(|e| (e.domain().to_string(), e.code()));
                        if granted.as_bool() || error.is_none() {
                            ANSWERED.said(granted.as_bool());
                        }
                        if let Some(tx) = tx.lock().unwrap_or_else(|e| e.into_inner()).take() {
                            let _ = tx.send(Said {
                                granted: granted.as_bool(),
                                error,
                            });
                        }
                    });
                ask_for_events(store, &done);
            })
            .await;
        let said = match asked {
            Ok(()) => rx.await.map_err(|_| NEVER_ANSWERED.to_string()),
            Err(why) => Err(why),
        };
        let now = status();
        match said {
            Ok(Said { granted, error }) => tracing::info!(
                granted,
                error_domain = error.as_ref().map(|(d, _)| d.as_str()),
                error_code = error.as_ref().map(|(_, c)| *c),
                access = ?now,
                "the person answered whether Desk may see this Mac's calendars"
            ),
            Err(why) => {
                tracing::warn!(why, access = ?now, "Desk couldn't ask to see this Mac's calendars")
            }
        }
        now
    }

    async fn calendars(&self) -> Result<Vec<Calendar>, String> {
        self.run(|store| {
            // SAFETY: the store's accounts and event calendars, on its
            // thread.
            let (sources, calendars) = unsafe {
                (
                    store.sources().count(),
                    store.calendarsForEntityType(EKEntityType::Event),
                )
            };
            tracing::info!(
                sources,
                calendars = calendars.count(),
                "this Mac's calendars were read"
            );
            still_allowed(calendars.iter().map(|c| calendar_of(&c)).collect())
        })
        .await?
    }

    async fn events(
        &self,
        calendar: String,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
    ) -> Result<Vec<Found>, String> {
        self.run(move |store| {
            let calendar = calendar_in(store, &calendar)?;
            still_allowed(
                events_in(store, &calendar, from, to)
                    .iter()
                    .filter_map(|e| found(&e))
                    .collect(),
            )
        })
        .await?
    }

    async fn save(&self, save: Save) -> Result<String, String> {
        self.run(move |store| saved(store, &save)).await?
    }

    async fn remove(&self, remove: Remove) -> Result<(), String> {
        self.run(move |store| removed(store, &remove)).await?
    }
}
