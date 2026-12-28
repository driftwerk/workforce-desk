//! The relay's courier (remote bosses, RBD): a local boss's calls on its
//! group's sessions on one of the person's machines, carried by Desk's
//! native side, which holds each machine's forward.
//!
//! While Desk is open it long-polls this computer's hub
//! (`GET /api/desk/crew/relay`, the hub's own token) for the calls bosses
//! made. Each names a machine by its id, as the sidebar does
//! (`session:<machine>/<id>`). Each is sent to that machine's hub
//! (`POST /api/desk/crew/served`, through its forward, with its admin
//! token), which decides it under its grant for the group, and the
//! machine's answer is posted back for that call alone
//! (`POST /api/desk/crew/relay/{id}`).
//!
//! - **Nothing is judged here.** Every call goes as the hub queued it,
//!   whatever its tool: the machine decides. Its body is built again from
//!   the call's own fields (all but `machine` and `leftMs`), and so is
//!   the answer posted (`status` and `body` alone).
//! - **Refused only when nothing reached the machine:** it isn't one of
//!   Desk's, it can't be reached, Desk was too busy to send it in time, it
//!   is too late to, or the call is too large. When the machine may have
//!   had it but no answer came, nothing is posted: the hub tells the boss
//!   its outcome isn't known yet.
//! - **Sent again with the same id**, never a new one: the machine records
//!   each call by its id and never does one twice.
//! - **Bounded:** each kind of call ([`Kind`]) has [`MOST_PER_MACHINE`]
//!   turns to one machine, so a slow one never holds up the others. Of plain
//!   calls, and of decisions, at most [`MOST_IN_FLIGHT`] are carried at once
//!   to all machines (16 together). Takes have those turns for each group
//!   there, and no bound among machines, so neither a stalled machine nor
//!   another group's takes hold up a group's: at most 6 calls to one machine
//!   at once, and 6 for each group with a boss from here. A call waits
//!   for its turn within its time: until the hub's time left for it
//!   (`leftMs`, as it was taken), less a margin, or [`Timing::carry_for`].
//! - **The home's word goes in turns of its own**: a machine counts Act
//!   fully as on only while this computer said so in the last seconds, so a
//!   take that says it is on ([`Kind::On`]) waits behind nothing but others
//!   like it. One older than a machine would heed ([`WORD_WAITS`]) isn't
//!   sent, or sent again, and none keeps its turn past [`WORD_FOR`]. A take
//!   that says it isn't ([`Kind::Off`]) is heeded late, so it is sent as any
//!   call is, for [`OFF_FOR`] at most. A decision ([`Kind::Decision`]) keeps
//!   its turn for its whole time, and holds up only other decisions.
//! - **Capped:** a call or an answer over [`MOST_BODY`] is never carried.
//!
//! - **A plan's sessions on a machine** (`desk.sessions`,
//!   `desk.session_start`, queued by the hub's own plan runner for a plan
//!   the person approved, never by a boss's tool) go as New session's own
//!   requests: `GET` and `POST /api/desk/sessions` on that machine, with
//!   Desk's plugin folder there in the start's environment. A start the hub
//!   queued under a plan's grant (`plan-<plan>`) says that grant and the
//!   call's boss, from the call itself, never its input: the machine starts
//!   it run by that boss from launch, only while its grant there names that
//!   boss. A start is sent once: when it may have reached the machine but
//!   no answer came, its outcome isn't known, and the hub finds the session
//!   there by its name.
//!
//! - **A boss's machine tools** (`desk.machines`, `desk.folders`,
//!   `desk.folder_make`, `desk.repos` and `desk.run`, queued by the hub's
//!   `crew.machines`, `crew.machine_folders`, `crew.machine_make_folder`
//!   and `crew.machine_run` after its checks), and a plan's ticket's
//!   checkout (`desk.checkout`, queued by its plan runner), each go to one
//!   route there, with its own fields and no others: `GET`/`POST
//!   /api/desk/folders`, `GET /api/desk/repos`, `POST
//!   /api/desk/repos/checkout` and `POST /api/desk/run`. The list of
//!   machines is answered here, from Desk's own. A folder made, a checkout
//!   (which may begin a clone) and a check are sent once, a check only with
//!   the time left to run it.
//!
//! These routes are on none of the lists the page's requests are checked
//! against (see [`crate::broker::routes::relay_local`]).

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use desk_core::machine::MachineId;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{Semaphore, watch};
use tokio::time::Instant;

use crate::broker::{Answer, Unanswered};

/// The most calls of a kind carried at once, where its kind is bounded so
/// ([`Turns`]).
pub const MOST_IN_FLIGHT: usize = 8;
/// The most calls of one kind ([`Kind`]) carried to one machine at once.
pub const MOST_PER_MACHINE: usize = 3;
/// What says to a machine that Act fully is on for its boss here and takes
/// what the boss is to decide, and what answers it (the hub's `TAKE` and
/// `DECIDED`).
const WORD_TAKE: &str = "crew.decisions_take";
const WORD_DECIDED: &str = "crew.decided";
/// How long after it came a take that says Act fully is on may still be
/// sent, its waits for its turn and its machine's forward included: a
/// machine heeds none older than this (the hub's `TAKE_AGE`), so a later
/// one says it better.
const WORD_WAITS: Duration = Duration::from_millis(2_500);
/// How long such a take is carried in all, its wait for its turn included,
/// however long its hub waits for it: its way there while a machine heeds
/// it, or being held there (the hub's `HOLD`, from when it was sent), and
/// its way back. Takes lost with a link give their turns back by then, for
/// those sent once it is up again.
const WORD_FOR: Duration = Duration::from_secs(5);
/// How long a take that says Act fully isn't on is carried in all: time for
/// every send again, without holding up those after it for long.
const OFF_FOR: Duration = Duration::from_secs(10);
/// How long before that it is last sent: that it wasn't is then said before
/// its time is up, when only that no answer came would be.
const OFF_SAID: Duration = Duration::from_millis(500);
/// How often a machine's takes not getting through are warned of: each of
/// the others is said at debug.
const WARN_EVERY: Duration = Duration::from_secs(5 * 60);
/// The largest call sent to a machine, and the largest answer read from
/// one or posted back: the hub's own cap on answers.
pub const MOST_BODY: usize = 256 * 1024;
/// The largest poll read: the hub hands out at most 16 calls at a time.
const MOST_POLL: usize = 16 * MOST_BODY + 64 * 1024;
/// With less than this left before the hub stops waiting, a call isn't
/// sent.
const LEAST_LEFT: Duration = Duration::from_secs(3);
/// What is kept back of the time left, to post the answer in.
const MARGIN: Duration = Duration::from_secs(2);

/// The statuses a machine answers with (the hub's `ServedStatus`).
const STATUSES: &[&str] = &["ok", "suggested", "refused"];

/// A plan's sessions on a machine, as the hub's plan runner asks for them.
const SESSIONS: &str = "desk.sessions";
/// A plan's ticket's session started on a machine.
const SESSION_START: &str = "desk.session_start";
/// What a plan's start may say, as New session says it, the session id
/// its plan gave it (`id`, a UUID), so a start sent again is the same one,
/// and what its prompt carries in from outside as the hub judged it
/// (`outside`, null for nothing; a start from a hub that doesn't say goes
/// as carrying [`START_UNSAID`]): nothing else goes.
const START_FIELDS: &[&str] = &[
    "engine", "name", "cwd", "goal", "prompt", "view", "worktree", "model", "id", "outside",
];
/// What a plan's start is taken to carry in when its hub, older than
/// saying it, doesn't: every start this carries is a plan's, never one
/// the person made there.
const START_OUTSIDE: &str = "outside";
const START_UNSAID: &str = "a start handed from a hub that didn't say what it carried";
/// Whether the machine installs the start's folder's dependencies as it
/// starts (a plan's ticket): a boolean, beside [`START_FIELDS`], forwarded
/// when `true`.
const START_DEPS: &str = "deps";
/// Whether the start is its plan's start of its ticket again, whose boss's
/// own earlier session of it, resting in its worktree there, gives way (hub
/// #531): a boolean, forwarded when `true` like [`START_DEPS`], with the
/// session its ticket names now (`assigned`, a UUID), which never gives
/// way. A machine older than that ignores both.
const START_FREE_RESTING: &str = "free_resting";
const START_ASSIGNED: &str = "assigned";
/// The person's machines, as Desk has them: answered here.
const MACHINES: &str = "desk.machines";
/// The folders in a folder on a machine (`path`), as the folder picker
/// lists them.
const FOLDERS: &str = "desk.folders";
/// A folder made on a machine (`path`), inside its home.
const FOLDER_MAKE: &str = "desk.folder_make";
/// A repository's checkouts on a machine (`remote`).
const REPOS: &str = "desk.repos";
/// A plan's ticket's repository's checkout on a machine (`remote`,
/// `folder`): found, or a clone begun.
const CHECKOUT: &str = "desk.checkout";
/// A boss's short check on a machine (`command`, `cwd`, `timeout_secs`,
/// `judged`, `by_person`), judged and run there ([`MOST_COMMAND`]).
const RUN: &str = "desk.run";
/// The longest command a check sends.
const MOST_COMMAND: usize = 8 * 1024;
/// The longest a check runs, in seconds: well within a call's carrying.
const MOST_RUN_SECS: u64 = 15;
/// How long a check runs when its call doesn't say: the machine's own.
const RUN_SECS: u64 = 10;
/// What a check needs beyond its own time: its machine's login shell,
/// its output read, and its answer carried back.
const RUN_SLACK: Duration = Duration::from_secs(4);
/// The longest path, or repository, a machine call says.
const MOST_SAID: usize = 1024;
/// The most of a machine's answer to one of these read: what still fits
/// in the answer posted to the hub.
const MOST_MACHINE_ANSWER: usize = MOST_BODY - 1024;
/// The most of a session's last reply read back.
const MOST_REPLY: usize = 2000;
/// How long Desk's plugin folder on a machine is waited for (read over
/// SSH once).
const PLUGIN_FOR: Duration = Duration::from_secs(8);
/// The largest list of a machine's sessions read.
pub(crate) const MOST_SESSIONS: usize = 8 * 1024 * 1024;

/// How long things take.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// How long one call is carried, its wait for its turn and sends again
    /// included, when the hub gives no time left: less than the hub waits
    /// for its answer (30 s).
    pub carry_for: Duration,
    /// The waits before each send again.
    pub again_after: [Duration; 2],
    /// The first wait after this computer's hub couldn't be polled, and
    /// the longest.
    pub backoff: Duration,
    pub most_backoff: Duration,
    /// How long each post of an answer waits, and all of them together.
    pub post_try: Duration,
    pub post_for: Duration,
    /// An empty poll back sooner than `quick_poll` is followed by a pause
    /// of `quick_gap`.
    pub quick_poll: Duration,
    pub quick_gap: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            carry_for: Duration::from_secs(25),
            again_after: [Duration::from_secs(1), Duration::from_secs(3)],
            backoff: Duration::from_secs(1),
            most_backoff: Duration::from_secs(30),
            post_try: Duration::from_secs(10),
            post_for: Duration::from_secs(20),
            quick_poll: Duration::from_secs(1),
            quick_gap: Duration::from_millis(200),
        }
    }
}

/// The hubs the courier carries between.
pub trait Ends: Send + Sync + 'static {
    /// This computer's hub's queued calls: its long poll.
    fn take(&self) -> impl Future<Output = Result<Answer, Unanswered>> + Send;
    /// Answer `body` posted to this computer's hub for call `id`.
    fn answer(
        &self,
        id: &str,
        body: Vec<u8>,
    ) -> impl Future<Output = Result<Answer, Unanswered>> + Send;
    /// Whether `machine` is one of Desk's.
    fn has(&self, machine: &MachineId) -> bool;
    /// Call `body` sent to `machine`'s hub: never once `by` has passed, when
    /// it is given, however long the machine took to be reached. One not
    /// sent by then is said not to have been, then.
    fn serve(
        &self,
        machine: &MachineId,
        body: Vec<u8>,
        by: Option<Instant>,
    ) -> impl Future<Output = Result<Answer, Unanswered>> + Send;
    /// `machine`'s sessions in Desk (`GET /api/desk/sessions` there), or
    /// with `start`, that session started (`POST`), as New session does.
    fn sessions(
        &self,
        machine: &MachineId,
        start: Option<Vec<u8>>,
    ) -> impl Future<Output = Result<Answer, Unanswered>> + Send;
    /// Desk's Claude Code plugin folder on `machine`, when it can say.
    fn plugin_dir(&self, machine: &MachineId) -> impl Future<Output = Option<String>> + Send;
    /// Desk's machines: each one's id, name and whether it is reached now.
    fn machines(&self) -> Vec<Value>;
    /// `method target` (one of the relay's routes on a machine) sent to
    /// `machine`'s hub with `body`, its answer read up to `most` bytes.
    fn machine(
        &self,
        machine: &MachineId,
        method: &'static str,
        target: String,
        body: Option<Vec<u8>>,
        most: usize,
    ) -> impl Future<Output = Result<Answer, Unanswered>> + Send;
}

/// One call as this computer's hub queued it. All but `id`, `machine` and
/// `leftMs` go to the machine as they came.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Call {
    id: String,
    machine: String,
    group: Value,
    tool: Value,
    #[serde(default)]
    input: Value,
    boss: Value,
    link_id: Value,
    level: Value,
    #[serde(default)]
    act: Value,
    /// How long the hub still waits for its answer, in milliseconds as it
    /// was taken, when it says; kept as it came, so one that isn't a count
    /// is said, not a call that can't be read.
    #[serde(default)]
    left_ms: Option<Value>,
    /// What the boss's turn had read of outside content, when the hub says
    /// it had: what it says to a session there carries that in.
    #[serde(default)]
    outside: Option<Value>,
}

impl Call {
    /// What the machine's hub takes: exactly its `Relayed`, `outside` only
    /// when said, so a call of a turn that read none goes as a machine
    /// older than that takes it.
    fn served(&self) -> Value {
        let mut served = json!({
            "group": self.group,
            "tool": self.tool,
            "input": self.input,
            "boss": self.boss,
            "linkId": self.link_id,
            "id": self.id,
            "level": self.level,
            "act": self.act,
        });
        if let Some(outside) = self.outside.as_ref().filter(|o| !o.is_null()) {
            served["outside"] = outside.clone();
        }
        served
    }

    fn kind(&self) -> Kind {
        match self.tool.as_str() {
            Some(WORD_TAKE) if self.input["inForce"] == true => Kind::On,
            Some(WORD_TAKE) => Kind::Off,
            Some(WORD_DECIDED) => Kind::Decision,
            _ => Kind::Plain,
        }
    }

    /// Its tool as the log names it, never what it says.
    fn named(&self) -> String {
        let tool = self.tool.as_str().unwrap_or("");
        tool.chars().take(64).collect()
    }

    fn time(&self, carry_for: Duration) -> Option<Duration> {
        carry_time(&self.id, self.left_ms.as_ref(), carry_for)
    }
}

/// What a call is, for the turns it waits for ([`Turns`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Kind {
    /// A take that says Act fully is on: only worth sending at once.
    On,
    /// A take that says it isn't, or isn't yet: heeded late too.
    Off,
    /// A boss's decision.
    Decision,
    /// Every other call.
    Plain,
}

/// How long call `id` may be carried: the time its hub said it still
/// waits (`left_ms`, a duration, so neither computer's clock matters) less
/// [`MARGIN`], at most `carry_for`; `None` when too little is left to send
/// it at all.
pub(crate) fn carry_time(
    id: &str,
    left_ms: Option<&Value>,
    carry_for: Duration,
) -> Option<Duration> {
    let left = match left_ms {
        None | Some(Value::Null) => return Some(carry_for),
        Some(l) => l.as_u64().map(Duration::from_millis),
    };
    let Some(left) = left else {
        tracing::warn!(id, "a relayed call's time left couldn't be read");
        return Some(carry_for);
    };
    (left >= LEAST_LEFT).then(|| (left - MARGIN).min(carry_for))
}

/// What became of one call.
#[derive(Debug, PartialEq)]
enum Outcome {
    /// Posted back for it: the machine's answer, or why nothing reached it.
    Answer(Value),
    /// Never sent, for want of a turn, time or a way there (`why`, for the
    /// log): posted back as refused, saying `said`.
    Dropped { why: String, said: String },
    /// The machine may have had it, but no answer came: nothing is posted.
    Unknown(String),
}

fn refused(why: String) -> Outcome {
    Outcome::Answer(json!({"status": "refused", "body": {"error": why}}))
}

fn unreached(machine: &str) -> Outcome {
    refused(format!("{machine} can't be reached"))
}

/// A call that reached nothing on `machine`, for `why`.
fn not_reached(machine: &str, why: &str) -> Outcome {
    Outcome::Dropped {
        why: format!("reached nothing: {why}"),
        said: format!("{machine} can't be reached"),
    }
}

/// Whether `id` is a call's id as the hub gives them (a UUID).
pub(crate) fn uuid_ok(id: &str) -> bool {
    id.len() == 36
        && id.chars().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == '-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}

/// The calls in a poll's answer, each with its id: `Err` for one that
/// can't be read (answered refused when its id can be).
fn calls(answer: Answer) -> Result<Vec<Result<Call, String>>, String> {
    if answer.status != 200 {
        return Err(format!("Desk's helper answered {}", answer.status));
    }
    let listed: Vec<Value> = serde_json::from_str(&answer.body)
        .map_err(|_| "Desk's helper's relayed calls couldn't be read".to_string())?;
    Ok(listed
        .into_iter()
        .filter_map(|v| {
            let id = v.get("id").and_then(Value::as_str).map(str::to_string);
            match serde_json::from_value::<Call>(v) {
                Ok(c) if uuid_ok(&c.id) => Some(Ok(c)),
                // No id to answer it by.
                Ok(_) => None,
                Err(_) => id.filter(|i| uuid_ok(i)).map(Err),
            }
        })
        .collect())
}

/// What the machine said, as posted back: its status and body alone; or
/// why it can't be.
fn read_reply(machine: &str, reply: &Answer) -> Result<Value, String> {
    #[derive(Deserialize)]
    struct Reply {
        status: String,
        #[serde(default)]
        body: Value,
    }
    let r: Reply = serde_json::from_str(&reply.body)
        .map_err(|_| format!("{machine}'s answer couldn't be read"))?;
    if !STATUSES.contains(&r.status.as_str()) {
        return Err(format!("{machine}'s answer couldn't be read"));
    }
    // Sent again while the first is still being done there: the machine
    // says it again with nothing of what came of it.
    if r.status == "refused"
        && r.body.get("again") == Some(&Value::Bool(true))
        && r.body.get("said").is_none_or(Value::is_null)
    {
        return Err(format!("{machine} is still doing it"));
    }
    Ok(json!({"status": r.status, "body": r.body}))
}

/// The error a hub's refusal says, briefly.
pub(crate) fn error_of(reply: &Answer) -> Option<String> {
    let v: Value = serde_json::from_str(&reply.body).ok()?;
    let e = v.get("error")?.as_str()?;
    Some(e.chars().take(500).collect())
}

/// The machine's own code for why it refused, when it gives one: a short
/// word of lowercase letters and underscores, which the hub acts on
/// (a plan's start that waits for its grant there).
fn code_of(reply: &Answer) -> Option<String> {
    let v: Value = serde_json::from_str(&reply.body).ok()?;
    let c = v.get("code")?.as_str()?;
    (c.len() <= 64 && c.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')).then(|| c.to_string())
}

/// Call `call` carried to `machine`, sent again (with its own id) when no
/// answer came, never after `send_by`. A take isn't sent the first time
/// after it either ([`Ends::serve`]).
async fn carry<E: Ends>(
    ends: &E,
    call: &Call,
    machine: &MachineId,
    send_by: Instant,
    timing: Timing,
) -> Outcome {
    let name = call.machine.as_str();
    let Ok(body) = serde_json::to_vec(&call.served()) else {
        return unreached(name);
    };
    if body.len() > MOST_BODY {
        return refused(format!("That call is too large to send to {name}."));
    }
    let kind = call.kind();
    let by = matches!(kind, Kind::On | Kind::Off).then_some(send_by);
    // Whether any send may have reached it: if one did, it may be done.
    let mut maybe: Option<String> = None;
    let mut last = String::new();
    for attempt in 0..=timing.again_after.len() {
        if attempt > 0 {
            let again = Instant::now() + timing.again_after[attempt - 1];
            if again >= send_by {
                break;
            }
            tokio::time::sleep_until(again).await;
        }
        match ends.serve(machine, body.clone(), by).await {
            Ok(r) if r.status == 200 => {
                return match read_reply(name, &r) {
                    Ok(answer) if answer.to_string().len() <= MOST_BODY => Outcome::Answer(answer),
                    Ok(_) => Outcome::Unknown(format!("{name}'s answer is too large")),
                    Err(why) => Outcome::Unknown(why),
                };
            }
            // Refused there before anything was done: unless an earlier
            // send may have done it.
            Ok(r) if (400..500).contains(&r.status) && !matches!(r.status, 408 | 429) => {
                if let Some(why) = maybe {
                    return Outcome::Unknown(format!("{why}; then {name} answered {}", r.status));
                }
                return refused(
                    error_of(&r).unwrap_or_else(|| format!("{name} refused it ({})", r.status)),
                );
            }
            Ok(r) => {
                maybe = Some(format!("{name} answered {}", r.status));
            }
            Err(Unanswered::NotSent(why)) => last = why,
            Err(Unanswered::MaybeSent(why)) => maybe = Some(why),
        }
    }
    match maybe {
        Some(why) => Outcome::Unknown(why),
        // Any later one would be too late for a machine to heed.
        None if kind == Kind::On => Outcome::Dropped {
            why: format!("reached nothing before it was too late: {last}"),
            said: format!("{name} couldn't be reached in time"),
        },
        None => not_reached(name, &last),
    }
}

/// A session as a machine lists it, as much as a plan reads: its id,
/// names, folder, state, when it was made, last reply (capped) and how its
/// process last ended on its own, where its Desk says; none without an id.
fn session_of(v: &Value) -> Option<Value> {
    let id = v.get("id")?.as_str()?;
    let text = |k: &str| {
        v.get(k)
            .filter(|x| x.is_string())
            .cloned()
            .unwrap_or(Value::Null)
    };
    let reply = v
        .get("lastReply")
        .and_then(Value::as_str)
        .map(|r| r.chars().take(MOST_REPLY).collect::<String>());
    let mut s = json!({
        "id": id,
        "name": text("name"),
        "displayName": text("displayName"),
        "cwd": text("cwd"),
        "state": text("state"),
        "createdAt": text("createdAt"),
        "lastReply": reply,
        "bossHas": text("bossHas"),
        "bossAnswers": v.get("bossAnswers").filter(|b| b.is_boolean()).cloned().unwrap_or(Value::Null),
    });
    // Which grant holds it, none as null, only as the machine's Desk says:
    // one that doesn't is told apart from one that says none does.
    if let Some(g) = v.get("grant").filter(|g| g.is_string() || g.is_null()) {
        s["grant"] = g.clone();
    }
    if let Some(e) = v.get("exited").filter(|e| e.is_object()) {
        let field = |k: &str| e.get(k).cloned().unwrap_or(Value::Null);
        s["exited"] = json!({
            "code": field("code"),
            "lastOutput": e.get("lastOutput").and_then(Value::as_str).map(|o| tail_chars(o, MOST_REPLY)),
            "at": field("at"),
            "onStart": field("onStart"),
        });
    }
    Some(s)
}

/// The last `max` characters of `text`.
fn tail_chars(text: &str, max: usize) -> &str {
    let skip = text.chars().count().saturating_sub(max);
    text.char_indices()
        .nth(skip)
        .map_or("", |(at, _)| &text[at..])
}

/// Why a machine refused one of Desk's own requests, briefly.
fn refusal(name: &str, r: &Answer) -> Outcome {
    let why = error_of(r).unwrap_or_else(|| format!("{name} refused it ({})", r.status));
    match code_of(r) {
        Some(code) => {
            let mut body = json!({"error": why, "code": code});
            if let Some(holder) = holder_of(r) {
                body["holder"] = holder.into();
            }
            Outcome::Answer(json!({"status": "refused", "body": body}))
        }
        None => refused(why),
    }
}

/// The session a machine's refusal names as holding what it refused (a
/// worktree another session works in), when it names one by its id.
fn holder_of(reply: &Answer) -> Option<String> {
    let v: Value = serde_json::from_str(&reply.body).ok()?;
    let h = v.get("holder")?.as_str()?;
    uuid_ok(h).then(|| h.to_string())
}

/// A plan's call on `machine`'s sessions (`tool`, one of [`SESSIONS`] and
/// [`SESSION_START`]) made there as New session makes it. A start is sent
/// once.
async fn carry_desk<E: Ends>(ends: &E, call: &Call, machine: &MachineId, tool: &str) -> Outcome {
    let name = call.machine.as_str();
    if tool == SESSIONS {
        let r = match ends.sessions(machine, None).await {
            Ok(r) => r,
            Err(e) => return not_reached(name, &e.said()),
        };
        if r.status != 200 {
            return refusal(name, &r);
        }
        let Some(mut listed) = serde_json::from_str::<Value>(&r.body).ok().and_then(|v| {
            v.as_array()
                .map(|l| l.iter().filter_map(session_of).collect::<Vec<_>>())
        }) else {
            return refused(format!("{name}'s sessions couldn't be read"));
        };
        // Too much to post: the replies and last outputs shortened (an
        // output to its end), then left out, before the list is.
        for most in [MOST_REPLY, 200, 0] {
            for s in &mut listed {
                if let Some(r) = s["lastReply"].as_str() {
                    s["lastReply"] = match most {
                        0 => Value::Null,
                        m => r.chars().take(m).collect::<String>().into(),
                    };
                }
                if let Some(o) = s.pointer("/exited/lastOutput").and_then(Value::as_str) {
                    s["exited"]["lastOutput"] = tail_chars(o, most).to_string().into();
                }
            }
            let answer = json!({"status": "ok", "body": listed});
            if answer.to_string().len() <= MOST_BODY {
                return Outcome::Answer(answer);
            }
        }
        return refused(format!("{name} has too many sessions to read at once"));
    }
    let Some(given) = call.input.as_object() else {
        return refused("That start couldn't be read.".to_string());
    };
    // Each as text, as New session says it.
    if let Some(k) = START_FIELDS.iter().find(|k| {
        given
            .get(**k)
            .is_some_and(|v| !v.is_string() && !v.is_null())
    }) {
        return refused(format!("That start's {k} couldn't be read."));
    }
    if given
        .get("id")
        .and_then(Value::as_str)
        .is_some_and(|id| !uuid_ok(id))
    {
        return refused("That start's id couldn't be read.".to_string());
    }
    let flag = |k: &str| match given.get(k) {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(b)) => Ok(*b),
        Some(_) => Err(refused(format!("That start's {k} couldn't be read."))),
    };
    let (deps, free_resting) = match (flag(START_DEPS), flag(START_FREE_RESTING)) {
        (Ok(d), Ok(f)) => (d, f),
        (Err(e), _) | (_, Err(e)) => return e,
    };
    let mut start: serde_json::Map<String, Value> = START_FIELDS
        .iter()
        .filter_map(|k| given.get(*k).map(|v| ((*k).to_string(), v.clone())))
        .collect();
    start
        .entry(START_OUTSIDE)
        .or_insert_with(|| START_UNSAID.into());
    if deps {
        start.insert(START_DEPS.into(), true.into());
    }
    if free_resting {
        start.insert(START_FREE_RESTING.into(), true.into());
        match given.get(START_ASSIGNED) {
            None | Some(Value::Null) => {}
            Some(Value::String(a)) if uuid_ok(a) => {
                start.insert(START_ASSIGNED.into(), a.clone().into());
            }
            Some(_) => return refused(format!("That start's {START_ASSIGNED} couldn't be read.")),
        }
    }
    if let (Some(grant), Some(boss)) = (
        call.group
            .as_str()
            .filter(|g| crate::local_bosses::plan_of(g).is_some()),
        call.boss.as_str(),
    ) {
        start.insert("group".into(), grant.into());
        start.insert("boss".into(), boss.into());
    }
    // Claude Code without Desk's plugin would tell Desk nothing of its
    // turns: nothing is started until the folder is known.
    let claude = given
        .get("engine")
        .and_then(Value::as_str)
        .is_none_or(|e| e == "claude");
    if claude {
        match tokio::time::timeout(PLUGIN_FOR, ends.plugin_dir(machine)).await {
            Ok(Some(dir)) => {
                start.insert("env".into(), json!({"CLAUDE_CODE_PLUGIN_DIRS": dir}));
            }
            _ => {
                return refused(format!(
                    "Desk couldn't read where its plugin is on {name}, so it started nothing there; it tries again."
                ));
            }
        }
    }
    let Ok(body) = serde_json::to_vec(&start) else {
        return unreached(name);
    };
    if body.len() > MOST_BODY {
        return refused(format!("That start is too large to send to {name}."));
    }
    match ends.sessions(machine, Some(body)).await {
        Ok(r) if (200..300).contains(&r.status) => {
            match serde_json::from_str::<Value>(&r.body)
                .ok()
                .as_ref()
                .and_then(session_of)
            {
                Some(s) => Outcome::Answer(json!({"status": "ok", "body": s})),
                None => Outcome::Unknown(format!("{name}'s answer to a start couldn't be read")),
            }
        }
        // Refused there: nothing was started.
        Ok(r) if (400..500).contains(&r.status) && r.status != 408 => refusal(name, &r),
        Ok(r) => Outcome::Unknown(format!("{name} answered {}", r.status)),
        Err(Unanswered::NotSent(why)) => not_reached(name, &why),
        Err(Unanswered::MaybeSent(why)) => Outcome::Unknown(why),
    }
}

/// `call`'s one text field `key`, when it says one: at most [`MOST_SAID`],
/// with no control character.
fn said<'a>(call: &'a Call, key: &str, required: bool) -> Result<Option<&'a str>, Outcome> {
    let bad = || refused(format!("That call's {key} couldn't be read."));
    match call.input.get(key) {
        None | Some(Value::Null) if !required => Ok(None),
        Some(Value::String(v)) if v.len() <= MOST_SAID && !v.chars().any(char::is_control) => {
            match (v.trim().is_empty(), required) {
                (true, true) => Err(bad()),
                (true, false) => Ok(None),
                (false, _) => Ok(Some(v.trim())),
            }
        }
        _ => Err(bad()),
    }
}

/// A check's body as the machine takes it: its command (at most
/// [`MOST_COMMAND`], no NUL), where it runs, how long (at most
/// [`MOST_RUN_SECS`]), and whether it is judged there; nothing else. With
/// it, the seconds it runs for. One whose answer is too large to bring
/// back may have run: its outcome isn't known.
fn run_body(call: &Call) -> Result<(Vec<u8>, u64), Outcome> {
    let bad = |key: &str| refused(format!("That call's {key} couldn't be read."));
    let command = match call.input.get("command") {
        Some(Value::String(c))
            if !c.trim().is_empty() && c.len() <= MOST_COMMAND && !c.contains('\0') =>
        {
            c.as_str()
        }
        _ => return Err(bad("command")),
    };
    let cwd = said(call, "cwd", false)?;
    let secs = match call.input.get("timeout_secs") {
        None | Some(Value::Null) => None,
        Some(v) => match v.as_u64().filter(|s| (1..=MOST_RUN_SECS).contains(s)) {
            Some(s) => Some(s),
            None => return Err(bad("timeout_secs")),
        },
    };
    let flag = |key: &str, default: bool| match call.input.get(key) {
        None | Some(Value::Null) => Ok(default),
        Some(Value::Bool(b)) => Ok(*b),
        _ => Err(bad(key)),
    };
    let (judged, by_person) = (flag("judged", true)?, flag("by_person", false)?);
    // The person's word is never also judged: a call that says both is
    // not one the hub sends.
    if by_person && judged {
        return Err(bad("by_person"));
    }
    // Unjudged only for the person's own yes, or a boss acting fully.
    if !judged && !by_person && call.level.as_str() != Some("full") {
        return Err(refused(
            "Only the person, or a boss acting fully, runs a check unjudged.".into(),
        ));
    }
    let secs = secs.unwrap_or(RUN_SECS);
    let body = json!({
        "command": command,
        "cwd": cwd,
        "timeout_secs": secs,
        "judged": judged,
        "by_person": by_person,
    });
    Ok((body.to_string().into_bytes(), secs))
}

/// `v` as it goes in an address's query.
fn query_word(v: &str) -> String {
    url::form_urlencoded::byte_serialize(v.as_bytes()).collect()
}

/// A boss's machine tool's call, or a plan's checkout (`tool`, one of
/// [`FOLDERS`], [`FOLDER_MAKE`], [`REPOS`], [`RUN`] and [`CHECKOUT`]), sent
/// to its own route on `machine` with its own fields alone, by `until`.
/// What makes something there is sent once; a check, only with the time
/// left to run it.
async fn carry_machine<E: Ends>(
    ends: &E,
    call: &Call,
    machine: &MachineId,
    tool: &str,
    until: Instant,
) -> Outcome {
    let name = call.machine.as_str();
    // Each tool's own fields, and no others.
    let fields: &[&str] = match tool {
        FOLDERS | FOLDER_MAKE => &["path"],
        REPOS => &["remote"],
        RUN => &["command", "cwd", "timeout_secs", "judged", "by_person"],
        _ => &["remote", "folder"],
    };
    let Some(input) = call.input.as_object() else {
        return refused("That call says nothing Desk reads.".into());
    };
    if let Some(extra) = input.keys().find(|k| !fields.contains(&k.as_str())) {
        return refused(format!("That call's {extra} isn't one Desk sends."));
    }
    // A boss that only watches makes and runs nothing, whatever its hub
    // says.
    match (tool, call.level.as_str()) {
        (FOLDER_MAKE, Some("watch")) => {
            return refused("A boss that only watches makes no folders.".into());
        }
        (RUN, Some("watch")) => return refused("A boss that only watches runs nothing.".into()),
        (RUN, level) if !matches!(level, Some("suggest" | "act" | "full")) => {
            return refused("That call's level couldn't be read.".into());
        }
        _ => {}
    }
    // A read sent again changes nothing: one cut off is said, not left
    // for the hub to wait out.
    let reads = matches!(tool, FOLDERS | REPOS);
    let sent = match tool {
        FOLDERS => said(call, "path", false).map(|p| {
            let target = match p {
                Some(p) => format!("/api/desk/folders?path={}", query_word(p)),
                None => "/api/desk/folders".to_string(),
            };
            ("GET", target, None)
        }),
        FOLDER_MAKE => said(call, "path", true).map(|p| {
            let body = json!({ "path": p.unwrap_or_default() })
                .to_string()
                .into_bytes();
            ("POST", "/api/desk/folders".to_string(), Some(body))
        }),
        REPOS => said(call, "remote", true).map(|r| {
            let target = format!(
                "/api/desk/repos?remote={}",
                query_word(r.unwrap_or_default())
            );
            ("GET", target, None)
        }),
        RUN => run_body(call).and_then(|(b, secs)| {
            // Sent only with the time to run it and bring its answer back:
            // one cut off while it runs there may have done what it does.
            if until.saturating_duration_since(Instant::now())
                < Duration::from_secs(secs) + RUN_SLACK
            {
                return Err(refused(format!(
                    "There isn't time left to run that on {name} now; try again in a moment."
                )));
            }
            Ok(("POST", "/api/desk/run".to_string(), Some(b)))
        }),
        _ => said(call, "remote", true).and_then(|r| {
            let folder = said(call, "folder", false)?;
            let body = json!({ "remote": r.unwrap_or_default(), "folder": folder })
                .to_string()
                .into_bytes();
            Ok(("POST", "/api/desk/repos/checkout".to_string(), Some(body)))
        }),
    };
    let (method, target, body) = match sent {
        Ok(s) => s,
        Err(o) => return o,
    };
    match ends
        .machine(machine, method, target, body, MOST_MACHINE_ANSWER)
        .await
    {
        Ok(r) if (200..300).contains(&r.status) => match serde_json::from_str::<Value>(&r.body) {
            Ok(v) => {
                let answer = json!({"status": "ok", "body": v});
                match answer.to_string().len() > MOST_BODY {
                    false => Outcome::Answer(answer),
                    true if reads => refused(format!(
                        "{name}'s answer is too large to bring back: ask for less, like a folder further down"
                    )),
                    true => Outcome::Unknown(format!("{name}'s answer is too large to bring back")),
                }
            }
            Err(_) if reads => refused(format!("{name}'s answer couldn't be read")),
            Err(_) => Outcome::Unknown(format!("{name}'s answer couldn't be read")),
        },
        // No route there: an older Desk. A 404 of the route's own ("no
        // such folder") is its answer.
        Ok(r) if r.status == 404 && error_of(&r).is_none() => refused(format!(
            "{name}'s Desk is older and can't answer that yet (404): update Desk there."
        )),
        Ok(r) if (400..500).contains(&r.status) && r.status != 408 => refusal(name, &r),
        Ok(r) if reads => refused(format!("{name} couldn't answer that ({})", r.status)),
        Ok(r) => Outcome::Unknown(format!("{name} answered {}", r.status)),
        Err(Unanswered::NotSent(why)) => not_reached(name, &why),
        Err(Unanswered::MaybeSent(why)) if reads => refused(format!(
            "{name}'s answer couldn't be read whole ({why}): ask for less, like a folder further down"
        )),
        Err(Unanswered::MaybeSent(why)) => Outcome::Unknown(why),
    }
}

/// `answer` posted for call `id` to this computer's hub.
async fn post<E: Ends>(ends: &E, id: &str, answer: &Value, timing: Timing) {
    post_with(|body| ends.answer(id, body), id, answer, timing, MOST_BODY).await;
}

/// `answer` posted for call `id` by `send`: until it is taken, or no one
/// waits for it, each post within `post_try` and all within `post_for`;
/// never when it is over `most` bytes.
pub(crate) async fn post_with<F, Fut>(
    send: F,
    id: &str,
    answer: &Value,
    timing: Timing,
    most: usize,
) where
    F: Fn(Vec<u8>) -> Fut,
    Fut: Future<Output = Result<Answer, Unanswered>>,
{
    let body = answer.to_string().into_bytes();
    if body.len() > most {
        tracing::warn!(id, "a relayed answer is too large to post");
        return;
    }
    let posting = async {
        for attempt in 0..=timing.again_after.len() {
            if attempt > 0 {
                tokio::time::sleep(timing.again_after[attempt - 1]).await;
            }
            match tokio::time::timeout(timing.post_try, send(body.clone())).await {
                Ok(Ok(r)) if r.status < 300 => return true,
                Ok(Ok(r)) if r.status == 410 => {
                    tracing::info!(id, "a relayed answer came after no one waited for it");
                    return true;
                }
                Ok(Ok(r)) if r.status < 500 && !matches!(r.status, 408 | 429) => {
                    tracing::warn!(id, status = r.status, "a relayed answer was refused");
                    return true;
                }
                // Taken once by the hub: sending it again is safe.
                _ => {}
            }
        }
        false
    };
    if !tokio::time::timeout(timing.post_for, posting)
        .await
        .unwrap_or(false)
    {
        tracing::warn!(id, "a relayed answer couldn't be posted");
    }
}

/// Each of Desk's machines' turns, or each group's there:
/// [`MOST_PER_MACHINE`] calls at once.
#[derive(Default)]
pub(crate) struct Lanes(Mutex<HashMap<(MachineId, String), Arc<Semaphore>>>);

impl Lanes {
    pub(crate) fn of(&self, machine: &MachineId) -> Arc<Semaphore> {
        self.of_group(machine, "")
    }

    fn of_group(&self, machine: &MachineId, group: &str) -> Arc<Semaphore> {
        let mut m = self.0.lock().unwrap_or_else(|e| e.into_inner());
        Arc::clone(
            m.entry((machine.clone(), group.to_string()))
                .or_insert_with(|| Arc::new(Semaphore::new(MOST_PER_MACHINE))),
        )
    }
}

/// The turns one kind of call waits for: each machine's (a take's, each
/// group's there), and, where it is bounded so, among all machines'
/// ([`MOST_IN_FLIGHT`]).
struct Line {
    lanes: Lanes,
    in_flight: Arc<Semaphore>,
}

impl Line {
    fn of(most: usize) -> Self {
        Self {
            lanes: Lanes::default(),
            in_flight: Arc::new(Semaphore::new(most)),
        }
    }
}

/// The turns calls wait for, each [`Kind`]'s apart from the others'.
struct Turns {
    on: Line,
    off: Line,
    decisions: Line,
    plain: Line,
}

impl Turns {
    fn new() -> Self {
        Self {
            on: Line::of(Semaphore::MAX_PERMITS),
            off: Line::of(Semaphore::MAX_PERMITS),
            decisions: Line::of(MOST_IN_FLIGHT),
            plain: Line::of(MOST_IN_FLIGHT),
        }
    }

    fn line(&self, kind: Kind) -> &Line {
        match kind {
            Kind::On => &self.on,
            Kind::Off => &self.off,
            Kind::Decision => &self.decisions,
            Kind::Plain => &self.plain,
        }
    }
}

/// When each machine's takes of each kind (and plans' listings) not getting
/// through were last warned of, and how many went unsaid since.
#[derive(Default)]
struct Warned(Mutex<HashMap<(String, Kind), (Instant, u32)>>);

impl Warned {
    /// Whether call `call` not getting through is to be warned of, and how
    /// many weren't since the last: a take's once every [`WARN_EVERY`] a
    /// machine, as one comes every few seconds, one that says Act fully is
    /// on apart from one that says it isn't, and a plan's listing the same;
    /// any other's each time.
    fn now(&self, call: &Call) -> Option<u32> {
        self.at(call, Instant::now())
    }

    /// [`Self::now`], were it `now`.
    fn at(&self, call: &Call, now: Instant) -> Option<u32> {
        let kind = call.kind();
        let again_soon =
            matches!(kind, Kind::On | Kind::Off) || call.tool.as_str() == Some(SESSIONS);
        if !again_soon {
            return Some(0);
        }
        let of = (call.machine.clone(), kind);
        let mut m = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((at, unsaid)) = m.get_mut(&of)
            && now.duration_since(*at) < WARN_EVERY
        {
            *unsaid += 1;
            return None;
        }
        let unsaid = m.insert(of, (now, 0));
        Some(unsaid.map_or(0, |(_, n)| n))
    }
}

/// Call `call` carried within `time`: its turn on its machine and among
/// all calls waited for, then sent. Its turns are given back as it ends,
/// before its answer is posted.
async fn carry_in_turn<E: Ends>(
    ends: &E,
    call: &Call,
    time: Duration,
    turns: &Turns,
    timing: Timing,
) -> Outcome {
    let now = Instant::now();
    let kind = call.kind();
    // One that says Act fully is on is sent, and sent again, only while a
    // machine would heed it.
    let (time, sends_for) = match kind {
        Kind::On => (time.min(WORD_FOR), time.min(WORD_WAITS)),
        Kind::Off => {
            let time = time.min(OFF_FOR);
            (time, time.saturating_sub(OFF_SAID))
        }
        Kind::Decision | Kind::Plain => (time, time),
    };
    let (until, send_by) = (now + time, now + sends_for);
    let turns = turns.line(kind);
    let name = call.machine.as_str();
    // Only Desk's own machines have a lane.
    let Some(machine) = MachineId::new(name).ok().filter(|m| ends.has(m)) else {
        return not_reached(name, "Desk has no such machine");
    };
    let lane = match kind {
        Kind::On | Kind::Off => {
            let group = call.group.as_str().unwrap_or("");
            turns.lanes.of_group(&machine, group)
        }
        Kind::Decision | Kind::Plain => turns.lanes.of(&machine),
    };
    let Ok(Ok(_turn)) = tokio::time::timeout_at(send_by, lane.acquire_owned()).await else {
        return Outcome::Dropped {
            why: "no turn to its machine in time".into(),
            said: format!(
                "Desk is already sending {name} as much as it can. Try again in a moment."
            ),
        };
    };
    let Ok(Ok(_carrying)) =
        tokio::time::timeout_at(send_by, Arc::clone(&turns.in_flight).acquire_owned()).await
    else {
        return Outcome::Dropped {
            why: "no turn among all machines' calls in time".into(),
            said: "Desk is carrying too many calls just now. Try again in a moment.".into(),
        };
    };
    let carried = async {
        match call.tool.as_str() {
            Some(t @ (SESSIONS | SESSION_START)) => carry_desk(ends, call, &machine, t).await,
            Some(t @ (FOLDERS | FOLDER_MAKE | REPOS | CHECKOUT | RUN)) => {
                carry_machine(ends, call, &machine, t, until).await
            }
            _ => carry(ends, call, &machine, send_by, timing).await,
        }
    };
    tokio::time::timeout_at(until, carried)
        .await
        .unwrap_or_else(|_| Outcome::Unknown("no answer in time".into()))
}

/// Carries calls until `stop` says Desk is quitting.
pub async fn run<E: Ends>(ends: Arc<E>, mut stop: watch::Receiver<bool>, timing: Timing) {
    let turns = Arc::new(Turns::new());
    let warned = Arc::new(Warned::default());
    let mut backoff = timing.backoff;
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
            Ok(l) => {
                backoff = timing.backoff;
                l
            }
            Err(why) => {
                tracing::debug!(why = %why, "relayed calls couldn't be taken");
                tokio::select! {
                    _ = stop.changed() => return,
                    () = tokio::time::sleep(backoff) => {}
                }
                backoff = (backoff * 2).min(timing.most_backoff);
                continue;
            }
        };
        // Back at once with nothing: not asked again at once.
        if listed.is_empty() && polled.elapsed() < timing.quick_poll {
            tokio::select! {
                _ = stop.changed() => return,
                () = tokio::time::sleep(timing.quick_gap) => {}
            }
            continue;
        }
        for call in listed {
            let ends = Arc::clone(&ends);
            let (turns, warned) = (Arc::clone(&turns), Arc::clone(&warned));
            tokio::spawn(async move {
                let call = match call {
                    Ok(c) => c,
                    Err(id) => {
                        let why = "Desk couldn't read that call.".to_string();
                        if let Outcome::Answer(a) = refused(why) {
                            post(&*ends, &id, &a, timing).await;
                        }
                        return;
                    }
                };
                let outcome = match call.time(timing.carry_for) {
                    // The machines Desk has: no machine's to send it to.
                    Some(_) if call.tool.as_str() == Some(MACHINES) => Outcome::Answer(
                        json!({"status": "ok", "body": {"machines": ends.machines()}}),
                    ),
                    None => Outcome::Dropped {
                        why: "no time left when it was taken".into(),
                        said: format!("There's no time left to send it to {}.", call.machine),
                    },
                    Some(time) => carry_in_turn(&*ends, &call, time, &turns, timing).await,
                };
                let tool = call.named();
                match outcome {
                    Outcome::Answer(a) => {
                        tracing::info!(
                            id = %call.id,
                            machine = %call.machine,
                            tool = %tool,
                            status = a["status"].as_str().unwrap_or(""),
                            "a relayed call answered"
                        );
                        post(&*ends, &call.id, &a, timing).await;
                    }
                    Outcome::Dropped { why, said } => {
                        let said = json!({"status": "refused", "body": {"error": said}});
                        match warned.now(&call) {
                            Some(unsaid) => tracing::warn!(
                                id = %call.id,
                                machine = %call.machine,
                                tool = %tool,
                                why = %why,
                                unsaid,
                                "a relayed call wasn't sent"
                            ),
                            None => tracing::debug!(
                                id = %call.id,
                                machine = %call.machine,
                                tool = %tool,
                                why = %why,
                                "a relayed call wasn't sent"
                            ),
                        }
                        post(&*ends, &call.id, &said, timing).await;
                    }
                    Outcome::Unknown(why) => match warned.now(&call) {
                        Some(unsaid) => tracing::warn!(
                            id = %call.id,
                            machine = %call.machine,
                            tool = %tool,
                            why = %why,
                            unsaid,
                            "a relayed call's outcome isn't known"
                        ),
                        None => tracing::debug!(
                            id = %call.id,
                            machine = %call.machine,
                            tool = %tool,
                            why = %why,
                            "a relayed call's outcome isn't known"
                        ),
                    },
                }
            });
        }
    }
}

/// Ends the courier when Desk quits.
pub struct Stop(watch::Sender<bool>);

impl Stop {
    pub fn stop(&self) {
        let _ = self.0.send(true);
    }
}

/// Starts the courier for Desk's own hubs: this computer's, and its
/// machines'.
pub fn start(app: tauri::AppHandle) -> Stop {
    let (tx, rx) = watch::channel(false);
    tauri::async_runtime::spawn(run(Arc::new(Desk(app)), rx, Timing::default()));
    Stop(tx)
}

/// This computer's hub through its broker, and each machine's through its
/// own.
struct Desk(tauri::AppHandle);

impl Ends for Desk {
    async fn take(&self) -> Result<Answer, Unanswered> {
        use tauri::Manager;
        let broker = self.0.state::<crate::broker::Broker>();
        broker
            .relay_local("GET", "/api/desk/crew/relay", None, MOST_POLL)
            .await
    }

    fn answer(
        &self,
        id: &str,
        body: Vec<u8>,
    ) -> impl Future<Output = Result<Answer, Unanswered>> + Send {
        let path = format!("/api/desk/crew/relay/{id}");
        async move {
            use tauri::Manager;
            let broker = self.0.state::<crate::broker::Broker>();
            broker
                .relay_local("POST", &path, Some(body), 64 * 1024)
                .await
        }
    }

    fn has(&self, machine: &MachineId) -> bool {
        use tauri::Manager;
        self.0
            .state::<crate::machines::MachineIo>()
            .link(machine.as_str())
            .is_ok()
    }

    fn serve(
        &self,
        machine: &MachineId,
        body: Vec<u8>,
        by: Option<Instant>,
    ) -> impl Future<Output = Result<Answer, Unanswered>> + Send {
        let machine = machine.as_str().to_string();
        async move {
            use tauri::Manager;
            let broker = self
                .0
                .state::<crate::machines::MachineIo>()
                .broker(&machine)
                .map_err(Unanswered::NotSent)?;
            broker
                .relay_machine_by("POST", "/api/desk/crew/served", Some(body), MOST_BODY, by)
                .await
        }
    }

    fn sessions(
        &self,
        machine: &MachineId,
        start: Option<Vec<u8>>,
    ) -> impl Future<Output = Result<Answer, Unanswered>> + Send {
        let machine = machine.as_str().to_string();
        async move {
            use tauri::Manager;
            let broker = self
                .0
                .state::<crate::machines::MachineIo>()
                .broker(&machine)
                .map_err(Unanswered::NotSent)?;
            let method = if start.is_some() { "POST" } else { "GET" };
            broker
                .relay_machine(method, "/api/desk/sessions", start, MOST_SESSIONS)
                .await
        }
    }

    fn machines(&self) -> Vec<Value> {
        use tauri::Manager;
        let io = self.0.state::<crate::machines::MachineIo>();
        io.ids()
            .into_iter()
            .filter_map(|id| {
                let link = io.link(&id).ok()?;
                Some(json!({
                    "name": id,
                    "label": link.machine().name,
                    "reached": link.ready().is_some(),
                }))
            })
            .collect()
    }

    fn machine(
        &self,
        machine: &MachineId,
        method: &'static str,
        target: String,
        body: Option<Vec<u8>>,
        most: usize,
    ) -> impl Future<Output = Result<Answer, Unanswered>> + Send {
        let machine = machine.as_str().to_string();
        async move {
            use tauri::Manager;
            let broker = self
                .0
                .state::<crate::machines::MachineIo>()
                .broker(&machine)
                .map_err(Unanswered::NotSent)?;
            broker.relay_machine(method, &target, body, most).await
        }
    }

    fn plugin_dir(&self, machine: &MachineId) -> impl Future<Output = Option<String>> + Send {
        use tauri::Manager;
        let link = self
            .0
            .state::<crate::machines::MachineIo>()
            .link(machine.as_str())
            .ok();
        async move {
            let link = link?;
            tauri::async_runtime::spawn_blocking(move || link.plugin_dir().ok())
                .await
                .ok()
                .flatten()
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use super::*;

    const A: &str = "0f0e0d0c-0b0a-4909-8807-0605040302aa";
    const B: &str = "0f0e0d0c-0b0a-4909-8807-0605040302bb";

    fn quick() -> Timing {
        Timing {
            carry_for: Duration::from_secs(1),
            again_after: [Duration::from_millis(10), Duration::from_millis(10)],
            backoff: Duration::from_millis(10),
            most_backoff: Duration::from_millis(40),
            post_try: Duration::from_millis(100),
            post_for: Duration::from_millis(300),
            quick_poll: Duration::from_secs(1),
            quick_gap: Duration::from_millis(50),
        }
    }

    fn ok(status: u16, body: Value) -> Result<Answer, Unanswered> {
        Ok(Answer {
            status,
            content_type: Some("application/json".into()),
            body: body.to_string(),
        })
    }

    /// What a machine does with each call sent to it, in turn; the last
    /// again once the rest are done.
    #[derive(Clone)]
    enum Does {
        Says(u16, Value),
        Fails(Unanswered),
        /// Never answers.
        Hangs,
    }

    /// A machine, a method, a target and a body sent.
    type RouteSent = (String, String, String, Option<Value>);

    #[derive(Default)]
    struct Fake {
        polls: Mutex<VecDeque<Result<Answer, Unanswered>>>,
        took: Mutex<usize>,
        machines: HashMap<String, Mutex<VecDeque<Does>>>,
        sent: Mutex<Vec<(String, Value)>>,
        answered: Mutex<Vec<(String, Value)>>,
        /// What this computer's hub answers each post, in turn; 204 after.
        posts: Mutex<VecDeque<Does>>,
        answers: Option<tokio::sync::mpsc::UnboundedSender<(String, Value)>>,
        /// What each machine's sessions route does, in turn, and what it
        /// was sent (`None` for a listing).
        desk: Mutex<VecDeque<Does>>,
        desk_sent: Mutex<Vec<(String, Option<Value>)>>,
        plugin: Option<String>,
        /// What each machine's other routes do, in turn, and what each was
        /// sent: machine, method, target and body.
        routes: Mutex<VecDeque<Does>>,
        routes_sent: Mutex<Vec<RouteSent>>,
        listed: Vec<Value>,
        /// How long each machine takes to be reached, as a forward coming up.
        connects_in: Mutex<Duration>,
    }

    impl Fake {
        fn with(
            machines: &[(&str, Vec<Does>)],
        ) -> (
            Arc<Self>,
            tokio::sync::mpsc::UnboundedReceiver<(String, Value)>,
        ) {
            let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
            let fake = Fake {
                machines: machines
                    .iter()
                    .map(|(m, d)| (m.to_string(), Mutex::new(d.iter().cloned().collect())))
                    .collect(),
                answers: Some(tx),
                ..Fake::default()
            };
            (Arc::new(fake), rx)
        }

        fn polled(self: &Arc<Self>, calls: Vec<Value>) -> Arc<Self> {
            self.polls
                .lock()
                .unwrap()
                .push_back(ok(200, Value::Array(calls)));
            Arc::clone(self)
        }

        fn sent(&self) -> Vec<(String, Value)> {
            self.sent.lock().unwrap().clone()
        }
    }

    impl Ends for Fake {
        fn take(&self) -> impl Future<Output = Result<Answer, Unanswered>> + Send {
            *self.took.lock().unwrap() += 1;
            let next = self.polls.lock().unwrap().pop_front();
            async move {
                match next {
                    Some(n) => n,
                    None => std::future::pending().await,
                }
            }
        }

        fn answer(
            &self,
            id: &str,
            body: Vec<u8>,
        ) -> impl Future<Output = Result<Answer, Unanswered>> + Send {
            let v: Value = serde_json::from_slice(&body).unwrap();
            self.answered
                .lock()
                .unwrap()
                .push((id.to_string(), v.clone()));
            if let Some(tx) = &self.answers {
                let _ = tx.send((id.to_string(), v));
            }
            let does = self.posts.lock().unwrap().pop_front();
            async move {
                match does {
                    Some(Does::Says(s, b)) => ok(s, b),
                    Some(Does::Fails(u)) => Err(u),
                    Some(Does::Hangs) => std::future::pending().await,
                    None => ok(204, Value::Null),
                }
            }
        }

        fn has(&self, machine: &MachineId) -> bool {
            self.machines.contains_key(machine.as_str())
        }

        fn serve(
            &self,
            machine: &MachineId,
            body: Vec<u8>,
            by: Option<Instant>,
        ) -> impl Future<Output = Result<Answer, Unanswered>> + Send {
            let v: Value = serde_json::from_slice(&body).unwrap();
            let sent = (machine.as_str().to_string(), v);
            let connects_in = *self.connects_in.lock().unwrap();
            if connects_in.is_zero() {
                self.sent.lock().unwrap().push(sent.clone());
            }
            let does = self.machines.get(machine.as_str()).map(|q| {
                let mut q = q.lock().unwrap();
                if q.len() > 1 {
                    q.pop_front().unwrap()
                } else {
                    q.front().cloned().unwrap()
                }
            });
            async move {
                if !connects_in.is_zero() {
                    let up = Instant::now() + connects_in;
                    tokio::time::sleep_until(by.map_or(up, |by| by.min(up))).await;
                    if by.is_some_and(|by| Instant::now() >= by) {
                        return Err(Unanswered::NotSent("reached too late".into()));
                    }
                    self.sent.lock().unwrap().push(sent);
                }
                match does {
                    Some(Does::Says(s, b)) => ok(s, b),
                    Some(Does::Fails(u)) => Err(u),
                    Some(Does::Hangs) => std::future::pending().await,
                    None => Err(Unanswered::NotSent("no such machine".into())),
                }
            }
        }

        fn sessions(
            &self,
            machine: &MachineId,
            start: Option<Vec<u8>>,
        ) -> impl Future<Output = Result<Answer, Unanswered>> + Send {
            let start = start.map(|b| serde_json::from_slice::<Value>(&b).unwrap());
            self.desk_sent
                .lock()
                .unwrap()
                .push((machine.as_str().to_string(), start));
            let does = self.desk.lock().unwrap().pop_front();
            async move {
                match does {
                    Some(Does::Says(s, b)) => ok(s, b),
                    Some(Does::Fails(u)) => Err(u),
                    Some(Does::Hangs) => std::future::pending().await,
                    None => Err(Unanswered::NotSent("nothing there".into())),
                }
            }
        }

        fn plugin_dir(&self, _: &MachineId) -> impl Future<Output = Option<String>> + Send {
            std::future::ready(self.plugin.clone())
        }

        fn machines(&self) -> Vec<Value> {
            self.listed.clone()
        }

        fn machine(
            &self,
            machine: &MachineId,
            method: &'static str,
            target: String,
            body: Option<Vec<u8>>,
            _most: usize,
        ) -> impl Future<Output = Result<Answer, Unanswered>> + Send {
            let body = body.map(|b| serde_json::from_slice::<Value>(&b).unwrap());
            self.routes_sent.lock().unwrap().push((
                machine.as_str().to_string(),
                method.to_string(),
                target,
                body,
            ));
            let does = self.routes.lock().unwrap().pop_front();
            async move {
                match does {
                    Some(Does::Says(s, b)) => ok(s, b),
                    Some(Does::Fails(u)) => Err(u),
                    Some(Does::Hangs) => std::future::pending().await,
                    None => Err(Unanswered::NotSent("nothing there".into())),
                }
            }
        }
    }

    fn with_routes(
        does: Vec<Does>,
    ) -> (
        Arc<Fake>,
        tokio::sync::mpsc::UnboundedReceiver<(String, Value)>,
    ) {
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        let fake = Fake {
            machines: [("devbox".to_string(), Mutex::new(VecDeque::new()))].into(),
            answers: Some(tx),
            routes: Mutex::new(does.into()),
            listed: vec![json!({"name": "devbox", "label": "Dev box", "reached": true})],
            ..Fake::default()
        };
        (Arc::new(fake), rx)
    }

    /// The list of machines is Desk's own, answered here: nothing is sent.
    #[tokio::test]
    async fn the_machines_are_listed_from_desks_own() {
        let (fake, mut rx) = with_routes(vec![]);
        let mut call = desk_call(A, "desk.machines", json!({}));
        call["machine"] = json!("desk");
        let stop = start(&fake.polled(vec![call]));
        assert_eq!(
            next(&mut rx).await,
            (
                A.to_string(),
                json!({"status": "ok", "body": {"machines": [
                    {"name": "devbox", "label": "Dev box", "reached": true}
                ]}})
            )
        );
        assert!(fake.routes_sent.lock().unwrap().is_empty());
        assert!(fake.sent().is_empty());
        let _ = stop.send(true);
    }

    /// Each machine tool's call goes to its own route there, with its own
    /// fields alone, its answer posted back as the machine gave it.
    #[tokio::test]
    async fn a_machine_tools_call_goes_to_its_own_route_with_its_own_fields() {
        let (fake, mut rx) = with_routes(vec![
            Does::Says(200, json!({"path": "/home/dev", "folders": []})),
            Does::Says(201, json!({"path": "/home/dev/projects/acme"})),
            Does::Says(200, json!({"repo": "github.com/a/b", "checkouts": []})),
            Does::Says(
                200,
                json!({"state": "cloning", "path": "/home/dev/projects/a/b"}),
            ),
        ]);
        let calls = [
            (A, "desk.folders", json!({"path": "~/projects & co"})),
            (B, "desk.folder_make", json!({"path": "~/projects/acme"})),
        ];
        for (id, tool, input) in calls {
            let stop = start(&fake.polled(vec![desk_call(id, tool, input)]));
            let (got, answer) = next(&mut rx).await;
            assert_eq!(got, id);
            assert_eq!(answer["status"], "ok", "{answer}");
            let _ = stop.send(true);
        }
        let more = [
            (A, "desk.repos", json!({"remote": "github.com/a/b"})),
            (
                B,
                "desk.checkout",
                json!({"remote": "github.com/a/b", "folder": null}),
            ),
        ];
        for (id, tool, input) in more {
            let stop = start(&fake.polled(vec![desk_call(id, tool, input)]));
            let (_, answer) = next(&mut rx).await;
            assert_eq!(answer["status"], "ok", "{answer}");
            let _ = stop.send(true);
        }
        let sent = fake.routes_sent.lock().unwrap().clone();
        let d = "devbox".to_string();
        assert_eq!(
            sent,
            vec![
                (
                    d.clone(),
                    "GET".into(),
                    "/api/desk/folders?path=%7E%2Fprojects+%26+co".into(),
                    None
                ),
                (
                    d.clone(),
                    "POST".into(),
                    "/api/desk/folders".into(),
                    Some(json!({"path": "~/projects/acme"}))
                ),
                (
                    d.clone(),
                    "GET".into(),
                    "/api/desk/repos?remote=github.com%2Fa%2Fb".into(),
                    None
                ),
                (
                    d,
                    "POST".into(),
                    "/api/desk/repos/checkout".into(),
                    Some(json!({"remote": "github.com/a/b", "folder": null}))
                ),
            ]
        );
        assert!(fake.sent().is_empty(), "never through the crew's own route");
    }

    /// A field a call shouldn't have, or one that isn't text, sends
    /// nothing; an older machine's 404 is said in words; one that may have
    /// made a folder but didn't answer posts nothing.
    #[tokio::test]
    async fn a_machine_tools_odd_call_sends_nothing_and_an_older_machine_is_said() {
        let (fake, mut rx) = with_routes(vec![
            Does::Says(404, json!({})),
            Does::Fails(Unanswered::MaybeSent("cut off".into())),
        ]);
        let stop = start(&fake.polled(vec![
            desk_call(A, "desk.folder_make", json!({"path": "~/x", "mode": "777"})),
            desk_call(B, "desk.repos", json!({"remote": ["x"]})),
        ]));
        let mut got = [next(&mut rx).await, next(&mut rx).await];
        got.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(
            got[0].1["body"]["error"],
            "That call's mode isn't one Desk sends."
        );
        assert_eq!(
            got[1].1["body"]["error"],
            "That call's remote couldn't be read."
        );
        assert!(fake.routes_sent.lock().unwrap().is_empty());
        let _ = stop.send(true);
        let stop = start(&fake.polled(vec![desk_call(A, "desk.repos", json!({"remote": "a/b"}))]));
        let (_, answer) = next(&mut rx).await;
        assert!(
            answer["body"]["error"].as_str().unwrap().contains("older"),
            "{answer}"
        );
        let _ = stop.send(true);
        let stop = start(&fake.polled(vec![desk_call(
            B,
            "desk.folder_make",
            json!({"path": "~/y"}),
        )]));
        none_in(&mut rx, 300).await;
        let _ = stop.send(true);
        assert_eq!(fake.routes_sent.lock().unwrap().len(), 2, "each sent once");
    }

    #[tokio::test]
    async fn a_machine_tools_refusal_is_said_as_the_machine_says_it_and_a_read_cut_off_too() {
        let (fake, mut rx) = with_routes(vec![
            Does::Says(404, json!({"error": "no such folder"})),
            Does::Says(
                403,
                json!({"error": "only a folder inside the home folder can be made"}),
            ),
            Does::Fails(Unanswered::MaybeSent("answer is too large".into())),
            Does::Says(500, json!({})),
        ]);
        let calls = [
            (
                A,
                "desk.folders",
                json!({"path": "~/nope"}),
                "no such folder",
            ),
            (
                B,
                "desk.folder_make",
                json!({"path": "/etc/x"}),
                "inside the home folder",
            ),
            (A, "desk.folders", json!({"path": "~/go"}), "ask for less"),
            (
                B,
                "desk.repos",
                json!({"remote": "a/b"}),
                "couldn't answer that (500)",
            ),
        ];
        for (id, tool, input, says) in calls {
            let stop = start(&fake.polled(vec![desk_call(id, tool, input)]));
            let (_, answer) = next(&mut rx).await;
            let error = answer["body"]["error"].as_str().unwrap_or_default();
            assert!(error.contains(says), "{tool}: {answer}");
            assert!(!error.contains("Desk is older"), "{answer}");
            let _ = stop.send(true);
        }
        assert_eq!(fake.routes_sent.lock().unwrap().len(), 4);
        // Another tool's field, an input that isn't an object, and a
        // watching boss's folder: nothing sent.
        let mut watching = desk_call(
            "0f0e0d0c-0b0a-4909-8807-0605040302cc",
            "desk.folder_make",
            json!({"path": "~/x"}),
        );
        watching["level"] = json!("watch");
        let stop = start(&fake.polled(vec![
            desk_call(A, "desk.folders", json!({"remote": "a/b"})),
            desk_call(B, "desk.folders", json!("~")),
            watching,
        ]));
        let mut got = [
            next(&mut rx).await,
            next(&mut rx).await,
            next(&mut rx).await,
        ];
        got.sort_by(|a, b| a.0.cmp(&b.0));
        for (_, answer) in &got {
            assert!(answer["body"]["error"].is_string(), "{answer}");
        }
        let _ = stop.send(true);
        assert_eq!(
            fake.routes_sent.lock().unwrap().len(),
            4,
            "nothing more sent"
        );
    }

    /// Every call the hub queues for a machine that isn't a group's (its
    /// `MACHINE_CALLS` and `DESK_CALLS`, but `desk.machines`, answered
    /// here) goes to that machine's own route: none reaches its served
    /// route, which takes a group's alone.
    #[tokio::test]
    async fn no_machine_call_goes_to_the_served_route() {
        let calls = [
            ("desk.sessions", json!({})),
            (
                "desk.session_start",
                json!({"engine": "claude", "name": "VEL-1", "cwd": "/home/dev/app"}),
            ),
            ("desk.folders", json!({"path": "~"})),
            ("desk.folder_make", json!({"path": "~/app"})),
            ("desk.repos", json!({"remote": "github.com/a/b"})),
            (
                "desk.checkout",
                json!({"remote": "github.com/a/b", "folder": "~/app"}),
            ),
            ("desk.run", json!({"command": "df -h ~"})),
        ];
        let (fake, mut rx) = with_routes(
            calls
                .iter()
                .map(|_| Does::Says(200, json!({"outcome": "ran", "exit": 0})))
                .collect(),
        );
        let polled: Vec<Value> = calls
            .iter()
            .enumerate()
            .map(|(i, (tool, input))| {
                desk_call(
                    &format!("0f0e0d0c-0b0a-4909-8807-0605040303{i:02x}"),
                    tool,
                    input.clone(),
                )
            })
            .collect();
        let stop = start_with(
            &fake.polled(polled),
            Timing {
                carry_for: Duration::from_secs(25),
                ..quick()
            },
        );
        for _ in &calls {
            next(&mut rx).await;
        }
        let _ = stop.send(true);
        assert!(fake.sent().is_empty(), "{:?}", fake.sent());
        let mut routes: Vec<String> = fake
            .routes_sent
            .lock()
            .unwrap()
            .iter()
            .map(|(_, m, t, _)| format!("{m} {t}"))
            .collect();
        routes.sort();
        assert_eq!(
            routes,
            [
                "GET /api/desk/folders?path=%7E",
                "GET /api/desk/repos?remote=github.com%2Fa%2Fb",
                "POST /api/desk/folders",
                "POST /api/desk/repos/checkout",
                "POST /api/desk/run",
            ]
        );
        assert!(!fake.desk_sent.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_check_goes_to_the_machines_run_route_once_with_its_own_fields() {
        let (fake, mut rx) = with_routes(vec![
            Does::Says(200, json!({"outcome": "ran", "exit": 0, "stdout": "ok\n"})),
            Does::Fails(Unanswered::MaybeSent("cut off".into())),
        ]);
        let stop = start_with(
            &fake.polled(vec![desk_call(
                A,
                "desk.run",
                json!({"command": "git status\ngit log -1", "cwd": "~/app", "timeout_secs": 5, "judged": true, "by_person": false}),
            )]),
            roomy(),
        );
        let (_, answer) = next(&mut rx).await;
        assert_eq!(answer["body"]["outcome"], "ran", "{answer}");
        let _ = stop.send(true);
        let sent = fake.routes_sent.lock().unwrap().clone();
        assert_eq!(sent[0].1, "POST");
        assert_eq!(sent[0].2, "/api/desk/run");
        assert_eq!(
            sent[0].3,
            Some(
                json!({"command": "git status\ngit log -1", "cwd": "~/app", "timeout_secs": 5, "judged": true, "by_person": false})
            )
        );
        // Not said: judged, not the person's word.
        let stop = start_with(
            &fake.polled(vec![desk_call(B, "desk.run", json!({"command": "ls"}))]),
            roomy(),
        );
        none_in(&mut rx, 300).await;
        let _ = stop.send(true);
        let sent = fake.routes_sent.lock().unwrap().clone();
        assert_eq!(sent.len(), 2, "a check cut off isn't sent again");
        assert_eq!(sent[1].3.as_ref().unwrap()["judged"], true);
        assert_eq!(sent[1].3.as_ref().unwrap()["by_person"], false);
        assert_eq!(
            sent[1].3.as_ref().unwrap()["timeout_secs"],
            10,
            "the time reserved"
        );
    }

    /// Each check Desk can't send is refused for its own reason, and
    /// nothing goes to the machine.
    #[tokio::test]
    async fn a_check_desk_cant_send_is_refused_for_its_own_reason() {
        let (fake, mut rx) = with_routes(vec![]);
        let refusals: Vec<(Value, Value, &str)> = vec![
            (
                json!("act"),
                json!({"command": "ls", "env": {"X": "1"}}),
                "isn't one Desk sends",
            ),
            (
                json!("act"),
                json!({"command": "ls", "timeout_secs": 60}),
                "timeout_secs",
            ),
            (
                json!("act"),
                json!({"command": "ls", "timeout_secs": 16}),
                "timeout_secs",
            ),
            (
                json!("act"),
                json!({"command": "ls", "timeout_secs": 0}),
                "timeout_secs",
            ),
            (
                json!("act"),
                json!({"command": "ls", "timeout_secs": 5.5}),
                "timeout_secs",
            ),
            (
                json!("act"),
                json!({"command": "x".repeat(9000)}),
                "command",
            ),
            (json!("act"), json!({"command": "   "}), "command"),
            (json!("act"), json!({"command": "ls\u{0}x"}), "command"),
            (
                json!("act"),
                json!({"command": "ls", "cwd": "~/a\u{7}"}),
                "cwd",
            ),
            (
                json!("act"),
                json!({"command": "ls", "judged": "no"}),
                "judged",
            ),
            // Unjudged for a boss acting within Desk: never.
            (
                json!("act"),
                json!({"command": "ls", "judged": false}),
                "acting fully",
            ),
            // The person's word is never also judged.
            (
                json!("act"),
                json!({"command": "ls", "by_person": true}),
                "by_person",
            ),
            // A boss that watches, or whose level isn't one Desk knows.
            (json!("watch"), json!({"command": "ls"}), "only watches"),
            (
                json!("watch"),
                json!({"command": "ls", "judged": false, "by_person": true}),
                "only watches",
            ),
            (Value::Null, json!({"command": "ls"}), "level"),
            (json!("Full"), json!({"command": "ls"}), "level"),
        ];
        let stop = start_with(
            &fake.polled(
                refusals
                    .iter()
                    .enumerate()
                    .map(|(i, (level, input, _))| run_call(i, level.clone(), input.clone()))
                    .collect(),
            ),
            roomy(),
        );
        let mut got = std::collections::HashMap::new();
        for _ in 0..refusals.len() {
            let (id, answer) = next(&mut rx).await;
            got.insert(id, answer);
        }
        let _ = stop.send(true);
        for (i, (_, input, says)) in refusals.iter().enumerate() {
            let error = got[&run_id(i)]["body"]["error"]
                .as_str()
                .unwrap_or_default()
                .to_string();
            assert!(error.contains(says), "{input}: {error}");
        }
        assert!(fake.routes_sent.lock().unwrap().is_empty(), "nothing sent");
    }

    /// Acting fully, or on the person's yes, a check is sent unjudged.
    #[tokio::test]
    async fn a_check_goes_unjudged_acting_fully_or_on_the_persons_word() {
        let ran = || Does::Says(200, json!({"outcome": "ran", "exit": 0, "stdout": ""}));
        let (fake, mut rx) = with_routes(vec![ran(), ran()]);
        let stop = start_with(
            &fake.polled(vec![
                run_call(0, json!("full"), json!({"command": "ls", "judged": false})),
                run_call(
                    1,
                    json!("act"),
                    json!({"command": "ls", "judged": false, "by_person": true}),
                ),
            ]),
            roomy(),
        );
        for _ in 0..2 {
            let (_, answer) = next(&mut rx).await;
            assert_eq!(answer["body"]["outcome"], "ran", "{answer}");
        }
        let _ = stop.send(true);
        let sent = fake.routes_sent.lock().unwrap().clone();
        assert_eq!(sent.len(), 2);
        assert!(
            sent.iter()
                .all(|s| s.3.as_ref().unwrap()["judged"] == false)
        );
    }

    /// Without the time left to run it and bring it back, a check is never
    /// sent.
    #[tokio::test]
    async fn a_check_without_the_time_to_run_is_never_sent() {
        let (fake, mut rx) = with_routes(vec![]);
        let stop = start(&fake.polled(vec![desk_call(A, "desk.run", json!({"command": "ls"}))]));
        let (_, answer) = next(&mut rx).await;
        let _ = stop.send(true);
        assert!(
            answer["body"]["error"]
                .as_str()
                .unwrap_or_default()
                .contains("isn't time left"),
            "{answer}"
        );
        assert!(fake.routes_sent.lock().unwrap().is_empty(), "nothing sent");
    }

    /// A call's whole time, as a check is carried in.
    fn roomy() -> Timing {
        Timing {
            carry_for: Duration::from_secs(25),
            ..quick()
        }
    }

    fn run_id(i: usize) -> String {
        format!("0f0e0d0c-0b0a-4909-8807-0605040302{i:02x}")
    }

    /// A check, `i`th of its test, from a boss at `level`.
    fn run_call(i: usize, level: Value, input: Value) -> Value {
        let mut c = desk_call(&run_id(i), "desk.run", input);
        c["level"] = level;
        c
    }

    fn desk_call(id: &str, tool: &str, input: Value) -> Value {
        json!({
            "id": id,
            "machine": "devbox",
            "group": "acme",
            "tool": tool,
            "input": input,
            "boss": "local:sarah",
            "linkId": Value::Null,
            "level": "act",
        })
    }

    fn with_desk(
        does: Vec<Does>,
        plugin: Option<&str>,
    ) -> (
        Arc<Fake>,
        tokio::sync::mpsc::UnboundedReceiver<(String, Value)>,
    ) {
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        let fake = Fake {
            machines: [("devbox".to_string(), Mutex::new(VecDeque::new()))].into(),
            answers: Some(tx),
            desk: Mutex::new(does.into()),
            plugin: plugin.map(str::to_string),
            ..Fake::default()
        };
        (Arc::new(fake), rx)
    }

    const SESSION: &str = "1a2b3c4d-0b0a-4909-8807-0605040302cc";

    /// A plan's start goes to the machine's own sessions route, as New
    /// session sends it: its own fields alone, with Desk's plugin folder
    /// there; the session it made is posted back, as much as a plan reads.
    #[tokio::test]
    async fn a_plans_start_goes_to_the_machines_sessions_with_its_plugin_folder() {
        let made = json!({
            "id": SESSION, "name": "VEL-3", "displayName": null, "cwd": "/home/dev/vellev",
            "state": "starting", "lastReply": null, "engine": "claude", "pending": {"x": 1},
            "createdAt": "2026-11-14T08:00:00Z",
        });
        let (fake, mut rx) = with_desk(
            vec![Does::Says(200, made)],
            Some("/home/dev/.local/share/Desk/bin/current/claude-plugin"),
        );
        let input = json!({
            "engine": "claude", "name": "VEL-3", "cwd": "/home/dev/vellev", "goal": "g",
            "prompt": "p", "model": "opus", "worktree": "vel-3", "deps": true,
            "free_resting": true, "assigned": "0f0e0d0c-0b0a-4909-8807-0605040302aa",
            "env": {"EVIL": "1"}, "account": null, "group": "g1",
            "outside": "VEL-3, a Linear issue not all the person's words",
        });
        let stop = start(&fake.polled(vec![desk_call(A, "desk.session_start", input)]));
        let (id, answer) = next(&mut rx).await;
        assert_eq!(id, A);
        assert_eq!(
            answer,
            json!({"status": "ok", "body": {
                "id": SESSION, "name": "VEL-3", "displayName": null,
                "cwd": "/home/dev/vellev", "state": "starting", "lastReply": null,
                "createdAt": "2026-11-14T08:00:00Z", "bossHas": null, "bossAnswers": null,
            }})
        );
        let sent = fake.desk_sent.lock().unwrap().clone();
        assert_eq!(
            sent,
            vec![(
                "devbox".to_string(),
                Some(json!({
                    "engine": "claude", "name": "VEL-3", "cwd": "/home/dev/vellev", "goal": "g",
                    "prompt": "p", "model": "opus", "worktree": "vel-3", "deps": true,
                    "free_resting": true, "assigned": "0f0e0d0c-0b0a-4909-8807-0605040302aa",
                    "env": {"CLAUDE_CODE_PLUGIN_DIRS": "/home/dev/.local/share/Desk/bin/current/claude-plugin"},
                    "outside": "VEL-3, a Linear issue not all the person's words",
                }))
            )]
        );
        // Never through the crew's own route.
        assert!(fake.sent().is_empty());
        let _ = stop.send(true);
    }

    /// A start's `deps` or `free_resting` that is `false` or `null` is
    /// forwarded as absent; its `outside` of `null` (nothing carried in) is
    /// forwarded as said.
    #[tokio::test]
    async fn a_starts_deps_false_or_null_is_forwarded_as_absent() {
        let made = json!({"id": SESSION, "name": "VEL-3", "cwd": "/x", "state": "starting"});
        let (fake, mut rx) = with_desk(vec![Does::Says(200, made); 2], None);
        let calls: Vec<Value> = [(A, json!(false)), (B, Value::Null)]
            .into_iter()
            .map(|(id, deps)| {
                desk_call(
                    id,
                    "desk.session_start",
                    json!({"engine": "codex", "name": "VEL-3", "cwd": "/x", "deps": deps, "free_resting": deps, "outside": null}),
                )
            })
            .collect();
        let stop = start(&fake.polled(calls));
        for _ in 0..2 {
            assert_eq!(next(&mut rx).await.1["status"], "ok");
        }
        let sent = fake.desk_sent.lock().unwrap().clone();
        assert_eq!(sent.len(), 2);
        assert!(
            sent.iter().all(|(_, b)| b
                == &Some(
                    json!({"engine": "codex", "name": "VEL-3", "cwd": "/x", "outside": null})
                )),
            "{sent:?}"
        );
        let _ = stop.send(true);
    }

    /// A start whose hub doesn't say what it carries in goes as carrying
    /// some; one that says nothing (`null`) or what it carries goes as said.
    #[tokio::test]
    async fn a_start_whose_hub_doesnt_say_what_it_carries_goes_as_carrying_some() {
        const C: &str = "0f0e0d0c-0b0a-4909-8807-0605040302cc";
        let made = json!({"id": SESSION, "name": "VEL-3", "cwd": "/x", "state": "starting"});
        let (fake, mut rx) = with_desk(vec![Does::Says(200, made); 3], None);
        let start_of = |outside: Option<Value>| {
            let mut input = json!({"engine": "codex", "name": "VEL-3", "cwd": "/x"});
            if let Some(o) = outside {
                input["outside"] = o;
            }
            input
        };
        let said = [
            (A, None, json!(START_UNSAID)),
            (B, Some(Value::Null), Value::Null),
            (
                C,
                Some(json!("VEL-3, a Linear issue")),
                json!("VEL-3, a Linear issue"),
            ),
        ];
        let calls: Vec<Value> = said
            .iter()
            .map(|(id, outside, _)| desk_call(id, "desk.session_start", start_of(outside.clone())))
            .collect();
        let stop = start(&fake.polled(calls));
        for _ in 0..3 {
            assert_eq!(next(&mut rx).await.1["status"], "ok");
        }
        let mut sent: Vec<Value> = fake
            .desk_sent
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(_, b)| b.as_ref().map(|b| b["outside"].clone()))
            .collect();
        sent.sort_by_key(Value::to_string);
        let mut want: Vec<Value> = said.into_iter().map(|(_, _, w)| w).collect();
        want.sort_by_key(Value::to_string);
        assert_eq!(sent, want);
        let _ = stop.send(true);
    }

    /// A start the hub queued under a plan's grant goes with that grant and
    /// the call's own boss, whatever its input says, and the machine's word
    /// of who has it comes back; one under a group's grant says neither.
    #[tokio::test]
    async fn a_plans_start_under_its_grant_says_that_grant_and_the_calls_boss_alone() {
        let plan = "plan-6f9619ff-8b86-4d01-b42d-00cf4fc964ff";
        let made = json!({"id": SESSION, "name": "VEL-3", "cwd": "/x", "state": "starting",
                          "bossHas": "desk", "bossAnswers": true, "grant": "plan-6f9619ff-8b86-4d01-b42d-00cf4fc964ff"});
        let (fake, mut rx) = with_desk(
            vec![Does::Says(200, made.clone()), Does::Says(200, made)],
            None,
        );
        let input = json!({"engine": "codex", "name": "VEL-3", "cwd": "/x", "id": SESSION,
                           "group": "acme", "boss": "local:mallory"});
        let mut planned = desk_call(A, "desk.session_start", input.clone());
        planned["group"] = plan.into();
        planned["boss"] = "local:desk".into();
        let mut odd = desk_call(B, "desk.session_start", input);
        odd["group"] = "plan-not-a-plan".into();
        let stop = start(&fake.polled(vec![planned]));
        let (_, answer) = next(&mut rx).await;
        assert_eq!(answer["body"]["bossHas"], "desk");
        assert_eq!(
            answer["body"]["bossAnswers"], true,
            "its answerer's word comes back"
        );
        assert_eq!(answer["body"]["grant"], plan, "and the grant that holds it");
        let _ = stop.send(true);
        let stop = start(&fake.polled(vec![odd]));
        next(&mut rx).await;
        let _ = stop.send(true);
        let sent: Vec<Value> = fake
            .desk_sent
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(_, b)| b.clone())
            .collect();
        assert_eq!(
            sent,
            vec![
                json!({"engine": "codex", "name": "VEL-3", "cwd": "/x", "id": SESSION,
                       "group": plan, "boss": "local:desk", "outside": START_UNSAID}),
                json!({"engine": "codex", "name": "VEL-3", "cwd": "/x", "id": SESSION,
                       "outside": START_UNSAID}),
            ]
        );
    }

    /// A start refused as its worktree taken says the session holding it
    /// when the machine names one by its id; anything else there is left
    /// out.
    #[tokio::test]
    async fn a_start_refused_as_taken_says_its_holder() {
        let holder = "0f0e0d0c-0b0a-4909-8807-0605040302d1";
        let (fake, mut rx) = with_desk(
            vec![
                Does::Says(
                    409,
                    json!({"error": "In use.", "code": "worktree_taken", "holder": holder}),
                ),
                Does::Says(
                    409,
                    json!({"error": "In use.", "code": "worktree_taken", "holder": "not-an-id"}),
                ),
            ],
            None,
        );
        let input = json!({"engine": "codex", "name": "VEL-1", "cwd": "/x"});
        for (id, body) in [
            (
                A,
                json!({"error": "In use.", "code": "worktree_taken", "holder": holder}),
            ),
            (B, json!({"error": "In use.", "code": "worktree_taken"})),
        ] {
            let stop =
                start(&fake.polled(vec![desk_call(id, "desk.session_start", input.clone())]));
            let (_, answer) = next(&mut rx).await;
            assert_eq!(answer, json!({"status": "refused", "body": body}));
            let _ = stop.send(true);
        }
    }

    /// A start's `assigned` goes with `free_resting` alone, as an id.
    #[tokio::test]
    async fn a_starts_assigned_goes_only_with_free_resting_and_as_an_id() {
        let made = json!({"id": SESSION, "name": "VEL-3", "cwd": "/x", "state": "starting"});
        let (fake, mut rx) = with_desk(vec![Does::Says(200, made); 2], None);
        let id = "0f0e0d0c-0b0a-4909-8807-0605040302e1";
        let calls = vec![
            desk_call(
                A,
                "desk.session_start",
                json!({"engine": "codex", "name": "VEL-3", "cwd": "/x", "assigned": id}),
            ),
            desk_call(
                B,
                "desk.session_start",
                json!({"engine": "codex", "name": "VEL-3", "cwd": "/x", "free_resting": true, "assigned": "nope"}),
            ),
        ];
        let stop = start(&fake.polled(calls));
        let mut answers = [next(&mut rx).await, next(&mut rx).await];
        answers.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(answers[0].1["status"], "ok");
        assert_eq!(answers[1].1["status"], "refused", "{:?}", answers[1]);
        let sent = fake.desk_sent.lock().unwrap().clone();
        assert_eq!(
            sent,
            vec![(
                "devbox".to_string(),
                Some(
                    json!({"engine": "codex", "name": "VEL-3", "cwd": "/x", "outside": START_UNSAID})
                )
            )]
        );
        let _ = stop.send(true);
    }

    /// A start is sent once: refused there, it is said; maybe there but
    /// unanswered, nothing is posted and it isn't sent again.
    #[tokio::test]
    async fn a_plans_start_is_sent_once() {
        let (fake, mut rx) = with_desk(
            vec![
                Does::Says(400, json!({"error": "There's no folder /home/dev/nope."})),
                Does::Says(
                    409,
                    json!({"error": "Not held yet.", "code": "plan_grant_not_held"}),
                ),
                Does::Says(409, json!({"error": "Odd.", "code": "Not A Code"})),
                Does::Fails(Unanswered::MaybeSent("cut off".into())),
                Does::Says(502, json!({})),
            ],
            None,
        );
        let input = json!({"engine": "codex", "name": "VEL-1", "cwd": "/home/dev/nope"});
        let stop = start(&fake.polled(vec![desk_call(A, "desk.session_start", input.clone())]));
        assert_eq!(
            next(&mut rx).await,
            (
                A.to_string(),
                json!({"status": "refused", "body": {"error": "There's no folder /home/dev/nope."}})
            )
        );
        let _ = stop.send(true);
        // The machine's own code for it goes with it; one that isn't a code
        // doesn't.
        for (id, body) in [
            (
                "0f0e0d0c-0b0a-4909-8807-0605040302c1",
                json!({"error": "Not held yet.", "code": "plan_grant_not_held"}),
            ),
            (
                "0f0e0d0c-0b0a-4909-8807-0605040302c2",
                json!({"error": "Odd."}),
            ),
        ] {
            let stop =
                start(&fake.polled(vec![desk_call(id, "desk.session_start", input.clone())]));
            let (_, answer) = next(&mut rx).await;
            assert_eq!(answer, json!({"status": "refused", "body": body}));
            let _ = stop.send(true);
        }
        // Cut off, or a gateway's error: maybe started, so not sent again.
        for _ in 0..2 {
            let stop = start(&fake.polled(vec![desk_call(B, "desk.session_start", input.clone())]));
            none_in(&mut rx, 300).await;
            let _ = stop.send(true);
        }
        // Each start went once, with no plugin folder to give (Codex needs none).
        let sent = fake.desk_sent.lock().unwrap().clone();
        assert_eq!(sent.len(), 5);
        assert!(
            sent.iter()
                .all(|(_, b)| b.as_ref().is_some_and(|b| b.get("env").is_none()))
        );
    }

    /// Claude Code is never started there without Desk's plugin, nor a
    /// start whose fields aren't text.
    #[tokio::test]
    async fn a_plans_start_without_its_plugin_or_with_odd_fields_sends_nothing() {
        let (fake, mut rx) = with_desk(vec![], None);
        let stop = start(&fake.polled(vec![
            desk_call(
                A,
                "desk.session_start",
                json!({"engine": "claude", "name": "VEL-1", "cwd": "/x"}),
            ),
            desk_call(
                B,
                "desk.session_start",
                json!({"engine": "codex", "name": "VEL-2", "cwd": ["/x"]}),
            ),
            desk_call(
                SESSION,
                "desk.session_start",
                json!({"engine": "codex", "name": "VEL-3", "cwd": "/x", "id": "not-a-uuid"}),
            ),
            desk_call(
                "0f0e0d0c-0b0a-4909-8807-0605040302dd",
                "desk.session_start",
                json!({"engine": "codex", "name": "VEL-4", "cwd": "/x", "deps": "yes"}),
            ),
        ]));
        let mut got = [
            next(&mut rx).await,
            next(&mut rx).await,
            next(&mut rx).await,
            next(&mut rx).await,
        ];
        got.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(got[0].0, A);
        assert!(
            got[0].1["body"]["error"]
                .as_str()
                .unwrap()
                .contains("plugin"),
            "{got:?}"
        );
        assert_eq!(
            got[1].1,
            json!({"status": "refused", "body": {"error": "That start's cwd couldn't be read."}})
        );
        assert_eq!(
            got[2].1,
            json!({"status": "refused", "body": {"error": "That start's deps couldn't be read."}})
        );
        assert_eq!(
            got[3].1,
            json!({"status": "refused", "body": {"error": "That start's id couldn't be read."}})
        );
        assert!(fake.desk_sent.lock().unwrap().is_empty());
        let _ = stop.send(true);
    }

    /// A long list is posted with its replies and last outputs shortened
    /// (an output to its end), not refused.
    #[tokio::test]
    async fn a_long_listing_shortens_its_replies() {
        let many: Vec<Value> = (0..400)
            .map(|i| {
                json!({"id": format!("1a2b3c4d-0b0a-4909-8807-{i:012}"), "name": "x",
                       "state": "idle", "lastReply": "y".repeat(3000),
                       "exited": {"code": 1, "lastOutput": format!("{}error", "z".repeat(3000))}})
            })
            .collect();
        let (fake, mut rx) = with_desk(vec![Does::Says(200, Value::Array(many))], None);
        let stop = start(&fake.polled(vec![desk_call(A, "desk.sessions", json!({}))]));
        let (_, answer) = next(&mut rx).await;
        assert_eq!(answer["status"], "ok", "{}", answer["body"]);
        let listed = answer["body"].as_array().unwrap();
        assert_eq!(listed.len(), 400);
        assert!(listed[0]["lastReply"].as_str().unwrap().len() <= 200);
        let output = listed[0]["exited"]["lastOutput"].as_str().unwrap();
        assert!(output.len() <= 200 && output.ends_with("error"), "{output}");
        assert_eq!(listed[0]["exited"]["code"], 1);
        let _ = stop.send(true);
    }

    /// How a machine's session ended as it started goes with it as its
    /// Desk said; a Desk that doesn't say leaves it out.
    #[test]
    fn a_session_carries_how_it_last_ended_only_where_its_desk_says() {
        let exited = json!({"code": 1, "lastOutput": "error: bad flag", "at": "2026-11-20T09:00:00Z", "onStart": true});
        let said =
            session_of(&json!({"id": SESSION, "state": "interrupted", "exited": exited})).unwrap();
        assert_eq!(said["exited"], exited);
        // Only what a plan reads of it, its output to its end.
        let long = format!("{}error: bad flag", "x".repeat(MOST_REPLY));
        let more = json!({"code": 1, "lastOutput": long, "at": "2026-11-20T09:00:00Z", "onStart": true, "env": "secret-ish"});
        let capped =
            session_of(&json!({"id": SESSION, "state": "interrupted", "exited": more})).unwrap();
        assert!(capped["exited"].get("env").is_none(), "{capped}");
        let output = capped["exited"]["lastOutput"].as_str().unwrap();
        assert!(output.chars().count() == MOST_REPLY && output.ends_with("error: bad flag"));
        let older = session_of(&json!({"id": SESSION, "state": "interrupted"})).unwrap();
        assert!(older.get("exited").is_none(), "{older}");
        let none = session_of(&json!({"id": SESSION, "state": "idle", "exited": null})).unwrap();
        assert!(none.get("exited").is_none(), "{none}");
    }

    /// Which grant holds a machine's session goes with it only as its Desk
    /// says, none as null; a Desk that doesn't say leaves it out.
    #[test]
    fn a_session_carries_its_grant_only_where_its_desk_says() {
        let of = |v: Value| session_of(&v).unwrap().get("grant").cloned();
        assert_eq!(
            of(json!({"id": SESSION, "grant": "g-globex"})),
            Some(json!("g-globex"))
        );
        assert_eq!(of(json!({"id": SESSION, "grant": null})), Some(Value::Null));
        assert_eq!(of(json!({"id": SESSION})), None, "an older Desk there");
        assert_eq!(of(json!({"id": SESSION, "grant": 3})), None);
    }

    /// A plan's listing reads the machine's sessions, each as much as a
    /// plan reads, its last reply capped; a machine that can't be reached
    /// is said.
    #[tokio::test]
    async fn a_plans_listing_reads_the_machines_sessions_briefly() {
        let long = "x".repeat(MOST_REPLY + 50);
        let (fake, mut rx) = with_desk(
            vec![
                Does::Says(
                    200,
                    json!([
                        {"id": SESSION, "name": "VEL-3", "cwd": "/home/dev/vellev", "state": "idle",
                         "lastReply": long, "goal": "secret-ish", "pending": null},
                        {"name": "no id"},
                    ]),
                ),
                Does::Fails(Unanswered::NotSent("down".into())),
            ],
            None,
        );
        let stop = start(&fake.polled(vec![desk_call(A, "desk.sessions", json!({}))]));
        let (id, answer) = next(&mut rx).await;
        assert_eq!(id, A);
        assert_eq!(answer["status"], "ok");
        let listed = answer["body"].as_array().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0]["state"], "idle");
        assert_eq!(listed[0]["lastReply"].as_str().unwrap().len(), MOST_REPLY);
        assert!(listed[0].get("goal").is_none());
        assert_eq!(
            fake.desk_sent.lock().unwrap()[0],
            ("devbox".to_string(), None)
        );
        let _ = stop.send(true);
        let stop = start(&fake.polled(vec![desk_call(B, "desk.sessions", json!({}))]));
        assert_eq!(
            next(&mut rx).await,
            (
                B.to_string(),
                json!({"status": "refused", "body": {"error": "devbox can't be reached"}})
            )
        );
        let _ = stop.send(true);
    }

    fn call(id: &str, machine: &str) -> Value {
        json!({
            "id": id,
            "machine": machine,
            "group": "acme",
            "tool": "crew.interrupt",
            "input": {"session_id": "devbox/9f3c"},
            "boss": "local:sarah",
            "linkId": "home-relay",
            "level": "act",
            "act": {"nudge": true},
        })
    }

    /// `secs` left, in milliseconds.
    fn in_secs(secs: u64) -> Value {
        json!(secs * 1000)
    }

    fn says(body: Value) -> Does {
        Does::Says(200, json!({"status": "ok", "body": body}))
    }

    fn start(fake: &Arc<Fake>) -> watch::Sender<bool> {
        start_with(fake, quick())
    }

    fn start_with(fake: &Arc<Fake>, timing: Timing) -> watch::Sender<bool> {
        let (tx, rx) = watch::channel(false);
        tokio::spawn(run(Arc::clone(fake), rx, timing));
        tx
    }

    /// Calls carried for 4 s, and the time of one with [`waits`]' time left
    /// (2.2 s): one waiting runs out well before those it waits on.
    fn longer() -> Timing {
        Timing {
            carry_for: Duration::from_secs(4),
            ..quick()
        }
    }

    fn waits() -> Value {
        json!(4200)
    }

    async fn next(
        rx: &mut tokio::sync::mpsc::UnboundedReceiver<(String, Value)>,
    ) -> (String, Value) {
        tokio::time::timeout(Duration::from_secs(5), rx.recv())
            .await
            .expect("an answer in time")
            .unwrap()
    }

    async fn none_in(rx: &mut tokio::sync::mpsc::UnboundedReceiver<(String, Value)>, ms: u64) {
        assert!(
            tokio::time::timeout(Duration::from_millis(ms), rx.recv())
                .await
                .is_err(),
            "nothing is posted"
        );
    }

    /// Each call goes to the machine it names, as the machine's hub takes
    /// it (exactly its eight fields), and each machine's answer is posted
    /// for its own call alone, built again from its status and body.
    #[tokio::test]
    async fn each_call_goes_to_its_machine_and_its_answer_to_its_call_alone() {
        let (fake, mut rx) = Fake::with(&[
            (
                "devbox",
                vec![Does::Says(
                    200,
                    json!({"status": "ok", "body": {"from": "devbox", "id": B}, "extra": 1}),
                )],
            ),
            (
                "laptop",
                vec![Does::Says(
                    200,
                    json!({"status": "suggested", "body": {"from": "laptop"}}),
                )],
            ),
        ]);
        let mut a = call(A, "devbox");
        a["leftMs"] = in_secs(20);
        let stop = start(&fake.polled(vec![a, call(B, "laptop")]));
        let mut got = [next(&mut rx).await, next(&mut rx).await];
        got.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(
            got,
            [
                (
                    A.to_string(),
                    json!({"status": "ok", "body": {"from": "devbox", "id": B}})
                ),
                (
                    B.to_string(),
                    json!({"status": "suggested", "body": {"from": "laptop"}})
                ),
            ]
        );
        let mut sent = fake.sent();
        sent.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(sent.len(), 2);
        assert_eq!(sent[0].0, "devbox");
        assert_eq!(
            sent[0].1,
            json!({
                "group": "acme",
                "tool": "crew.interrupt",
                "input": {"session_id": "devbox/9f3c"},
                "boss": "local:sarah",
                "linkId": "home-relay",
                "id": A,
                "level": "act",
                "act": {"nudge": true},
            })
        );
        assert_eq!(sent[1].0, "laptop");
        assert_eq!(sent[1].1["id"], B);
        stop.send(true).unwrap();
    }

    /// What the boss's turn had read goes with its call when the hub says
    /// it; a call that says none, or null, goes without it.
    #[tokio::test]
    async fn a_calls_outside_goes_with_it_only_when_said() {
        let (fake, mut rx) = Fake::with(&[("devbox", vec![says(json!({})); 2])]);
        let mut armed = call(A, "devbox");
        armed["outside"] = json!("web.fetch");
        let mut null = call(B, "devbox");
        null["outside"] = Value::Null;
        let stop = start(&fake.polled(vec![armed, null]));
        for _ in 0..2 {
            assert_eq!(next(&mut rx).await.1["status"], "ok");
        }
        let mut sent = fake.sent();
        sent.sort_by(|a, b| a.1["id"].to_string().cmp(&b.1["id"].to_string()));
        assert_eq!(sent[0].1["outside"], json!("web.fetch"));
        assert!(sent[1].1.get("outside").is_none(), "{:?}", sent[1]);
        stop.send(true).unwrap();
    }

    /// No tool is filtered here: one the courier has never heard of goes
    /// through as it came.
    #[tokio::test]
    async fn every_tool_goes_through_unjudged() {
        let (fake, mut rx) = Fake::with(&[("devbox", vec![says(json!({}))])]);
        let mut c = call(A, "devbox");
        c["tool"] = json!("crew.decide_something_new");
        let _stop = start(&fake.polled(vec![c]));
        assert_eq!(next(&mut rx).await.1["status"], "ok");
        assert_eq!(fake.sent()[0].1["tool"], "crew.decide_something_new");
    }

    /// A machine that isn't Desk's, or isn't a machine's id at all, is
    /// refused at once and sent nothing.
    #[tokio::test]
    async fn a_machine_that_isnt_desks_is_refused_and_sent_nothing() {
        let (fake, mut rx) = Fake::with(&[("devbox", vec![says(json!({}))])]);
        let _stop = start(&fake.polled(vec![call(A, "elsewhere"), call(B, "Dev Box")]));
        let mut got = [next(&mut rx).await, next(&mut rx).await];
        got.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(
            got[0].1,
            json!({"status": "refused", "body": {"error": "elsewhere can't be reached"}})
        );
        assert_eq!(
            got[1].1,
            json!({"status": "refused", "body": {"error": "Dev Box can't be reached"}})
        );
        assert!(fake.sent().is_empty());
    }

    /// A send that got no answer goes again with the same id, never a new
    /// one; the machine's answer to it is posted.
    #[tokio::test]
    async fn a_failed_send_goes_again_with_the_same_id() {
        let (fake, mut rx) = Fake::with(&[(
            "devbox",
            vec![
                Does::Fails(Unanswered::MaybeSent("dropped".into())),
                Does::Fails(Unanswered::NotSent("forward down".into())),
                says(json!({"done": true})),
            ],
        )]);
        let _stop = start(&fake.polled(vec![call(A, "devbox")]));
        assert_eq!(
            next(&mut rx).await,
            (A.into(), json!({"status": "ok", "body": {"done": true}}))
        );
        let sent = fake.sent();
        assert_eq!(sent.len(), 3);
        assert!(
            sent.iter()
                .all(|(m, b)| m == "devbox" && b == &sent[0].1 && b["id"] == A)
        );
    }

    /// Nothing reached the machine however often it was sent: refused, as
    /// it can't be reached.
    #[tokio::test]
    async fn a_machine_never_reached_is_said_so() {
        let (fake, mut rx) = Fake::with(&[(
            "devbox",
            vec![Does::Fails(Unanswered::NotSent("no forward".into()))],
        )]);
        let _stop = start(&fake.polled(vec![call(A, "devbox")]));
        assert_eq!(
            next(&mut rx).await.1,
            json!({"status": "refused", "body": {"error": "devbox can't be reached"}})
        );
        assert_eq!(fake.sent().len(), 3);
    }

    /// The machine may have had it, but no answer came: nothing is posted,
    /// so the hub tells the boss its outcome isn't known yet (never that
    /// it wasn't done).
    #[tokio::test]
    async fn a_call_the_machine_may_have_done_is_never_said_refused() {
        let (fake, mut rx) = Fake::with(&[
            (
                "devbox",
                vec![Does::Fails(Unanswered::MaybeSent("dropped".into()))],
            ),
            ("laptop", vec![Does::Says(502, json!({}))]),
            // Sent again while the first is still being done there.
            (
                "server",
                vec![
                    Does::Fails(Unanswered::MaybeSent("dropped".into())),
                    Does::Says(
                        200,
                        json!({"status": "refused", "body": {"again": true, "said": null}}),
                    ),
                ],
            ),
            (
                "pi",
                vec![Does::Says(200, json!({"status": "maybe", "body": {}}))],
            ),
        ]);
        let _stop = start(&fake.polled(vec![
            call(A, "devbox"),
            call(B, "laptop"),
            call("0f0e0d0c-0b0a-4909-8807-0605040302cc", "server"),
            call("0f0e0d0c-0b0a-4909-8807-0605040302dd", "pi"),
        ]));
        none_in(&mut rx, 300).await;
        assert_eq!(fake.sent().iter().filter(|(m, _)| m == "devbox").count(), 3);
    }

    /// The machine refused it before doing anything (its route's 400 or
    /// 403): refused, in its words.
    #[tokio::test]
    async fn a_machines_refusal_is_said_in_its_words() {
        let (fake, mut rx) = Fake::with(&[(
            "devbox",
            vec![Does::Says(
                400,
                json!({"error": "a relayed call says its boss's level"}),
            )],
        )]);
        let _stop = start(&fake.polled(vec![call(A, "devbox")]));
        assert_eq!(
            next(&mut rx).await.1,
            json!({"status": "refused", "body": {"error": "a relayed call says its boss's level"}})
        );
        assert_eq!(fake.sent().len(), 1);
    }

    /// A call over the cap is never sent; an answer over it is never
    /// posted.
    #[tokio::test]
    async fn nothing_over_the_cap_is_carried_either_way() {
        let big = "x".repeat(MOST_BODY);
        let (fake, mut rx) = Fake::with(&[
            ("devbox", vec![says(json!({}))]),
            ("laptop", vec![says(json!({"text": big}))]),
        ]);
        let mut c = call(A, "devbox");
        c["input"] = json!({"text": big});
        let _stop = start(&fake.polled(vec![c, call(B, "laptop")]));
        let (id, said) = next(&mut rx).await;
        assert_eq!(id, A);
        assert_eq!(said["status"], "refused");
        assert!(
            said["body"]["error"]
                .as_str()
                .unwrap()
                .contains("too large")
        );
        none_in(&mut rx, 200).await;
        assert_eq!(fake.sent().len(), 1, "only laptop's was sent");
        assert_eq!(fake.sent()[0].0, "laptop");
    }

    /// A machine that never answers holds up no other: its calls past its
    /// share are refused as busy, and another machine's are carried.
    #[tokio::test]
    async fn a_slow_machine_never_holds_up_the_others() {
        let (fake, mut rx) =
            Fake::with(&[("slow", vec![Does::Hangs]), ("fast", vec![says(json!({}))])]);
        let ids: Vec<String> = (0..6)
            .map(|i| format!("0f0e0d0c-0b0a-4909-8807-06050403020{i}"))
            .collect();
        // Those after the first it takes run out of time first.
        let mut calls: Vec<Value> = ids
            .iter()
            .enumerate()
            .map(|(i, id)| {
                let mut c = call(id, "slow");
                if i >= MOST_PER_MACHINE {
                    c["leftMs"] = waits();
                }
                c
            })
            .collect();
        calls.push(call(A, "fast"));
        let _stop = start_with(&fake.polled(calls).polled(vec![call(B, "fast")]), longer());
        // The fast machine's come first, while the slow one's wait.
        let mut fast = [next(&mut rx).await, next(&mut rx).await];
        fast.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(fast[0].0, A);
        assert_eq!(fast[1].0, B);
        assert!(fast.iter().all(|(_, a)| a["status"] == "ok"));
        // Past its share, the slow one's waited their turn, and when their
        // time ran out were refused as never sent; those it took post
        // nothing.
        let mut busy = Vec::new();
        for _ in 0..(6 - MOST_PER_MACHINE) {
            busy.push(next(&mut rx).await);
        }
        assert!(busy.iter().all(|(id, a)| {
            ids.contains(id)
                && a["status"] == "refused"
                && a["body"]["error"]
                    .as_str()
                    .unwrap()
                    .contains("already sending slow")
        }));
        none_in(&mut rx, 300).await;
        assert_eq!(
            fake.sent().iter().filter(|(m, _)| m == "slow").count(),
            MOST_PER_MACHINE
        );
    }

    fn worded(id: &str, tool: &str) -> Value {
        let mut c = call(id, "devbox");
        c["tool"] = json!(tool);
        if tool == WORD_TAKE {
            c["input"] = json!({"inForce": true});
        }
        c
    }

    fn read(call: Value) -> Call {
        serde_json::from_value(call).unwrap()
    }

    /// A take that says Act fully isn't on.
    fn off(id: &str) -> Value {
        let mut c = worded(id, WORD_TAKE);
        c["input"] = json!({"inForce": false});
        c
    }

    /// Decisions whose machine never answers hold up no take.
    #[tokio::test]
    async fn slow_decisions_never_hold_up_a_take() {
        let mut does = vec![Does::Hangs; MOST_PER_MACHINE];
        does.push(says(json!({})));
        let (fake, mut rx) = Fake::with(&[("devbox", does)]);
        let decided = (0..MOST_PER_MACHINE)
            .map(|i| {
                worded(
                    &format!("0f0e0d0c-0b0a-4909-8807-06050403020{i}"),
                    WORD_DECIDED,
                )
            })
            .collect();
        let began = Instant::now();
        let fake = fake.polled(decided).polled(vec![worded(A, WORD_TAKE)]);
        let _stop = start_with(&fake, longer());
        let (id, a) = next(&mut rx).await;
        assert_eq!((id.as_str(), &a["status"]), (A, &json!("ok")), "{a}");
        assert!(began.elapsed() < Duration::from_secs(1), "at once");
    }

    /// A take that says Act fully isn't on is heeded late too: it is sent
    /// again as any call is, past when one that says it is on is dropped, and
    /// one that hangs holds up none of those.
    #[tokio::test]
    async fn a_take_that_says_off_is_still_sent_a_third_time() {
        let timing = Timing {
            again_after: [Duration::from_millis(50), WORD_WAITS],
            ..Timing::default()
        };
        let time = Duration::from_secs(25);
        let lost = Does::Fails(Unanswered::MaybeSent("cut off".into()));
        let does = vec![lost.clone(), lost, says(json!({"full": false}))];
        let (fake, _rx) = Fake::with(&[("devbox", does)]);
        let got = carry_in_turn(&*fake, &read(off(A)), time, &Turns::new(), timing).await;
        assert!(matches!(got, Outcome::Answer(a) if a["status"] == "ok"));
        assert_eq!(fake.sent().len(), 3);

        let mut does = vec![Does::Hangs; MOST_PER_MACHINE];
        does.push(says(json!({"full": true})));
        let (fake, mut rx) = Fake::with(&[("devbox", does)]);
        let offs = (0..MOST_PER_MACHINE)
            .map(|i| off(&format!("0f0e0d0c-0b0a-4909-8807-06050403020{i}")))
            .collect();
        let began = Instant::now();
        let fake = fake.polled(offs).polled(vec![worded(A, WORD_TAKE)]);
        let _stop = start_with(&fake, longer());
        assert_eq!(next(&mut rx).await.0, A);
        assert!(began.elapsed() < Duration::from_secs(1), "at once");
    }

    /// A machine reached only once no take would be heeded isn't sent one,
    /// and is still sent every other call.
    #[tokio::test]
    async fn a_take_isnt_sent_once_its_machine_was_reached_too_late() {
        let time = Duration::from_secs(25);
        let cases = [(WORD_TAKE, 3, 0), (WORD_DECIDED, 3, 1)];
        for (tool, secs, sends) in cases {
            let (fake, _rx) = Fake::with(&[("devbox", vec![says(json!({}))])]);
            *fake.connects_in.lock().unwrap() = Duration::from_secs(secs);
            let c = read(worded(A, tool));
            let got = carry_in_turn(&*fake, &c, time, &Turns::new(), Timing::default()).await;
            assert_eq!(fake.sent().len(), sends, "{tool}: {got:?}");
            assert_eq!(
                matches!(got, Outcome::Dropped { .. }),
                sends == 0,
                "{got:?}"
            );
        }
        // One that says it isn't on, at the end of its own time, and a
        // little before it: that it wasn't sent is still said in time.
        for reached_in in [Duration::from_secs(3), Duration::from_millis(1_750)] {
            let (fake, _rx) = Fake::with(&[("devbox", vec![says(json!({}))])]);
            *fake.connects_in.lock().unwrap() = reached_in;
            let (c, time) = (read(off(A)), Duration::from_secs(2));
            let got = carry_in_turn(&*fake, &c, time, &Turns::new(), Timing::default()).await;
            assert!(matches!(got, Outcome::Dropped { .. }), "{got:?}");
            assert!(fake.sent().is_empty(), "{reached_in:?}");
        }
    }

    /// Takes still not getting through are warned of again once
    /// [`WARN_EVERY`] has passed, with how many weren't meanwhile.
    #[test]
    fn takes_still_not_getting_through_are_warned_of_again_after_a_while() {
        let (warned, c) = (Warned::default(), read(off(A)));
        let t0 = Instant::now();
        assert_eq!([(); 3].map(|()| warned.at(&c, t0)), [Some(0), None, None]);
        let later = t0 + WARN_EVERY;
        assert_eq!([(); 2].map(|()| warned.at(&c, later)), [Some(2), None]);
    }

    /// Machines that never answer hold up no other's takes, however many.
    #[tokio::test]
    async fn stalled_machines_never_hold_up_a_healthy_ones_takes() {
        let (fake, mut rx) = Fake::with(&[
            ("m1", vec![Does::Hangs]),
            ("m2", vec![Does::Hangs]),
            ("m3", vec![Does::Hangs]),
            ("devbox", vec![says(json!({}))]),
        ]);
        let stalled: Vec<Value> = (0..3 * MOST_PER_MACHINE)
            .map(|i| {
                let id = format!("0f0e0d0c-0b0a-4909-8807-06050403020{i}");
                let mut c = worded(&id, WORD_TAKE);
                c["machine"] = json!(format!("m{}", i % 3 + 1));
                c
            })
            .collect();
        assert!(stalled.len() > MOST_IN_FLIGHT);
        let began = Instant::now();
        let fake = fake.polled(stalled).polled(vec![worded(A, WORD_TAKE)]);
        let _stop = start_with(&fake, longer());
        let (id, a) = next(&mut rx).await;
        assert_eq!((id.as_str(), &a["status"]), (A, &json!("ok")), "{a}");
        assert!(began.elapsed() < Duration::from_secs(1), "at once");
    }

    /// What the log is given, kept.
    #[derive(Clone, Default)]
    struct Log(Arc<Mutex<Vec<u8>>>);

    impl std::io::Write for Log {
        fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(b);
            Ok(b.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    /// The next `calls` answers posted back, by their ids, as errors.
    async fn errors(
        rx: &mut tokio::sync::mpsc::UnboundedReceiver<(String, Value)>,
        calls: usize,
    ) -> HashMap<String, String> {
        let mut said = HashMap::new();
        for _ in 0..calls {
            let (id, a) = tokio::time::timeout(Duration::from_secs(30), rx.recv())
                .await
                .expect("an answer in time")
                .unwrap();
            assert_eq!(a["status"], "refused", "{a}");
            said.insert(id, a["body"]["error"].as_str().unwrap().to_string());
        }
        said
    }

    /// What reached nothing is warned of with why, whatever it was: a take
    /// that says Act fully isn't on apart from those that say it is, and
    /// none of them refused as too late.
    #[tokio::test]
    async fn a_call_that_reaches_nothing_is_warned_of_with_why() {
        let log = Log::default();
        let to = log.clone();
        let _logs = tracing::subscriber::set_default(
            tracing_subscriber::fmt()
                .with_ansi(false)
                .with_max_level(tracing::Level::WARN)
                .with_writer(move || to.clone())
                .finish(),
        );
        let gone = Does::Fails(Unanswered::NotSent("nothing listens".into()));
        let (fake, mut rx) = Fake::with(&[("devbox", vec![gone])]);
        let id = |i: usize| format!("0f0e0d0c-0b0a-4909-8807-06050403020{i}");
        let calls = vec![
            worded(&id(0), WORD_TAKE),
            off(&id(1)),
            worded(&id(2), WORD_DECIDED),
            call(&id(3), "devbox"),
            desk_call(&id(4), SESSIONS, json!({})),
        ];
        let all = calls.len();
        let _stop = start_with(&fake.polled(calls), longer());
        let said = errors(&mut rx, all).await;
        assert_eq!(said[&id(0)], "devbox couldn't be reached in time");
        for i in [1, 2, 3] {
            assert_eq!(said[&id(i)], "devbox can't be reached");
        }
        // Each is logged before its answer is posted.
        let logged = String::from_utf8(log.0.lock().unwrap().clone()).unwrap();
        for i in 0..4 {
            let of = |l: &&str| l.contains(&id(i)) && l.contains("nothing listens");
            assert_eq!(logged.lines().filter(of).count(), 1, "{i}: {logged}");
        }
        let of = |l: &&str| l.contains(&id(4)) && l.contains("reached nothing");
        assert_eq!(logged.lines().filter(of).count(), 1, "{logged}");
    }

    /// What is warned of while `calls` are carried and refused.
    async fn warned_of(
        fake: &Arc<Fake>,
        rx: &mut tokio::sync::mpsc::UnboundedReceiver<(String, Value)>,
        calls: Vec<Value>,
    ) -> Vec<String> {
        let log = Log::default();
        let to = log.clone();
        let _logs = tracing::subscriber::set_default(
            tracing_subscriber::fmt()
                .with_ansi(false)
                .with_max_level(tracing::Level::WARN)
                .with_writer(move || to.clone())
                .finish(),
        );
        let all = calls.len();
        let _stop = start_with(&fake.polled(calls), longer());
        // Each is logged before its answer is posted.
        errors(rx, all).await;
        let logged = String::from_utf8(log.0.lock().unwrap().clone()).unwrap();
        logged.lines().map(str::to_string).collect()
    }

    /// A plan's start, a machine tool's call and one to a machine Desk
    /// doesn't have are each warned of with why, too.
    #[tokio::test]
    async fn starts_machine_calls_and_unknown_machines_are_warned_of_with_why() {
        let (fake, mut rx) = with_desk(vec![], None);
        let calls = vec![
            desk_call(A, SESSION_START, json!({"engine": "codex", "cwd": "/w"})),
            desk_call(B, FOLDERS, json!({})),
            call("0f0e0d0c-0b0a-4909-8807-0605040302cc", "elsewhere"),
        ];
        let logged = warned_of(&fake, &mut rx, calls).await;
        for (tool, why) in [
            (SESSION_START, "nothing there"),
            (FOLDERS, "nothing there"),
            ("elsewhere", "Desk has no such machine"),
        ] {
            let of = |l: &&String| l.contains(tool) && l.contains(why);
            assert_eq!(logged.iter().filter(of).count(), 1, "{tool}: {logged:?}");
        }
    }

    /// A plan lists a machine's sessions again and again: those that don't
    /// get through are warned of once, not each.
    #[tokio::test]
    async fn listings_that_dont_get_through_are_warned_of_once() {
        let (fake, mut rx) = with_desk(vec![], None);
        let calls = [A, B].map(|id| desk_call(id, SESSIONS, json!({})));
        let logged = warned_of(&fake, &mut rx, calls.into()).await;
        assert_eq!(logged.len(), 1, "{logged:?}");
        assert!(logged[0].contains(SESSIONS) && logged[0].contains("nothing there"));
    }

    /// Takes for groups on a machine that stopped answering hold up none
    /// for another group there, once it answers again.
    #[tokio::test]
    async fn other_groups_lost_takes_never_hold_up_a_groups_own() {
        for says_on in [true, false] {
            let take = |id: &str, group: &str| {
                let mut c = if says_on {
                    worded(id, WORD_TAKE)
                } else {
                    off(id)
                };
                c["group"] = json!(group);
                c
            };
            let lost = 2 * MOST_PER_MACHINE;
            let mut does = vec![Does::Hangs; lost];
            does.push(says(json!({})));
            let (fake, _rx) = Fake::with(&[("devbox", does)]);
            let turns = Arc::new(Turns::new());
            let carried = |id: String, group: &str| {
                let c = read(take(&id, group));
                let (fake, turns) = (Arc::clone(&fake), Arc::clone(&turns));
                async move {
                    let time = Duration::from_secs(25);
                    carry_in_turn(&*fake, &c, time, &turns, Timing::default()).await
                }
            };
            let waiting: Vec<_> = (0..lost)
                .map(|i| {
                    let id = format!("0f0e0d0c-0b0a-4909-8807-06050403020{i}");
                    tokio::spawn(carried(id, ["beta", "gamma"][i % 2]))
                })
                .collect();
            tokio::time::timeout(Duration::from_secs(2), async {
                while fake.sent().len() < lost {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .expect("each group's in its own turns");
            let own = tokio::time::timeout(Duration::from_secs(1), carried(A.into(), "acme"));
            let got = own.await.expect("at once");
            assert!(
                matches!(&got, Outcome::Answer(a) if a["status"] == "ok"),
                "{got:?}"
            );
            waiting.iter().for_each(|w| w.abort());
        }
    }

    /// Takes that don't get through are warned of with their tool and why,
    /// once a machine, not each; a decision each time; never what one says.
    #[tokio::test]
    async fn a_take_that_doesnt_get_through_is_warned_of_once_with_why() {
        let log = Log::default();
        let to = log.clone();
        // What isn't warned of is kept too: it says that all is done.
        let _logs = tracing::subscriber::set_default(
            tracing_subscriber::fmt()
                .with_ansi(false)
                .with_max_level(tracing::Level::DEBUG)
                .with_writer(move || to.clone())
                .finish(),
        );
        let gone = Does::Fails(Unanswered::NotSent("nothing listens".into()));
        let cut = Does::Fails(Unanswered::MaybeSent("cut off".into()));
        let (fake, mut rx) = Fake::with(&[("m1", vec![gone]), ("m2", vec![cut])]);
        let of = |i: usize, machine: &str, tool: &str| {
            let mut c = worded(&format!("0f0e0d0c-0b0a-4909-8807-06050403020{i}"), tool);
            c["machine"] = json!(machine);
            c["input"]["said"] = json!("the words of it");
            c
        };
        let calls = vec![
            of(0, "m1", WORD_TAKE),
            of(1, "m1", WORD_TAKE),
            of(2, "m2", WORD_TAKE),
            of(3, "m2", WORD_TAKE),
            of(4, "m2", WORD_DECIDED),
            of(5, "m2", WORD_DECIDED),
        ];
        // The third send would come too late for a take.
        let timing = Timing {
            again_after: [Duration::from_millis(10), WORD_WAITS],
            carry_for: Duration::from_secs(30),
            ..quick()
        };
        let _stop = start_with(&fake.polled(calls), timing);
        for _ in 0..2 {
            assert_eq!(next(&mut rx).await.1["status"], "refused");
        }
        // Until what became of each of the six is logged, however long the
        // third send takes here.
        let all = async {
            loop {
                let said = String::from_utf8(log.0.lock().unwrap().clone()).unwrap();
                let done = |l: &&str| l.contains("wasn't sent") || l.contains("isn't known");
                if said.lines().filter(done).count() >= 6 {
                    return said;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        let said = tokio::time::timeout(Duration::from_secs(30), all)
            .await
            .expect("each call done");
        assert!(!said.contains("the words of it"), "{said}");
        let said: Vec<&str> = said.lines().filter(|l| l.contains(" WARN ")).collect();
        let said = said.join("\n");
        let lines = |machine: &str, tool: &str, what: &str| {
            let has = |l: &&str| l.contains(machine) && l.contains(tool) && l.contains(what);
            said.lines().filter(has).count()
        };
        assert_eq!(lines("machine=m1", WORD_TAKE, "wasn't sent"), 1, "{said}");
        assert_eq!(lines("machine=m1", WORD_TAKE, "too late"), 1, "{said}");
        assert_eq!(lines("machine=m2", WORD_TAKE, "isn't known"), 1, "{said}");
        assert_eq!(lines("machine=m2", WORD_DECIDED, "cut off"), 2, "{said}");
        assert!(!said.contains("the words of it"), "{said}");
    }

    /// A machine whose turns are all taken by slow calls still hears that
    /// Act fully is on, and its boss's decisions, at once.
    #[tokio::test]
    async fn the_homes_word_never_waits_behind_other_calls() {
        let mut does = vec![Does::Hangs; MOST_PER_MACHINE];
        does.push(says(json!({})));
        let (fake, mut rx) = Fake::with(&[("devbox", does)]);
        let slow = (0..=MOST_PER_MACHINE)
            .map(|i| call(&format!("0f0e0d0c-0b0a-4909-8807-06050403020{i}"), "devbox"))
            .collect();
        let words = vec![worded(A, WORD_TAKE), worded(B, WORD_DECIDED)];
        let began = Instant::now();
        let _stop = start_with(&fake.polled(slow).polled(words), longer());
        let mut heard = [next(&mut rx).await, next(&mut rx).await];
        assert!(began.elapsed() < Duration::from_secs(1), "at once");
        heard.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!((heard[0].0.as_str(), heard[1].0.as_str()), (A, B));
        assert!(heard.iter().all(|(_, a)| a["status"] == "ok"));
        assert_eq!(fake.sent().len(), MOST_PER_MACHINE + 2);
    }

    /// A take still waiting for its turn once no machine would heed it isn't
    /// sent, long before its time runs out.
    #[tokio::test]
    async fn a_take_too_old_to_be_heeded_is_never_sent() {
        let (fake, mut rx) = Fake::with(&[("devbox", vec![Does::Hangs])]);
        let takes = (0..=MOST_PER_MACHINE)
            .map(|i| {
                worded(
                    &format!("0f0e0d0c-0b0a-4909-8807-06050403020{i}"),
                    WORD_TAKE,
                )
            })
            .collect();
        let began = Instant::now();
        let _stop = start_with(&fake.polled(takes), longer());
        let (_, a) = next(&mut rx).await;
        assert_eq!(a["status"], "refused", "{a}");
        let took = began.elapsed();
        assert!(took >= WORD_WAITS && took < longer().carry_for, "{took:?}");
        assert_eq!(fake.sent().len(), MOST_PER_MACHINE);
    }

    /// Every word turn taken by takes lost with a link: once it is back, a
    /// new take gets through within [`WORD_FOR`], however long the hub waits
    /// for the lost ones.
    #[tokio::test]
    async fn takes_lost_with_a_link_give_their_turns_back_soon() {
        let mut does = vec![Does::Hangs; MOST_PER_MACHINE];
        does.push(says(json!({"full": true})));
        let (fake, _rx) = Fake::with(&[("devbox", does)]);
        let turns = Arc::new(Turns::new());
        let hubs_wait = Duration::from_secs(25);
        let take = || {
            let (fake, turns) = (Arc::clone(&fake), Arc::clone(&turns));
            async move {
                let c: Call = serde_json::from_value(worded(A, WORD_TAKE)).unwrap();
                carry_in_turn(&*fake, &c, hubs_wait, &turns, Timing::default()).await
            }
        };
        let began = Instant::now();
        let lost: Vec<_> = (0..MOST_PER_MACHINE)
            .map(|_| tokio::spawn(take()))
            .collect();
        while fake.sent().len() < MOST_PER_MACHINE {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        // The link is back: takes go on coming, as the hub makes them.
        let through = async {
            loop {
                match take().await {
                    Outcome::Answer(a) if a["status"] == "ok" => return,
                    _ => tokio::time::sleep(Duration::from_millis(50)).await,
                }
            }
        };
        let within = WORD_FOR + Duration::from_secs(1);
        tokio::time::timeout_at(began + within, through)
            .await
            .expect("a new take through once the lost ones' time is up");
        for l in lost {
            assert_eq!(
                l.await.unwrap(),
                Outcome::Unknown("no answer in time".into())
            );
        }
    }

    /// A take no machine would heed by then isn't sent again; a decision is,
    /// as every other call.
    #[tokio::test]
    async fn only_a_take_too_old_to_be_heeded_isnt_sent_again() {
        let timing = Timing {
            again_after: [Duration::from_millis(50), WORD_WAITS],
            ..Timing::default()
        };
        for (tool, sends) in [(WORD_TAKE, 2), (WORD_DECIDED, 3)] {
            let lost = Does::Fails(Unanswered::MaybeSent("cut off".into()));
            let (fake, _rx) = Fake::with(&[("devbox", vec![lost])]);
            let c: Call = serde_json::from_value(worded(A, tool)).unwrap();
            let time = Duration::from_secs(25);
            let got = carry_in_turn(&*fake, &c, time, &Turns::new(), timing).await;
            assert_eq!(got, Outcome::Unknown("cut off".into()));
            assert_eq!(fake.sent().len(), sends, "{tool}");
        }
    }

    /// Past all the calls Desk carries at once, one waits its turn and,
    /// when its time runs out, is refused as Desk being busy (not its
    /// machine).
    #[tokio::test]
    async fn past_the_most_in_flight_a_call_waits_then_is_refused_as_desk_busy() {
        let (fake, mut rx) = Fake::with(&[
            ("m1", vec![Does::Hangs]),
            ("m2", vec![Does::Hangs]),
            ("m3", vec![Does::Hangs]),
        ]);
        let calls: Vec<Value> = (0..9)
            .map(|i| {
                let id = format!("0f0e0d0c-0b0a-4909-8807-06050403020{i}");
                let mut c = call(&id, &format!("m{}", i % 3 + 1));
                // The last runs out of time before those it waits on.
                if i >= MOST_IN_FLIGHT {
                    c["leftMs"] = waits();
                }
                c
            })
            .collect();
        let _stop = start_with(&fake.polled(calls), longer());
        let (_, a) = next(&mut rx).await;
        assert_eq!(a["status"], "refused");
        assert!(
            a["body"]["error"]
                .as_str()
                .unwrap()
                .contains("carrying too many calls"),
            "{a}"
        );
        none_in(&mut rx, 300).await;
        assert_eq!(fake.sent().len(), MOST_IN_FLIGHT);
    }

    /// A call's turns are given back when it ends: many more calls than
    /// fit at once to one machine are each carried in turn.
    #[tokio::test]
    async fn turns_are_given_back_as_calls_end() {
        let (fake, mut rx) = Fake::with(&[("devbox", vec![says(json!({}))])]);
        let mut polls = Arc::clone(&fake);
        for p in 0..4 {
            let calls = (0..5)
                .map(|i| {
                    call(
                        &format!("0f0e0d0c-0b0a-4909-8807-0605040302{p}{i}"),
                        "devbox",
                    )
                })
                .collect();
            polls = polls.polled(calls);
        }
        let _stop = start(&polls);
        for _ in 0..20 {
            assert_eq!(next(&mut rx).await.1["status"], "ok");
        }
        assert_eq!(fake.sent().len(), 20);
    }

    /// A call's turns are given back before its answer is posted: while
    /// posts hang, more calls than its machine's share are all sent at
    /// once.
    #[tokio::test]
    async fn turns_are_given_back_before_the_answer_is_posted() {
        let (fake, _rx) = Fake::with(&[("devbox", vec![says(json!({}))])]);
        *fake.posts.lock().unwrap() = vec![Does::Hangs; 64].into();
        let calls = (0..7)
            .map(|i| call(&format!("0f0e0d0c-0b0a-4909-8807-06050403020{i}"), "devbox"))
            .collect();
        let slow_posts = Timing {
            post_try: Duration::from_secs(5),
            post_for: Duration::from_secs(5),
            ..quick()
        };
        let _stop = start_with(&fake.polled(calls), slow_posts);
        tokio::time::sleep(Duration::from_millis(1000)).await;
        assert_eq!(fake.sent().len(), 7);
    }

    /// A machine that never answers is given up on when the call's time
    /// runs out, and nothing is posted (it may have done it).
    #[tokio::test]
    async fn a_call_out_of_time_posts_nothing() {
        let (fake, mut rx) = Fake::with(&[("devbox", vec![Does::Hangs])]);
        let _stop = start(&fake.polled(vec![call(A, "devbox")]));
        none_in(&mut rx, 1500).await;
        assert_eq!(fake.sent().len(), 1);
    }

    /// The time left, when the hub gives it, bounds a call: too little left
    /// and it isn't sent; else it is given up on before the hub stops
    /// waiting, posting nothing.
    #[tokio::test]
    async fn the_hubs_time_left_bounds_a_call() {
        let (fake, mut rx) = Fake::with(&[("devbox", vec![Does::Hangs])]);
        let mut late = call(A, "devbox");
        late["leftMs"] = in_secs(1);
        let mut soon = call(B, "devbox");
        soon["leftMs"] = in_secs(6);
        let _stop = start(&fake.polled(vec![late, soon]));
        let (id, a) = next(&mut rx).await;
        assert_eq!(id, A);
        assert_eq!(a["status"], "refused");
        assert!(
            a["body"]["error"]
                .as_str()
                .unwrap()
                .contains("no time left")
        );
        // B's time is its time left less the margin (4 s), held to
        // `carry_for` (1 s).
        tokio::time::sleep(Duration::from_millis(1300)).await;
        assert_eq!(fake.sent().len(), 1, "only B was sent");
        assert_eq!(fake.sent()[0].1["id"], B);
        assert!(fake.sent()[0].1.get("leftMs").is_none());
        none_in(&mut rx, 1500).await;
    }

    #[test]
    fn a_calls_time_is_the_hubs_time_left_less_the_margin_or_carry_for() {
        let with = |left: Value| {
            let mut c = call(A, "devbox");
            c["leftMs"] = left;
            serde_json::from_value::<Call>(c).unwrap()
        };
        let carry_for = Duration::from_secs(25);
        let plain: Call = serde_json::from_value(call(A, "devbox")).unwrap();
        assert_eq!(plain.time(carry_for), Some(carry_for));
        assert_eq!(with(Value::Null).time(carry_for), Some(carry_for));
        assert_eq!(
            with(json!(10_000)).time(carry_for),
            Some(Duration::from_secs(8))
        );
        // Far off: held to `carry_for`.
        assert_eq!(with(json!(3_600_000)).time(carry_for), Some(carry_for));
        assert_eq!(with(json!(2_000)).time(carry_for), None);
        assert_eq!(with(json!(0)).time(carry_for), None);
        // Time left that isn't a count is said and `carry_for` used; the
        // call is still read.
        assert_eq!(with(json!("soon")).time(carry_for), Some(carry_for));
        assert_eq!(with(json!(-5)).time(carry_for), Some(carry_for));
    }

    /// A refusal after a send that may have reached the machine isn't
    /// said as refused: the first may have been done.
    #[tokio::test]
    async fn a_refusal_after_a_maybe_posts_nothing() {
        let (fake, mut rx) = Fake::with(&[(
            "devbox",
            vec![
                Does::Fails(Unanswered::MaybeSent("dropped".into())),
                Does::Says(403, json!({"error": "not yours"})),
            ],
        )]);
        let _stop = start(&fake.polled(vec![call(A, "devbox")]));
        none_in(&mut rx, 300).await;
        assert_eq!(fake.sent().len(), 2);
    }

    /// A machine's 408 or 429 may have come after it had the call: sent
    /// again, and nothing posted if that's all it says.
    #[tokio::test]
    async fn a_machines_408_or_429_is_maybe_sent() {
        let (fake, mut rx) = Fake::with(&[
            ("devbox", vec![Does::Says(408, json!({}))]),
            (
                "laptop",
                vec![Does::Says(429, json!({})), says(json!({"done": true}))],
            ),
        ]);
        let _stop = start(&fake.polled(vec![call(A, "devbox"), call(B, "laptop")]));
        assert_eq!(
            next(&mut rx).await,
            (B.into(), json!({"status": "ok", "body": {"done": true}}))
        );
        none_in(&mut rx, 300).await;
        assert_eq!(fake.sent().iter().filter(|(m, _)| m == "devbox").count(), 3);
    }

    /// A machine's replay of a call it already did is posted as it says,
    /// with what it said; suggested goes through.
    #[test]
    fn replays_and_suggestions_are_posted_as_said() {
        let reply = |v: Value| Answer {
            status: 200,
            content_type: None,
            body: v.to_string(),
        };
        for (status, body) in [
            ("ok", json!({"again": true, "said": "Interrupted."})),
            ("refused", json!({"again": true, "said": "Not yours."})),
            ("suggested", json!({"suggestion": "s1"})),
        ] {
            assert_eq!(
                read_reply("devbox", &reply(json!({"status": status, "body": body}))),
                Ok(json!({"status": status, "body": body}))
            );
        }
        assert!(
            read_reply(
                "devbox",
                &reply(json!({"status": "refused", "body": {"again": true, "said": null}}))
            )
            .is_err()
        );
    }

    /// Posting an answer: sent again after a 5xx or no answer; done at a
    /// 2xx, a 410 (no one waits) or another 4xx (dropped).
    #[tokio::test]
    async fn an_answer_is_posted_until_taken_or_turned_away() {
        let answer = json!({"status": "ok", "body": {}});
        for (posts, tries) in [
            (
                vec![Does::Says(503, json!({})), Does::Says(204, json!({}))],
                2,
            ),
            (
                vec![
                    Does::Fails(Unanswered::MaybeSent("dropped".into())),
                    Does::Says(204, json!({})),
                ],
                2,
            ),
            (vec![Does::Says(410, json!({}))], 1),
            (vec![Does::Says(400, json!({}))], 1),
            (vec![Does::Hangs, Does::Says(204, json!({}))], 2),
            (vec![Does::Says(502, json!({})); 3], 3),
        ] {
            let (fake, _rx) = Fake::with(&[]);
            *fake.posts.lock().unwrap() = posts.into();
            post(&*fake, A, &answer, quick()).await;
            assert_eq!(fake.answered.lock().unwrap().len(), tries);
        }
        // All posts together are bounded too.
        let (fake, _rx) = Fake::with(&[]);
        *fake.posts.lock().unwrap() = vec![Does::Hangs; 3].into();
        let t = Instant::now();
        post(&*fake, A, &answer, quick()).await;
        assert!(t.elapsed() < Duration::from_millis(600));
    }

    /// An empty poll back at once isn't followed by another at once.
    #[tokio::test]
    async fn an_empty_poll_back_at_once_waits_a_moment() {
        let (fake, _rx) = Fake::with(&[]);
        for _ in 0..50 {
            fake.polls.lock().unwrap().push_back(ok(200, json!([])));
        }
        let _stop = start(&fake);
        tokio::time::sleep(Duration::from_millis(300)).await;
        let took = *fake.took.lock().unwrap();
        assert!((2..=8).contains(&took), "{took} polls");
    }

    /// A call whose fields can't be read is refused by its id; one with no
    /// id it can be answered by is dropped.
    #[tokio::test]
    async fn a_call_that_cant_be_read_is_refused_by_its_id() {
        let (fake, mut rx) = Fake::with(&[("devbox", vec![says(json!({}))])]);
        let _stop = start(&fake.polled(vec![
            json!({"id": A, "machine": "devbox"}),
            json!({"id": "../x", "machine": "devbox"}),
            call("not-a-uuid", "devbox"),
        ]));
        let (id, said) = next(&mut rx).await;
        assert_eq!(id, A);
        assert_eq!(said["status"], "refused");
        none_in(&mut rx, 200).await;
        assert!(fake.sent().is_empty());
    }

    /// While this computer's hub can't be polled the courier waits longer
    /// each time, and it stops when Desk quits.
    #[tokio::test]
    async fn it_backs_off_while_the_hub_is_down_and_stops_with_desk() {
        let (fake, _rx) = Fake::with(&[]);
        for _ in 0..50 {
            fake.polls
                .lock()
                .unwrap()
                .push_back(Err(Unanswered::NotSent("down".into())));
        }
        let (tx, rx) = watch::channel(false);
        let task = tokio::spawn(run(Arc::clone(&fake), rx, quick()));
        tokio::time::sleep(Duration::from_millis(300)).await;
        let took = *fake.took.lock().unwrap();
        // 10, 20, 40, 40, ... ms apart: far fewer than without waiting.
        assert!((3..=15).contains(&took), "{took} polls");
        tx.send(true).unwrap();
        tokio::time::timeout(Duration::from_secs(1), task)
            .await
            .expect("stops")
            .unwrap();
    }

    /// A poll that hangs (the hub's long poll) still ends when Desk quits.
    #[tokio::test]
    async fn a_waiting_poll_ends_when_desk_quits() {
        let (fake, _rx) = Fake::with(&[]);
        let (tx, rx) = watch::channel(false);
        let task = tokio::spawn(run(Arc::clone(&fake), rx, quick()));
        tokio::time::sleep(Duration::from_millis(20)).await;
        tx.send(true).unwrap();
        tokio::time::timeout(Duration::from_secs(1), task)
            .await
            .expect("stops")
            .unwrap();
    }
}
