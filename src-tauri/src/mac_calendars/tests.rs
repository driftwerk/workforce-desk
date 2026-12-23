use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::{DateTime, FixedOffset, NaiveDate, TimeZone, Utc};
use serde_json::{Value, json};
use tokio::sync::{Notify, mpsc, watch};

use super::courier::{Ends, Pace, carry, run};
use super::protocol::*;
use super::{Calendars, Store};
use crate::broker::{Answer, Unanswered};
use crate::crew_relay::Timing;

const A: &str = "0f0e0d0c-0b0a-4909-8807-0605040302aa";
const B: &str = "0f0e0d0c-0b0a-4909-8807-0605040302bb";

fn at(s: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(s).unwrap().to_utc()
}

fn day(s: &str) -> NaiveDate {
    s.parse().unwrap()
}

/// A clock five hours behind UTC, which the tests' all-day dates are read
/// on.
fn new_york() -> FixedOffset {
    FixedOffset::west_opt(5 * 3600).unwrap()
}

fn timed(start: &str, end: &str) -> Times {
    Times {
        all_day: false,
        start: at(start),
        end: at(end),
        zone: Some("Europe/London".into()),
    }
}

fn found(id: &str) -> Found {
    Found {
        id: id.into(),
        uid: Some(format!("{id}@example.org")),
        occurrence: None,
        title: id.into(),
        times: timed("2026-12-22T11:00:00Z", "2026-12-22T12:00:00Z"),
        location: None,
        notes: None,
        url: None,
        cancelled: false,
        free: false,
        declined: false,
        attendees: Vec::new(),
    }
}

fn work() -> Calendar {
    Calendar {
        id: "work-id".into(),
        name: "Work".into(),
        source: "iCloud".into(),
        kind: Kind::Icloud,
        colour: Some("#1badf8".into()),
        writable: true,
    }
}

/// A calendar and the window of its events asked for.
type Asked = (String, DateTime<Utc>, DateTime<Utc>);

/// The Mac's calendars for tests: what the person said when asked, and
/// what each call was given.
struct Fake {
    access: Mutex<Access>,
    /// What the person says when asked.
    says: Access,
    asked: Mutex<usize>,
    listed: Mutex<usize>,
    calendars: Vec<Calendar>,
    events: Vec<Found>,
    windows: Mutex<Vec<Asked>>,
    saved: Mutex<Vec<Save>>,
    removed: Mutex<Vec<Remove>>,
    fails: Option<&'static str>,
    /// Whether Desk's access is turned off while the calendars are read.
    revoked_on_read: bool,
}

impl Fake {
    fn new(access: Access) -> Self {
        Self {
            access: Mutex::new(access),
            says: Access::Granted,
            asked: Mutex::new(0),
            listed: Mutex::new(0),
            calendars: vec![work()],
            events: Vec::new(),
            windows: Mutex::new(Vec::new()),
            saved: Mutex::new(Vec::new()),
            removed: Mutex::new(Vec::new()),
            fails: None,
            revoked_on_read: false,
        }
    }

    fn outcome<T>(&self, ok: T) -> Result<T, String> {
        self.fails.map_or(Ok(ok), |f| Err(f.to_string()))
    }
}

impl Store for Fake {
    fn access(&self) -> Access {
        *self.access.lock().unwrap()
    }

    async fn request(&self) -> Access {
        *self.asked.lock().unwrap() += 1;
        *self.access.lock().unwrap() = self.says;
        self.says
    }

    async fn calendars(&self) -> Result<Vec<Calendar>, String> {
        *self.listed.lock().unwrap() += 1;
        if self.revoked_on_read {
            *self.access.lock().unwrap() = Access::Denied;
            return Err(ACCESS_OFF.to_string());
        }
        self.outcome(self.calendars.clone())
    }

    async fn events(
        &self,
        calendar: String,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
    ) -> Result<Vec<Found>, String> {
        self.windows.lock().unwrap().push((calendar, from, to));
        self.outcome(self.events.clone())
    }

    async fn save(&self, save: Save) -> Result<String, String> {
        self.saved.lock().unwrap().push(save);
        self.outcome("saved-id".into())
    }

    async fn remove(&self, remove: Remove) -> Result<(), String> {
        self.removed.lock().unwrap().push(remove);
        self.outcome(())
    }
}

fn op(v: Value) -> Op {
    let mut v = v;
    v["id"] = json!(A);
    serde_json::from_value::<Call>(v).unwrap().op
}

async fn carried(store: &Fake, v: Value) -> Value {
    carry(store, op(v), &new_york()).await
}

mod shapes {
    use super::*;

    #[test]
    fn a_calendar_s_kind_comes_from_its_type_and_its_account() {
        use CalendarType as C;
        use SourceType as S;
        for (calendar, source, title, kind) in [
            (C::CalDav, S::CalDav, "iCloud", Kind::Icloud),
            (C::CalDav, S::MobileMe, "Mine", Kind::Icloud),
            (C::CalDav, S::CalDav, "me@gmail.com", Kind::Google),
            (C::CalDav, S::CalDav, "Google", Kind::Google),
            (C::CalDav, S::CalDav, "Fastmail", Kind::Caldav),
            (C::Exchange, S::Exchange, "Work", Kind::Exchange),
            (C::Subscription, S::Subscribed, "Other", Kind::Subscribed),
            (C::Subscription, S::CalDav, "iCloud", Kind::Subscribed),
            (C::Local, S::Local, "On My Mac", Kind::Local),
            (C::Birthday, S::Birthdays, "Other", Kind::Birthdays),
            (C::Other, S::Other, "", Kind::Other),
        ] {
            assert_eq!(Kind::of(calendar, source, title), kind, "{title}");
        }
        assert_eq!(serde_json::to_value(Kind::Icloud).unwrap(), "icloud");
        assert_eq!(serde_json::to_value(Kind::Caldav).unwrap(), "caldav");
    }

    #[test]
    fn the_person_s_answer_counts_while_the_system_still_says_they_were_never_asked() {
        let answered = Answered::new();
        assert_eq!(answered.access(Access::NotAsked), Access::NotAsked);
        answered.said(true);
        assert_eq!(answered.access(Access::NotAsked), Access::Granted);
        answered.said(false);
        assert_eq!(answered.access(Access::NotAsked), Access::Denied);
    }

    #[test]
    fn the_system_s_word_wins_once_it_caught_up_so_a_revoke_or_reset_is_believed() {
        for access in [
            Access::Granted,
            Access::WriteOnly,
            Access::Denied,
            Access::Restricted,
        ] {
            let answered = Answered::new();
            answered.said(true);
            assert_eq!(answered.access(access), access, "{access:?}");
            assert_eq!(
                answered.access(Access::NotAsked),
                Access::NotAsked,
                "{access:?}"
            );
        }
    }

    #[test]
    fn the_store_is_made_again_once_desk_may_see_the_calendars() {
        for before in [
            Access::NotAsked,
            Access::WriteOnly,
            Access::Denied,
            Access::Restricted,
        ] {
            assert!(remade(before, false, Access::Granted), "{before:?}");
            assert!(!remade(before, false, before), "{before:?}");
            assert!(!remade(before, true, before), "{before:?}");
            assert!(!remade(Access::Granted, true, before), "{before:?}");
        }
        assert!(!remade(Access::Granted, false, Access::Granted));
        assert!(remade(Access::Granted, true, Access::Granted));
    }

    #[test]
    fn a_colour_is_said_as_rrggbb() {
        assert_eq!(hex([1.0, 0.5, 0.0]), "#ff8000");
        assert_eq!(hex([-0.2, 1.4, 0.1]), "#00ff1a");
    }

    #[test]
    fn an_all_day_event_is_its_days_with_until_exclusive_on_this_mac_s_clock() {
        let ny = new_york();
        let event_kit = Times {
            all_day: true,
            start: ny.with_ymd_and_hms(2026, 12, 24, 0, 0, 0).unwrap().to_utc(),
            end: ny
                .with_ymd_and_hms(2026, 12, 25, 23, 59, 59)
                .unwrap()
                .to_utc(),
            zone: None,
        };
        let when = When::AllDay {
            date: day("2026-12-24"),
            until: day("2026-12-26"),
        };
        assert_eq!(When::of(&event_kit, &ny), when);
        let to_midnight = Times {
            end: ny.with_ymd_and_hms(2026, 12, 26, 0, 0, 0).unwrap().to_utc(),
            ..event_kit.clone()
        };
        assert_eq!(When::of(&to_midnight, &ny), when);
        assert_eq!(when.times(&ny).unwrap(), event_kit);
        assert_eq!(
            serde_json::to_value(&when).unwrap(),
            json!({"date": "2026-12-24", "until": "2026-12-26"})
        );
    }

    #[test]
    fn a_timed_event_is_its_instants_and_its_zone() {
        let times = timed("2026-12-22T11:00:00Z", "2026-12-22T12:30:00Z");
        let when = When::of(&times, &new_york());
        assert_eq!(
            serde_json::to_value(&when).unwrap(),
            json!({"start": "2026-12-22T11:00:00Z", "end": "2026-12-22T12:30:00Z", "zone": "Europe/London"})
        );
        assert_eq!(when.times(&new_york()).unwrap(), times);
        let floating = Times {
            zone: None,
            ..times
        };
        assert!(serde_json::to_value(When::of(&floating, &new_york())).unwrap()["zone"].is_null());
    }

    #[test]
    fn an_event_ends_after_it_starts() {
        let backwards: When = serde_json::from_value(
            json!({"start": "2026-12-22T12:00:00Z", "end": "2026-12-22T12:00:00Z"}),
        )
        .unwrap();
        assert!(backwards.times(&new_york()).is_err());
        let days: When =
            serde_json::from_value(json!({"date": "2026-12-22", "until": "2026-12-22"})).unwrap();
        assert!(days.times(&new_york()).is_err());
    }

    #[test]
    fn a_guest_is_their_mailto_address() {
        assert_eq!(
            email_of("mailto:ada@example.org").as_deref(),
            Some("ada@example.org")
        );
        assert_eq!(
            email_of("MAILTO:ada%40example.org?subject=x").as_deref(),
            Some("ada@example.org")
        );
        assert_eq!(email_of("urn:uuid:1234"), None);
        assert_eq!(email_of("mailto:"), None);
    }

    #[test]
    fn an_occurrence_is_its_event_s_at_its_date() {
        let whole = Existing {
            id: "e1".into(),
            at: None,
            starts: None,
        };
        let one = Existing {
            id: "e1".into(),
            at: Some(at("2026-12-22T11:00:00Z")),
            starts: None,
        };
        assert!(whole.is("e1", None));
        assert!(whole.is("e1", Some(at("2026-12-29T11:00:00Z"))));
        assert!(!whole.is("e2", None));
        assert!(one.is("e1", Some(at("2026-12-22T11:00:00.400Z"))));
        assert!(!one.is("e1", Some(at("2026-12-29T11:00:00Z"))));
        assert!(!one.is("e1", None));
        assert_eq!(
            Existing::around(at("2026-12-22T11:00:00Z")),
            (at("2026-12-21T11:00:00Z"), at("2026-12-23T11:00:00Z"))
        );
        assert_eq!(
            one.windows(),
            [Existing::around(at("2026-12-22T11:00:00Z"))]
        );
        assert!(whole.windows().is_empty());
        let moved = Existing {
            starts: Some(at("2027-01-05T11:00:00Z")),
            ..one.clone()
        };
        assert_eq!(
            moved.windows(),
            [
                Existing::around(at("2026-12-22T11:00:00Z")),
                Existing::around(at("2027-01-05T11:00:00Z")),
            ],
            "one moved weeks off its date is looked for where it is now, too"
        );
        let nudged = Existing {
            starts: Some(at("2026-12-22T15:00:00Z")),
            ..one
        };
        assert_eq!(
            nudged.windows().len(),
            1,
            "a nudge is already in the first window"
        );
    }

    #[test]
    fn each_call_is_read_by_its_op() {
        let calls: Vec<Call> = serde_json::from_value(json!([
            {"id": A, "leftMs": 25000, "op": "calendars"},
            {"id": B, "op": "events", "calendar": "c", "from": "2026-12-21T00:00:00Z", "to": "2026-12-28T00:00:00+01:00"},
            {"id": A, "op": "save", "calendar": "c", "span": "this", "title": "Lunch",
             "when": {"date": "2026-12-22", "until": "2026-12-23"}},
            {"id": B, "op": "remove", "calendar": "c", "event": "e1", "occurrence": "2026-12-22T11:00:00Z", "span": "future"},
        ]))
        .unwrap();
        assert_eq!(calls[0].left_ms, Some(json!(25000)));
        assert!(matches!(calls[0].op, Op::Calendars));
        assert!(matches!(&calls[1].op, Op::Events { calendar, .. } if calendar == "c"));
        assert!(matches!(calls[2].op, Op::Save(_)));
        assert!(matches!(calls[3].op, Op::Remove(_)));
        assert!(
            serde_json::from_value::<Call>(json!({"id": A, "op": "drop", "calendar": "c"}))
                .is_err()
        );
    }

    #[test]
    fn the_events_told_are_those_not_cancelled_and_busy_unless_free_or_declined() {
        let repeating = Found {
            occurrence: Some(at("2026-12-22T11:00:00Z")),
            location: Some("Room 2".into()),
            attendees: vec![Attendee {
                email: "ada@example.org".into(),
                name: Some("Ada".into()),
                response: Some(Response::NeedsAction),
            }],
            ..found("standup")
        };
        let told = events(
            vec![
                repeating,
                Found {
                    cancelled: true,
                    ..found("off")
                },
                Found {
                    free: true,
                    ..found("free")
                },
                Found {
                    declined: true,
                    ..found("no")
                },
            ],
            &new_york(),
        );
        assert_eq!(
            serde_json::to_value(&told).unwrap(),
            json!([
                {"id": "standup", "uid": "standup@example.org", "occurrence": "2026-12-22T11:00:00Z",
                 "title": "standup",
                 "when": {"start": "2026-12-22T11:00:00Z", "end": "2026-12-22T12:00:00Z", "zone": "Europe/London"},
                 "location": "Room 2", "busy": true,
                 "attendees": [{"email": "ada@example.org", "name": "Ada", "response": "needsAction"}]},
                {"id": "free", "uid": "free@example.org", "title": "free",
                 "when": {"start": "2026-12-22T11:00:00Z", "end": "2026-12-22T12:00:00Z", "zone": "Europe/London"},
                 "busy": false},
                {"id": "no", "uid": "no@example.org", "title": "no",
                 "when": {"start": "2026-12-22T11:00:00Z", "end": "2026-12-22T12:00:00Z", "zone": "Europe/London"},
                 "busy": false},
            ])
        );
    }
}

mod carrying {
    use super::*;

    #[tokio::test]
    async fn the_list_says_the_access_and_is_empty_until_desk_is_allowed() {
        for (access, said) in [
            (Access::NotAsked, "notAsked"),
            (Access::WriteOnly, "writeOnly"),
            (Access::Denied, "denied"),
            (Access::Restricted, "restricted"),
        ] {
            let fake = Fake::new(access);
            assert_eq!(
                carried(&fake, json!({"op": "calendars"})).await,
                json!({"ok": {"access": said, "calendars": []}})
            );
            assert_eq!(*fake.listed.lock().unwrap(), 0);
            assert_eq!(*fake.asked.lock().unwrap(), 0);
        }
        let fake = Fake::new(Access::Granted);
        assert_eq!(
            carried(&fake, json!({"op": "calendars"})).await,
            json!({"ok": {"access": "granted", "calendars": [
                {"id": "work-id", "name": "Work", "source": "iCloud", "kind": "icloud", "colour": "#1badf8", "writable": true}
            ]}})
        );
    }

    #[tokio::test]
    async fn a_mac_without_calendars_is_told_apart_from_one_that_couldn_t_be_read() {
        let empty = Fake {
            calendars: Vec::new(),
            ..Fake::new(Access::Granted)
        };
        assert_eq!(
            carried(&empty, json!({"op": "calendars"})).await,
            json!({"ok": {"access": "granted", "calendars": []}})
        );
        let unread = Fake {
            fails: Some(ACCESS_OFF),
            ..Fake::new(Access::Granted)
        };
        assert_eq!(
            carried(&unread, json!({"op": "calendars"})).await,
            json!({"error": ACCESS_OFF})
        );
    }

    #[tokio::test]
    async fn access_turned_off_while_the_calendars_are_read_is_said_as_the_access() {
        let fake = Fake {
            revoked_on_read: true,
            ..Fake::new(Access::Granted)
        };
        assert_eq!(
            carried(&fake, json!({"op": "calendars"})).await,
            json!({"ok": {"access": "denied", "calendars": []}})
        );
    }

    #[tokio::test]
    async fn nothing_else_is_done_until_desk_is_allowed() {
        for access in [
            Access::NotAsked,
            Access::WriteOnly,
            Access::Denied,
            Access::Restricted,
        ] {
            let fake = Fake::new(access);
            for call in [
                json!({"op": "events", "calendar": "c", "from": "2026-12-21T00:00:00Z", "to": "2026-12-28T00:00:00Z"}),
                json!({"op": "remove", "calendar": "c", "event": "e1", "span": "this"}),
            ] {
                assert_eq!(carried(&fake, call).await, json!({"error": ACCESS_OFF}));
            }
            assert!(fake.windows.lock().unwrap().is_empty());
            assert!(fake.removed.lock().unwrap().is_empty());
            assert_eq!(*fake.asked.lock().unwrap(), 0);
        }
    }

    #[tokio::test]
    async fn a_window_s_events_are_read_for_its_instants() {
        let fake = Fake {
            events: vec![found("standup")],
            ..Fake::new(Access::Granted)
        };
        let answer = carried(
            &fake,
            json!({"op": "events", "calendar": "c", "from": "2026-12-21T00:00:00+01:00", "to": "2026-12-28T00:00:00Z"}),
        )
        .await;
        assert_eq!(answer["ok"]["events"][0]["id"], "standup");
        assert_eq!(
            fake.windows.lock().unwrap().clone(),
            vec![(
                "c".to_string(),
                at("2026-12-20T23:00:00Z"),
                at("2026-12-28T00:00:00Z")
            )]
        );
        let backwards = carried(
            &fake,
            json!({"op": "events", "calendar": "c", "from": "2026-12-28T00:00:00Z", "to": "2026-12-21T00:00:00Z"}),
        )
        .await;
        assert!(backwards["error"].is_string());
        assert_eq!(fake.windows.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn an_event_is_made_with_its_times_and_changed_by_what_is_said() {
        let fake = Fake::new(Access::Granted);
        assert_eq!(
            carried(
                &fake,
                json!({"op": "save", "calendar": "c", "span": "this", "title": "Lunch", "location": "Cafe",
                       "when": {"start": "2026-12-22T12:00:00Z", "end": "2026-12-22T13:00:00Z", "zone": "Europe/London"}}),
            )
            .await,
            json!({"ok": {"event": "saved-id"}})
        );
        carried(
            &fake,
            json!({"op": "save", "calendar": "c", "event": "e1", "occurrence": "2026-12-29T09:00:00Z",
                   "span": "future", "notes": ""}),
        )
        .await;
        let saved = fake.saved.lock().unwrap().clone();
        assert_eq!(
            saved[0],
            Save {
                calendar: "c".into(),
                event: None,
                span: Span::This,
                title: Some("Lunch".into()),
                times: Some(timed("2026-12-22T12:00:00Z", "2026-12-22T13:00:00Z")),
                notes: None,
                location: Some("Cafe".into()),
            }
        );
        assert_eq!(
            saved[1],
            Save {
                calendar: "c".into(),
                event: Some(Existing {
                    id: "e1".into(),
                    at: Some(at("2026-12-29T09:00:00Z")),
                    starts: None,
                }),
                span: Span::Future,
                title: None,
                times: None,
                notes: Some(String::new()),
                location: None,
            }
        );
    }

    #[tokio::test]
    async fn a_call_that_can_t_be_done_says_why_and_reaches_nothing() {
        let fake = Fake::new(Access::Granted);
        for call in [
            json!({"op": "save", "calendar": "c", "span": "this", "title": "No time"}),
            json!({"op": "save", "calendar": "c", "span": "this", "occurrence": "2026-12-22T11:00:00Z",
                   "when": {"date": "2026-12-22", "until": "2026-12-23"}}),
            json!({"op": "save", "calendar": "c", "span": "this",
                   "when": {"date": "2026-12-23", "until": "2026-12-22"}}),
        ] {
            assert!(carried(&fake, call).await["error"].is_string());
        }
        assert!(fake.saved.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn an_event_is_removed_whole_or_by_its_occurrence() {
        let fake = Fake::new(Access::Granted);
        assert_eq!(
            carried(
                &fake,
                json!({"op": "remove", "calendar": "c", "event": "e1", "span": "this"})
            )
            .await,
            json!({"ok": {}})
        );
        carried(
            &fake,
            json!({"op": "remove", "calendar": "c", "event": "e1", "occurrence": "2026-12-22T11:00:00Z", "span": "future"}),
        )
        .await;
        carried(
            &fake,
            json!({"op": "remove", "calendar": "c", "event": "e1", "occurrence": "2026-12-22T11:00:00Z",
                   "starts": "2027-01-05T11:00:00Z", "span": "this"}),
        )
        .await;
        assert_eq!(
            fake.removed.lock().unwrap().clone(),
            vec![
                Remove {
                    calendar: "c".into(),
                    event: Existing {
                        id: "e1".into(),
                        at: None,
                        starts: None,
                    },
                    span: Span::This,
                },
                Remove {
                    calendar: "c".into(),
                    event: Existing {
                        id: "e1".into(),
                        at: Some(at("2026-12-22T11:00:00Z")),
                        starts: None,
                    },
                    span: Span::Future,
                },
                Remove {
                    calendar: "c".into(),
                    event: Existing {
                        id: "e1".into(),
                        at: Some(at("2026-12-22T11:00:00Z")),
                        starts: Some(at("2027-01-05T11:00:00Z")),
                    },
                    span: Span::This,
                },
            ]
        );
    }

    #[tokio::test]
    async fn the_mac_s_words_are_passed_on() {
        let fake = Fake {
            fails: Some(NO_EVENT),
            ..Fake::new(Access::Granted)
        };
        assert_eq!(
            carried(
                &fake,
                json!({"op": "remove", "calendar": "c", "event": "e1", "span": "this"})
            )
            .await,
            json!({"error": NO_EVENT})
        );
    }
}

fn calendars(fake: Fake) -> (Calendars<Fake>, Arc<Notify>) {
    let changed = Arc::new(Notify::new());
    let (stop, _) = watch::channel(false);
    (
        Calendars::new(Arc::new(fake), Arc::clone(&changed), stop),
        changed,
    )
}

/// Whether `changed` was told within a moment.
async fn told(changed: &Notify) -> bool {
    tokio::time::timeout(Duration::from_millis(50), changed.notified())
        .await
        .is_ok()
}

#[tokio::test]
async fn the_person_is_asked_only_when_they_never_were() {
    let (c, changed) = calendars(Fake::new(Access::NotAsked));
    assert_eq!(c.allow().await, Access::Granted);
    assert_eq!(*c.store.asked.lock().unwrap(), 1);
    assert!(told(&changed).await);
    assert_eq!(c.allow().await, Access::Granted);
    assert_eq!(*c.store.asked.lock().unwrap(), 1);
    for access in [Access::Denied, Access::Restricted, Access::Granted] {
        let (c, changed) = calendars(Fake::new(access));
        assert_eq!(c.allow().await, access);
        assert_eq!(*c.store.asked.lock().unwrap(), 0);
        assert!(!told(&changed).await);
    }
    let (c, changed) = calendars(Fake {
        says: Access::Denied,
        ..Fake::new(Access::NotAsked)
    });
    assert_eq!(c.allow().await, Access::Denied);
    assert!(!told(&changed).await);
}

#[tokio::test]
async fn the_hub_is_told_once_desk_is_allowed_in_system_settings() {
    let (c, changed) = calendars(Fake::new(Access::Denied));
    assert_eq!(c.access(), Access::Denied);
    assert!(!told(&changed).await);
    *c.store.access.lock().unwrap() = Access::Granted;
    assert_eq!(c.access(), Access::Granted);
    assert!(told(&changed).await);
    assert_eq!(c.access(), Access::Granted);
    assert!(!told(&changed).await);
    assert_eq!(*c.store.asked.lock().unwrap(), 0);
}

mod relay {
    use super::*;

    fn quick() -> Pace {
        Pace {
            relay: Timing {
                carry_for: Duration::from_secs(1),
                again_after: [Duration::from_millis(10), Duration::from_millis(10)],
                backoff: Duration::from_millis(10),
                most_backoff: Duration::from_millis(40),
                post_try: Duration::from_millis(100),
                post_for: Duration::from_millis(300),
                quick_poll: Duration::from_millis(1),
                quick_gap: Duration::from_millis(5),
            },
            settle: Duration::from_millis(60),
        }
    }

    fn says(status: u16, body: Value) -> Result<Answer, Unanswered> {
        Ok(Answer {
            status,
            content_type: Some("application/json".into()),
            body: body.to_string(),
        })
    }

    /// This computer's hub: its polls' answers in turn (then none until
    /// more are given), and what was posted to it.
    struct Hub {
        polls: tokio::sync::Mutex<mpsc::UnboundedReceiver<Result<Answer, Unanswered>>>,
        answers: mpsc::UnboundedSender<(String, Value)>,
        changes: mpsc::UnboundedSender<()>,
    }

    impl Ends for Hub {
        async fn take(&self) -> Result<Answer, Unanswered> {
            match self.polls.lock().await.recv().await {
                Some(a) => a,
                None => std::future::pending().await,
            }
        }

        async fn answer(&self, id: &str, body: Vec<u8>) -> Result<Answer, Unanswered> {
            let body = serde_json::from_slice(&body).unwrap();
            let _ = self.answers.send((id.to_string(), body));
            says(204, Value::Null)
        }

        async fn changed(&self) -> Result<Answer, Unanswered> {
            let _ = self.changes.send(());
            says(204, Value::Null)
        }
    }

    struct Running {
        polls: mpsc::UnboundedSender<Result<Answer, Unanswered>>,
        answers: mpsc::UnboundedReceiver<(String, Value)>,
        changes: mpsc::UnboundedReceiver<()>,
        changed: Arc<Notify>,
        stop: watch::Sender<bool>,
        done: tokio::task::JoinHandle<()>,
    }

    fn running(polls: Vec<Result<Answer, Unanswered>>, fake: Fake, pace: Pace) -> Running {
        running_on(polls, Arc::new(fake), Arc::new(Notify::new()), pace)
    }

    /// The courier carrying `store`'s calls, `changed` told of its changes.
    fn running_on(
        polls: Vec<Result<Answer, Unanswered>>,
        store: Arc<Fake>,
        changed: Arc<Notify>,
        pace: Pace,
    ) -> Running {
        let (answered, answers) = mpsc::unbounded_channel();
        let (changed_tx, changes) = mpsc::unbounded_channel();
        let (more, taken) = mpsc::unbounded_channel();
        polls.into_iter().for_each(|p| more.send(p).unwrap());
        let hub = Arc::new(Hub {
            polls: tokio::sync::Mutex::new(taken),
            answers: answered,
            changes: changed_tx,
        });
        let (stop, stopped) = watch::channel(false);
        let done = tokio::spawn(run(
            hub,
            store,
            Arc::clone(&changed),
            new_york(),
            stopped,
            pace,
        ));
        Running {
            polls: more,
            answers,
            changes,
            changed,
            stop,
            done,
        }
    }

    async fn next<T>(rx: &mut mpsc::UnboundedReceiver<T>) -> Option<T> {
        tokio::time::timeout(Duration::from_millis(500), rx.recv())
            .await
            .ok()
            .flatten()
    }

    #[tokio::test]
    async fn each_call_is_answered_for_its_id_alone() {
        let mut r = running(
            vec![says(
                200,
                json!({"calls": [
                    {"id": A, "leftMs": 20000, "op": "calendars"},
                    {"id": B, "op": "remove", "calendar": "c", "event": "e1", "span": "this"},
                ]}),
            )],
            Fake::new(Access::NotAsked),
            quick(),
        );
        let mut got = vec![
            next(&mut r.answers).await.unwrap(),
            next(&mut r.answers).await.unwrap(),
        ];
        got.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(
            got,
            vec![
                (
                    A.to_string(),
                    json!({"ok": {"access": "notAsked", "calendars": []}})
                ),
                (B.to_string(), json!({"error": ACCESS_OFF})),
            ]
        );
        r.stop.send(true).unwrap();
        r.done.await.unwrap();
    }

    #[tokio::test]
    async fn a_call_that_can_t_be_read_is_said_and_one_out_of_time_isn_t_run() {
        let fake = Fake::new(Access::Granted);
        let mut r = running(
            vec![says(
                200,
                json!({"calls": [
                    {"id": A, "op": "drop"},
                    {"id": "not-a-call", "op": "calendars"},
                    {"id": B, "leftMs": 1000, "op": "remove", "calendar": "c", "event": "e1", "span": "this"},
                ]}),
            )],
            fake,
            quick(),
        );
        assert_eq!(
            next(&mut r.answers).await,
            Some((
                A.to_string(),
                json!({"error": "Desk couldn't read that call."})
            ))
        );
        assert_eq!(next(&mut r.answers).await, None);
        r.stop.send(true).unwrap();
        r.done.await.unwrap();
    }

    #[tokio::test]
    async fn the_hub_is_told_once_the_changes_settle_and_whenever_it_is_reached_again() {
        let mut r = running(
            vec![
                says(200, json!({"calls": []})),
                Err(Unanswered::NotSent("down".into())),
                says(200, json!({"calls": []})),
            ],
            Fake::new(Access::Granted),
            Pace {
                relay: Timing {
                    backoff: Duration::from_millis(150),
                    ..quick().relay
                },
                ..quick()
            },
        );
        assert_eq!(next(&mut r.changes).await, Some(()));
        assert_eq!(next(&mut r.changes).await, Some(()));
        for _ in 0..5 {
            r.changed.notify_one();
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(next(&mut r.changes).await, Some(()));
        assert!(
            tokio::time::timeout(Duration::from_millis(150), r.changes.recv())
                .await
                .is_err()
        );
        r.stop.send(true).unwrap();
        r.done.await.unwrap();
    }

    #[tokio::test]
    async fn once_the_person_allows_it_the_running_courier_lists_the_calendars_and_the_hub_is_told()
    {
        let (c, changed) = calendars(Fake::new(Access::NotAsked));
        let mut r = running_on(
            vec![says(
                200,
                json!({"calls": [{"id": A, "leftMs": 20000, "op": "calendars"}]}),
            )],
            Arc::clone(&c.store),
            changed,
            quick(),
        );
        assert_eq!(
            next(&mut r.answers).await,
            Some((
                A.to_string(),
                json!({"ok": {"access": "notAsked", "calendars": []}})
            ))
        );
        assert!(
            tokio::time::timeout(Duration::from_millis(150), r.changes.recv())
                .await
                .is_err()
        );
        assert_eq!(c.allow().await, Access::Granted);
        assert_eq!(next(&mut r.changes).await, Some(()));
        r.polls
            .send(says(
                200,
                json!({"calls": [{"id": B, "leftMs": 20000, "op": "calendars"}]}),
            ))
            .unwrap();
        assert_eq!(
            next(&mut r.answers).await,
            Some((
                B.to_string(),
                json!({"ok": {"access": "granted", "calendars": [
                    {"id": "work-id", "name": "Work", "source": "iCloud", "kind": "icloud", "colour": "#1badf8", "writable": true}
                ]}})
            ))
        );
        r.stop.send(true).unwrap();
        r.done.await.unwrap();
    }

    #[tokio::test]
    async fn the_hub_isn_t_told_of_calendars_desk_may_not_see() {
        let mut r = running(
            vec![says(200, json!({"calls": []}))],
            Fake::new(Access::NotAsked),
            quick(),
        );
        assert!(
            tokio::time::timeout(Duration::from_millis(200), r.changes.recv())
                .await
                .is_err()
        );
        r.stop.send(true).unwrap();
        r.done.await.unwrap();
    }

    #[tokio::test]
    async fn an_answer_too_large_to_post_says_so() {
        let huge = "x".repeat(crate::broker::MAX_BODY);
        let fake = Fake {
            events: vec![Found {
                notes: Some(huge),
                ..found("long")
            }],
            ..Fake::new(Access::Granted)
        };
        let mut r = running(
            vec![says(
                200,
                json!({"calls": [{"id": A, "op": "events", "calendar": "c",
                                  "from": "2026-12-21T00:00:00Z", "to": "2026-12-28T00:00:00Z"}]}),
            )],
            fake,
            quick(),
        );
        let (id, body) = next(&mut r.answers).await.unwrap();
        assert_eq!(id, A);
        assert!(
            body["error"]
                .as_str()
                .unwrap()
                .contains("more than Desk can send")
        );
        r.stop.send(true).unwrap();
        r.done.await.unwrap();
    }
}
