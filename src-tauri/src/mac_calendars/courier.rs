//! The courier: the hub's calls on the Mac's calendars run against the
//! store, and the hub told when they changed.

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use chrono::TimeZone;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{Notify, watch};
use tokio::time::Instant;

use super::Store;
use super::protocol::{ACCESS_OFF, Access, Call, Op, events, window};
use crate::broker::{Answer, MAX_BODY, Unanswered};
use crate::crew_relay::{Timing, carry_time, post_with, uuid_ok};

/// The most of a poll's answer read.
pub const MOST_POLL: usize = 1024 * 1024;
const TOO_MUCH: &str = "That's more than Desk can send at once. Ask for a shorter window.";
const UNREAD: &str = "Desk couldn't read that call.";

/// This computer's hub, as the courier reaches it.
pub trait Ends: Send + Sync + 'static {
    /// The calls queued: the hub's long poll.
    fn take(&self) -> impl Future<Output = Result<Answer, Unanswered>> + Send;
    /// `body` posted for call `id`.
    fn answer(
        &self,
        id: &str,
        body: Vec<u8>,
    ) -> impl Future<Output = Result<Answer, Unanswered>> + Send;
    /// The hub told the Mac's calendars changed.
    fn changed(&self) -> impl Future<Output = Result<Answer, Unanswered>> + Send;
}

/// How long the courier waits.
#[derive(Debug, Clone, Copy)]
pub struct Pace {
    pub relay: Timing,
    /// How quiet the calendars must be before the hub is told they
    /// changed.
    pub settle: Duration,
}

impl Default for Pace {
    fn default() -> Self {
        Self {
            relay: Timing::default(),
            settle: Duration::from_secs(2),
        }
    }
}

/// What `op` answers, run against `store`, an all-day event's dates on
/// `local`'s clock.
async fn answer<S: Store, Z: TimeZone + Sync>(
    store: &S,
    op: Op,
    local: &Z,
) -> Result<Value, String> {
    let access = store.access();
    match op {
        Op::Calendars => {
            let (access, calendars) = match access {
                Access::Granted => match store.calendars().await {
                    Ok(calendars) => (access, calendars),
                    Err(e) => match store.access() {
                        Access::Granted => return Err(e),
                        now => (now, Vec::new()),
                    },
                },
                _ => (access, Vec::new()),
            };
            tracing::info!(access = ?access, calendars = calendars.len(), "the hub was given this Mac's calendars");
            Ok(json!({ "access": access, "calendars": calendars }))
        }
        _ if access != Access::Granted => Err(ACCESS_OFF.to_string()),
        Op::Events { calendar, from, to } => {
            let (from, to) = window(from, to)?;
            let found = store.events(calendar, from, to).await?;
            Ok(json!({ "events": events(found, local) }))
        }
        Op::Save(call) => {
            let event = store.save(call.save(local)?).await?;
            Ok(json!({ "event": event }))
        }
        Op::Remove(call) => {
            store.remove(call.remove()?).await?;
            Ok(json!({}))
        }
    }
}

/// The body posted for `op`: `{ok}` or `{error}` in words.
pub async fn carry<S: Store, Z: TimeZone + Sync>(store: &S, op: Op, local: &Z) -> Value {
    let name = op.name();
    match answer(store, op, local).await {
        Ok(ok) => json!({ "ok": ok }),
        Err(error) => {
            tracing::warn!(call = name, error, "a call on this Mac's calendars failed");
            json!({ "error": error })
        }
    }
}

/// The calls in a poll's answer: `Err` with its id for one that can't be
/// read; one without an id to answer by is left out.
fn calls(answer: Answer) -> Result<Vec<Result<Call, String>>, String> {
    #[derive(Deserialize)]
    struct Polled {
        calls: Vec<Value>,
    }
    if answer.status != 200 {
        return Err(format!("Desk's helper answered {}", answer.status));
    }
    let polled: Polled = serde_json::from_str(&answer.body)
        .map_err(|_| "Desk's helper's calendar calls couldn't be read".to_string())?;
    Ok(polled
        .calls
        .into_iter()
        .filter_map(|v| {
            let id = v.get("id").and_then(Value::as_str).map(str::to_string);
            match serde_json::from_value::<Call>(v) {
                Ok(c) if uuid_ok(&c.id) => Some(Ok(c)),
                Ok(_) => None,
                Err(_) => id.filter(|i| uuid_ok(i)).map(Err),
            }
        })
        .collect())
}

/// `answer` for call `id`, or why it can't be sent when it is too large.
fn fitted(answer: Value) -> Value {
    if answer.to_string().len() > MAX_BODY {
        json!({ "error": TOO_MUCH })
    } else {
        answer
    }
}

async fn post<E: Ends>(ends: &E, id: &str, answer: Value, timing: Timing) {
    post_with(
        |b| ends.answer(id, b),
        id,
        &fitted(answer),
        timing,
        MAX_BODY,
    )
    .await;
}

/// Runs `then` each time `changed` was told and has since been quiet for
/// `settle`, until `stop`.
pub async fn on_settled<F: Future<Output = ()>>(
    changed: Arc<Notify>,
    mut stop: watch::Receiver<bool>,
    settle: Duration,
    then: impl Fn() -> F,
) {
    loop {
        tokio::select! {
            _ = stop.changed() => return,
            () = changed.notified() => {}
        }
        loop {
            tokio::select! {
                _ = stop.changed() => return,
                () = changed.notified() => {}
                () = tokio::time::sleep(settle) => break,
            }
        }
        then().await;
    }
}

/// Tells the hub the calendars changed once `changed` has been quiet for
/// `pace.settle`, until `stop`.
async fn tell<E: Ends>(
    ends: Arc<E>,
    changed: Arc<Notify>,
    stop: watch::Receiver<bool>,
    pace: Pace,
) {
    let empty = json!({});
    let (ends, empty) = (&*ends, &empty);
    on_settled(changed, stop, pace.settle, move || {
        post_with(
            move |_| ends.changed(),
            "changed",
            empty,
            pace.relay,
            MAX_BODY,
        )
    })
    .await;
}

/// Carries the hub's calls to `store`, and tells it of each change
/// `changed` is told of, until `stop`. While Desk may see the calendars,
/// the hub is told they changed when the courier starts and each time the
/// hub is reached again after it wasn't: it reads them again.
pub async fn run<E: Ends, S: Store, Z: TimeZone + Send + Sync + 'static>(
    ends: Arc<E>,
    store: Arc<S>,
    changed: Arc<Notify>,
    local: Z,
    mut stop: watch::Receiver<bool>,
    pace: Pace,
) {
    let timing = pace.relay;
    let local = Arc::new(local);
    tokio::spawn(tell(
        Arc::clone(&ends),
        Arc::clone(&changed),
        stop.clone(),
        pace,
    ));
    let mut backoff = timing.backoff;
    if store.access() == Access::Granted {
        changed.notify_one();
    }
    let mut current = true;
    loop {
        if *stop.borrow() {
            return;
        }
        let polled = Instant::now();
        let taken = tokio::select! {
            _ = stop.changed() => return,
            t = ends.take() => t,
        };
        let listed = match taken.map_err(Unanswered::said).and_then(calls) {
            Ok(l) => l,
            Err(why) => {
                if current {
                    tracing::warn!(why = %why, "this Mac's calendars can't be carried for the hub until it is reached again");
                }
                current = false;
                tokio::select! {
                    _ = stop.changed() => return,
                    () = tokio::time::sleep(backoff) => {}
                }
                backoff = (backoff * 2).min(timing.most_backoff);
                continue;
            }
        };
        backoff = timing.backoff;
        if !current {
            let access = store.access();
            tracing::info!(access = ?access, "this Mac's calendars are carried for the hub again");
            if access == Access::Granted {
                changed.notify_one();
            }
        }
        current = true;
        if listed.is_empty() && polled.elapsed() < timing.quick_poll {
            tokio::select! {
                _ = stop.changed() => return,
                () = tokio::time::sleep(timing.quick_gap) => {}
            }
            continue;
        }
        for call in listed {
            let (ends, store, local) = (Arc::clone(&ends), Arc::clone(&store), Arc::clone(&local));
            tokio::spawn(async move {
                let call = match call {
                    Ok(c) => c,
                    Err(id) => return post(&*ends, &id, json!({ "error": UNREAD }), timing).await,
                };
                if carry_time(&call.id, call.left_ms.as_ref(), timing.carry_for).is_none() {
                    tracing::info!(id = %call.id, "a Mac calendar call came with no time left to run it");
                    return;
                }
                let answer = carry(&*store, call.op, &*local).await;
                post(&*ends, &call.id, answer, timing).await;
            });
        }
    }
}
