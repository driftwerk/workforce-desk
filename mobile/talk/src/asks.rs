use desk_mobile_core::Unanswered;
use desk_mobile_link::Answer;
use tokio::task::{AbortHandle, JoinSet};

use crate::talk::Ask;
use crate::way::Coming;

type Answered = Result<Answer, Unanswered>;

/// What a place is being asked for, each thing once: an answer to an earlier
/// asking, or to one given up, is nobody's.
#[derive(Default)]
pub struct Asks {
    runs: JoinSet<(Ask, Answered)>,
    under_way: Vec<(Ask, AbortHandle)>,
}

impl Asks {
    pub fn ask(&mut self, ask: Ask, answer: Coming<Answer>) {
        self.give_up(ask);
        let asked = self.runs.spawn(async move { (ask, answer.await) });
        self.under_way.push((ask, asked));
    }

    pub fn give_up(&mut self, ask: Ask) {
        self.give_up_all(|asked| asked == ask);
    }

    pub fn give_up_all(&mut self, is_it: impl Fn(Ask) -> bool) {
        for (_, asked) in self.under_way.extract_if(.., |(ask, _)| is_it(*ask)) {
            asked.abort();
        }
    }

    pub fn is_empty(&self) -> bool {
        self.under_way.is_empty()
    }

    pub async fn next(&mut self) -> (Ask, Answered) {
        loop {
            match self.runs.join_next_with_id().await {
                Some(Ok((id, answered))) => {
                    let mut asks = self.under_way.iter();
                    if let Some(at) = asks.position(|(_, asked)| asked.id() == id) {
                        self.under_way.swap_remove(at);
                        return answered;
                    }
                }
                Some(Err(_)) => {}
                None => std::future::pending().await,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use desk_mobile_core::Why;

    use super::*;

    fn answers(said: &'static str) -> Coming<Answer> {
        Box::pin(async move { Err(Unanswered::new(Why::Unknown, said)) })
    }

    #[tokio::test]
    async fn an_answer_that_came_before_it_was_given_up_is_nobodys() {
        let mut asks = Asks::default();
        asks.ask(Ask::Rows, answers("old"));
        tokio::task::yield_now().await;
        asks.ask(Ask::Rows, answers("new"));
        let (ask, answer) = asks.next().await;
        assert_eq!((ask, answer.unwrap_err().said.as_str()), (Ask::Rows, "new"));
    }
}
