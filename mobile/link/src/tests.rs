use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use bytes::Bytes;
use futures_util::future::join_all;
use futures_util::{SinkExt as _, StreamExt as _};
use tokio::time::{Instant, sleep, timeout};
use tokio_tungstenite::tungstenite::Message;
use workforce_phone_link::Welcome;
use workforce_phone_link::envelope::Reason;

use crate::http::Failed;
use crate::keep::{Erase, Link, State};
use crate::pair::{NotPaired, pair};
use crate::testing::{Computer, LONG, Next, ready};

const MINUTE: Duration = Duration::from_secs(60);

struct Erased {
    times: Arc<AtomicUsize>,
    erase: Erase,
}

fn erasing(works: bool) -> Erased {
    let times = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&times);
    let erase: Erase = Arc::new(move || {
        counted.fetch_add(1, Ordering::SeqCst);
        works
    });
    Erased { times, erase }
}

fn kept(computer: &Arc<Computer>) -> Link {
    Link::keep(
        computer.known(),
        computer.dial(),
        erasing(true).erase,
        false,
    )
}

async fn until(link: &Link, is: impl Fn(&State) -> bool) -> State {
    let mut now = link.now.clone();
    let found = now.wait_for(|now| is(&now.state));
    timeout(Duration::from_secs(300), found)
        .await
        .expect("waited too long")
        .unwrap()
        .state
        .clone()
}

async fn online(link: &Link) {
    until(link, |state| matches!(state, State::Online(_))).await;
}

mod pairing {
    use super::*;

    #[tokio::test]
    async fn both_ends_show_the_same_words_and_the_phone_can_come_back() {
        let computer = Computer::new([]);
        let mut shown = None;
        let (known, greeting) = pair(
            &computer.code(),
            "Sam’s iPhone",
            None,
            &computer.dial(),
            |words| {
                shown = Some(words);
            },
        )
        .await
        .unwrap();
        assert_eq!(shown, computer.words.lock().unwrap().map(|words| words.0));
        assert_eq!(greeting.computer.as_deref(), Some("Studio"));
        assert!(known.same_computer(&computer.known()));
    }

    async fn ends(next: Next) -> NotPaired {
        let computer = Computer::new([next]);
        pair(&computer.code(), "Phone", None, &computer.dial(), |_| {})
            .await
            .unwrap_err()
    }

    #[tokio::test(start_paused = true)]
    async fn each_way_it_can_end_is_told_apart() {
        let ways = [
            (Next::Welcomed(Welcome::Declined), NotPaired::Declined),
            (Next::Closed(Reason::Refused), NotPaired::Expired),
            (Next::Closed(Reason::Away), NotPaired::Unreachable),
            (Next::Closed(Reason::Lost), NotPaired::Unreachable),
            (Next::Welcomed(Welcome::UpdatePhone), NotPaired::UpdatePhone),
            (
                Next::Welcomed(Welcome::UpdateComputer),
                NotPaired::UpdateComputer,
            ),
            (Next::Silent, NotPaired::Late),
            (Next::Declined(MINUTE), NotPaired::Declined),
            (Next::Declined(10 * MINUTE), NotPaired::Late),
            (Next::Declined(60 * MINUTE), NotPaired::Late),
        ];
        for (next, why) in ways {
            assert_eq!(ends(next).await, why);
        }
    }

    #[tokio::test]
    async fn a_computer_knows_a_phone_it_had_by_its_keys_and_no_other_does() {
        let computer = Computer::new([]);
        let known = computer.known();
        let other = Computer::new([]);
        for by in [Some(&known), None, Some(&other.known())] {
            let (code, dial) = (computer.code(), computer.dial());
            let (now, _) = pair(&code, "Phone", by, &dial, |_| {}).await.unwrap();
            assert_ne!(now.phone, known.phone);
        }
        let introduced = computer.introduced.lock().unwrap();
        let same = introduced.iter().map(|key| *key == known.keys.public());
        assert_eq!(same.collect::<Vec<_>>(), [true, false, false]);
    }
}

mod asking {
    use super::*;

    #[tokio::test]
    async fn an_answer_comes_back_whole() {
        let link = kept(&Computer::new([]));
        let sent = Bytes::from_static(b"{\"a\":1}");
        let body = Some(("application/json", sent.clone()));
        let answer = link.request("POST", "/echo?x=1", body).await.unwrap();
        assert_eq!((answer.status, answer.body), (200, sent));
        assert_eq!(answer.content_type.as_deref(), Some("text/plain"));

        let heard = link.heard();
        assert!(heard > 0);
        let long = link.request("GET", "/long", None).await.unwrap();
        assert_eq!(long.body.len(), LONG);
        assert_eq!(
            link.request("GET", "/other", None).await.unwrap().status,
            403
        );
        assert!(link.heard() > heard);
    }

    #[tokio::test]
    async fn an_answer_that_comes_before_all_was_sent_is_taken_at_once() {
        const A_MINUTE_OF_SOUND: usize = 1_920_000;
        let link = kept(&Computer::new([]));
        let sound = Bytes::from(vec![1; A_MINUTE_OF_SOUND]);
        for _ in 0..3 {
            let asked = link.request("POST", "/busy", Some(("audio/wav", sound.clone())));
            let came = timeout(Duration::from_secs(5), asked).await;
            let answer = came.expect("it waited to send the rest").unwrap();
            assert_eq!(answer.status, 429);
            assert_eq!(answer.body, r#"{"code":"busy"}"#);
        }
        let answer = link.request("GET", "/echo", None).await.unwrap();
        assert_eq!(answer.status, 200);
    }

    #[tokio::test]
    async fn more_than_a_connection_carries_at_once_take_turns() {
        let link = kept(&Computer::new([]));
        let answers = join_all((0..150).map(|n| {
            let body = Bytes::from(n.to_string());
            let link = &link;
            async move {
                let answer = link.request("POST", "/echo", Some(("text/plain", body.clone())));
                answer.await.unwrap().body == body
            }
        }));
        assert!(answers.await.into_iter().all(|same| same));
    }

    #[tokio::test]
    async fn what_isnt_a_path_never_leaves_the_phone() {
        let computer = Computer::new([]);
        let link = kept(&computer);
        for target in ["", "https://example.com/", "/a b", "/a\r\nhost: b"] {
            let failed = link.request("GET", target, None).await;
            assert_eq!(failed, Err(Failed::Unsendable), "{target:?}");
        }
        assert!(computer.asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn an_answer_too_long_for_a_phone_is_given_up() {
        let link = kept(&Computer::new([]));
        let failed = link.request("GET", "/too-long", None).await;
        assert_eq!(failed, Err(Failed::TooLong));
        assert_eq!(
            link.request("GET", "/echo", None).await.unwrap().status,
            200
        );
    }

    #[tokio::test]
    async fn a_socket_carries_both_ways_beside_requests() {
        let link = kept(&Computer::new([]));
        let mut socket = link.socket("/ws/echo", 1 << 20).await.unwrap();
        let large = Message::binary(vec![3; 700_000]);
        socket.send(Message::text("hello")).await.unwrap();
        assert_eq!(
            socket.next().await.unwrap().unwrap(),
            Message::text("hello")
        );
        socket.send(large.clone()).await.unwrap();
        assert_eq!(
            link.request("GET", "/echo", None).await.unwrap().status,
            200
        );
        assert_eq!(socket.next().await.unwrap().unwrap(), large);
        assert_eq!(link.socket("/ws/no", 1).await.err(), Some(Failed::Refused));
        assert_eq!(link.socket("/ws/busy", 1).await.err(), Some(Failed::Lost));
    }

    #[tokio::test]
    async fn one_nobody_reads_holds_up_no_other() {
        let link = kept(&Computer::new([]));
        let mut unread = link.socket("/ws/echo", 4 << 20).await.unwrap();
        for _ in 0..8 {
            unread.send(Message::binary(vec![1; 30_000])).await.unwrap();
        }
        for _ in 0..5 {
            assert_eq!(
                link.request("GET", "/long", None).await.unwrap().body.len(),
                LONG
            );
        }
        for _ in 0..8 {
            assert_eq!(unread.next().await.unwrap().unwrap().len(), 30_000);
        }
    }

    #[tokio::test]
    async fn one_cut_off_is_lost_and_never_asked_again() {
        let computer = Computer::new([]);
        let link = kept(&computer);
        online(&link).await;
        let asked = link.request("POST", "/never", None);
        let cut = async {
            while computer.asked.lock().unwrap().is_empty() {
                sleep(Duration::from_millis(5)).await;
            }
            computer.hang_up.notify_one();
        };
        let (failed, ()) = tokio::join!(asked, cut);
        assert_eq!(failed, Err(Failed::Lost));
        until(&link, |state| *state == State::Connecting).await;
        link.left().await;
        online(&link).await;
        let left = timeout(Duration::from_millis(50), link.left()).await;
        assert!(left.is_err(), "it is still online");
        assert_eq!(*computer.asked.lock().unwrap(), ["/never"]);
    }

    #[tokio::test(start_paused = true)]
    async fn those_given_up_leave_room_for_others_and_are_cancelled() {
        const AT_ONCE: usize = 64;
        let computer = Computer::new([]);
        let link = kept(&computer);
        online(&link).await;
        let asked = join_all((0..AT_ONCE).map(|_| link.request("POST", "/never", None)));
        let no_room = async {
            while computer.asked.lock().unwrap().len() < AT_ONCE {
                sleep(Duration::from_millis(5)).await;
            }
            let from = Instant::now();
            let failed = link.request("POST", "/echo", None).await;
            assert_eq!(failed, Err(Failed::NotConnected));
            assert!(from.elapsed() < Duration::from_secs(11));
        };
        let (failed, ()) = tokio::join!(asked, no_room);
        assert!(failed.iter().all(|answer| *answer == Err(Failed::Late)));

        let answer = link.request("GET", "/long", None).await.unwrap();
        assert_eq!(answer.status, 200);
        assert_eq!(computer.cancelled.load(Ordering::SeqCst), AT_ONCE);
        let asked = computer.asked.lock().unwrap();
        assert!(!asked.contains(&"/echo".to_owned()), "it was sent late");
    }

    #[tokio::test(start_paused = true)]
    async fn nothing_waits_for_long_without_a_connection() {
        let away = || Next::Closed(Reason::Away);
        let link = kept(&Computer::new(std::iter::repeat_with(away).take(50)));
        let from = Instant::now();
        let failed = link.request("GET", "/echo", None).await;
        assert_eq!(failed, Err(Failed::NotConnected));
        assert!(from.elapsed() < Duration::from_secs(11));
    }
}

mod staying_connected {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn a_short_gap_is_only_connecting() {
        let computer = Computer::new([Next::Closed(Reason::Away), Next::Closed(Reason::Lost)]);
        let link = kept(&computer);
        let state = until(&link, |state| *state != State::Connecting).await;
        assert!(matches!(state, State::Online(_)), "{state:?}");
        assert_eq!(computer.dialed(), 3);
    }

    #[tokio::test(start_paused = true)]
    async fn a_longer_one_says_why_and_is_tried_ever_more_slowly() {
        let away = || Next::Closed(Reason::Away);
        let computer = Computer::new(std::iter::repeat_with(away).take(1_000));
        let link = kept(&computer);
        let from = Instant::now();
        until(&link, |state| *state == State::Down(Reason::Away)).await;
        assert_eq!(from.elapsed().as_secs(), 5);
        sleep(Duration::from_secs(600)).await;
        assert!(
            (10..25).contains(&computer.dialed()),
            "{}",
            computer.dialed()
        );
        assert_eq!(link.state(), State::Down(Reason::Away));
    }

    #[tokio::test(start_paused = true)]
    async fn one_that_keeps_breaking_is_tried_ever_more_slowly() {
        let computer = Computer::new([]);
        let link = kept(&computer);
        let from = Instant::now();
        for _ in 0..6 {
            online(&link).await;
            computer.hang_up.notify_one();
            until(&link, |state| !matches!(state, State::Online(_))).await;
        }
        online(&link).await;
        assert!(from.elapsed() > Duration::from_secs(1 + 2 + 4 + 8 + 16 + 32));

        sleep(2 * MINUTE).await;
        computer.hang_up.notify_one();
        until(&link, |state| !matches!(state, State::Online(_))).await;
        let from = Instant::now();
        online(&link).await;
        assert!(from.elapsed() < Duration::from_secs(2));
    }

    #[tokio::test(start_paused = true)]
    async fn one_the_relay_turns_away_for_coming_often_stays_away_a_minute() {
        let link = kept(&Computer::new([Next::Closed(Reason::TooMany)]));
        let from = Instant::now();
        online(&link).await;
        assert!(from.elapsed() >= MINUTE);
    }

    #[tokio::test(start_paused = true)]
    async fn waking_connects_at_once_even_over_one_that_seems_fine() {
        let computer = Computer::new([]);
        let link = kept(&computer);
        online(&link).await;
        let from = Instant::now();
        link.wake();
        computer.left.notified().await;
        while computer.dialed() < 2 {
            tokio::task::yield_now().await;
        }
        online(&link).await;
        assert!(from.elapsed() < Duration::from_secs(1));
    }

    #[tokio::test(start_paused = true)]
    async fn a_silent_computer_is_away() {
        let silent = || Next::Silent;
        let link = kept(&Computer::new(std::iter::repeat_with(silent).take(50)));
        until(&link, |state| *state == State::Down(Reason::Away)).await;
    }

    #[tokio::test(start_paused = true)]
    async fn one_too_old_is_tried_again_only_when_woken() {
        let computer = Computer::new([Next::Welcomed(Welcome::UpdateComputer)]);
        let link = kept(&computer);
        until(&link, |state| *state == State::UpdateComputer).await;
        let failed = link.request("GET", "/echo", None).await;
        assert_eq!(failed, Err(Failed::NotConnected));
        sleep(Duration::from_secs(3_600)).await;
        assert_eq!(computer.dialed(), 1);
        link.wake();
        online(&link).await;
    }

    #[tokio::test]
    async fn a_link_let_go_leaves() {
        let computer = Computer::new([]);
        let link = kept(&computer);
        online(&link).await;
        drop(link);
        timeout(Duration::from_secs(10), computer.left.notified())
            .await
            .unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn what_is_heard_of_it_is_each_change_once() {
        let computer = Computer::new([Next::Closed(Reason::Lost), Next::Welcomed(ready(None))]);
        let link = kept(&computer);
        let heard = Arc::new(std::sync::Mutex::new(Vec::new()));
        let hears = Arc::clone(&heard);
        let follows = tokio::spawn(link.follow(move |state| hears.lock().unwrap().push(state)));
        online(&link).await;
        drop(link);
        follows.await.unwrap();
        let heard = heard.lock().unwrap();
        assert_eq!(heard.len(), 2, "{heard:?}");
        assert_eq!(heard[0], State::Connecting);
        assert!(matches!(heard[1], State::Online(_)));
    }
}

mod being_removed {
    use super::*;

    fn removed() -> Next {
        Next::Welcomed(Welcome::Removed)
    }

    #[tokio::test]
    async fn erases_then_says_so_then_never_comes_back() {
        let computer = Computer::new([removed()]);
        let Erased { times, erase } = erasing(true);
        let link = Link::keep(computer.known(), computer.dial(), erase, false);
        until(&link, |state| *state == State::Removed).await;
        assert_eq!(times.load(Ordering::SeqCst), 1);
        assert!(computer.erased.load(Ordering::SeqCst));
        link.wake();
        sleep(Duration::from_millis(50)).await;
        assert_eq!(computer.dialed(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn says_nothing_of_what_couldnt_be_erased() {
        let computer = Computer::new([removed(), removed()]);
        let Erased { times, erase } = erasing(false);
        let link = Link::keep(computer.known(), computer.dial(), erase, false);
        online(&link).await;
        assert_eq!(times.load(Ordering::SeqCst), 2);
        assert!(!computer.erased.load(Ordering::SeqCst));
    }

    #[tokio::test(start_paused = true)]
    async fn is_said_again_until_the_computer_has_heard() {
        let lost = || Next::RemovedAndLost;
        let computer = Computer::new([lost(), Next::Closed(Reason::Away), lost(), removed()]);
        let Erased { times, erase } = erasing(true);
        let link = Link::keep(computer.known(), computer.dial(), erase, false);
        until(&link, |state| *state == State::Removed).await;
        assert_eq!(computer.dialed(), 4);
        assert_eq!(times.load(Ordering::SeqCst), 3);
        assert!(computer.erased.load(Ordering::SeqCst));
    }

    #[tokio::test(start_paused = true)]
    async fn is_over_once_the_relay_refuses_a_phone_that_was_told() {
        let refused = || Next::Closed(Reason::Refused);
        let computer = Computer::new([Next::RemovedAndLost, refused(), refused()]);
        for removed_before in [false, true] {
            let Erased { times, erase } = erasing(true);
            let (known, dial) = (computer.known(), computer.dial());
            let link = Link::keep(known, dial, erase, removed_before);
            until(&link, |state| *state == State::Removed).await;
            assert!(times.load(Ordering::SeqCst) > 0);
        }
        assert_eq!(computer.dialed(), 3);
    }

    #[tokio::test(start_paused = true)]
    async fn is_only_ever_the_computers_word() {
        let refused = || Next::Closed(Reason::Refused);
        let computer = Computer::new(std::iter::repeat_with(refused).take(8));
        let Erased { times, erase } = erasing(true);
        let link = Link::keep(computer.known(), computer.dial(), erase, false);
        until(&link, |state| *state == State::Down(Reason::Refused)).await;
        online(&link).await;
        assert_eq!(times.load(Ordering::SeqCst), 0);
    }
}
