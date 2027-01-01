//! What an agent is heard in, as the person chose it on their computer, and
//! what someone learning a language with it says, which the computer has heard
//! by OpenAI. Nothing is sent for any other agent, and what can't be heard
//! there the phone hears itself. The sound and its words are in no log.

use std::future::pending;
use std::sync::Arc;
use std::time::Duration;

use desk_mobile_talk::Answer;
use desk_voice::decode::wav;
use desk_voice::learner::CloudEars;
use desk_voice::resample::SPEECH_RATE as RATE;
use desk_voice::speech::HearsDesk;
use desk_voice::{Hearing, Language};
use eyre::eyre;
use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use tokio::time::{Instant, sleep_until, timeout, timeout_at};

use super::{
    Cloud, Coming, GONE_WITHIN, Inside, Known, Rests, Speaking, Stands, Why, rests_for, tells,
};

/// How long after the conversation began to end the person's words may yet come
/// back. The phone then has as long for what didn't as it has by itself.
const LAST_FOR: Duration = Duration::from_secs(2);
/// How long a conversation waits to know what it is heard in from the computer
/// itself, before it goes by what was last known. An agent last known to be
/// heard in English waits for nothing, unless the page knows of more: a choice
/// made since counts next time.
const KNOWN_WITHIN: Duration = Duration::from_millis(1_500);
/// How long the sound may be that the computer takes, in samples.
const SHORTEST: usize = RATE as usize / 10;
const LONGEST: usize = RATE as usize * 60;

pub(super) const FEATURE: &str = "desk.phone_hearing";

/// Why the person is understood only in English, though the agent is to be
/// heard in more.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum OnlyEnglish {
    /// The phone hasn't the model for it, or none that it could have knows the
    /// language, and the computer doesn't hear them either.
    NotFetched,
    /// The phone has the model and couldn't load it, and the computer doesn't
    /// hear them either.
    CantLoad,
    /// It was chosen since the conversation began, or the person wasn't told
    /// yet where what they say goes.
    Next,
}

/// What the conversation is heard in.
pub struct HeardIn {
    pub hearing: Hearing,
    /// Whether the microphone is taken to hear Desk speak: it is, unless it is
    /// said.
    pub hears_desk: HearsDesk,
    cloud: Option<Arc<Cloud>>,
}

impl HeardIn {
    /// As it is where no computer keeps the choice.
    pub fn english() -> Self {
        Self::new(Hearing::English, None)
    }

    fn new(hearing: Hearing, cloud: Option<Arc<Cloud>>) -> Self {
        Self {
            hearing,
            hears_desk: Box::new(|| true),
            cloud,
        }
    }

    /// Whether the phone's model for more than English knows what is spoken.
    pub fn is_known(&self) -> bool {
        is_known(self.hearing)
    }

    /// The conversation is heard so from now on, and by the phone in more than
    /// English unless that `lacks` something. Gives what hears a learner.
    pub fn begins(&self, lacks: Option<OnlyEnglish>) -> Option<Arc<dyn CloudEars>> {
        let cloud = self.cloud.as_ref()?;
        cloud.inside().learner.begun = Some((self.hearing, lacks));
        cloud.tells_only_english();
        self.hearing.learning()?;
        Some(Arc::new(Ears(Arc::clone(cloud))))
    }
}

struct Ears(Arc<Cloud>);

impl CloudEars for Ears {
    /// The computer goes by the language that it has itself.
    fn transcribe(&self, samples: &[f32], _language: Language) -> eyre::Result<String> {
        let heard = self.0.runtime.block_on(self.0.hears_learner(samples));
        heard.map_err(|why| eyre!("{why:?}"))
    }
}

/// Why a learner wasn't heard by the computer. It is logged, and says nothing of
/// what they said.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Unheard {
    /// It isn't to be asked, or is let be.
    NotAsked,
    /// It doesn't take this sound, or not just now.
    NotThis,
    Away,
    /// It has no language that is learnt with the agent.
    NotLearning,
    Lacks(Why),
}

#[derive(Default)]
pub(super) struct Learner {
    /// The computer is there, and hears learners.
    is_offered: bool,
    /// It said what the agent is heard in since it is there.
    pub(super) is_said: bool,
    /// What the conversation is heard in, and why the phone itself hears only
    /// English, if it does.
    begun: Option<(Hearing, Option<OnlyEnglish>)>,
    rests: Option<Rests>,
    /// How often in a row it wasn't to be had for a while.
    fails: u32,
    /// It took too long the last time that it was asked.
    was_slow: bool,
    /// What was said last, the computer didn't hear.
    has_missed: bool,
}

impl Learner {
    /// It is asked again at the next turn, unless it is over for good.
    pub(super) fn is_changed(&mut self) {
        if self.rests != Some(Rests::Over) {
            (self.rests, self.fails) = (None, 0);
            (self.was_slow, self.has_missed) = (false, false);
        }
    }
}

impl Speaking {
    /// What the agent is heard in, once the computer has said so, or by what was
    /// last known of it. The time for that runs from now. Where the page knows
    /// that it is `in_more` than English, the computer is waited for all the
    /// same: what it is heard in, the computer says itself.
    pub fn heard_in(&self, in_more: bool) -> Coming<HeardIn> {
        let cloud = Arc::clone(&self.cloud);
        let until = Instant::now() + KNOWN_WITHIN;
        Box::pin(async move {
            let mut known = cloud.known.subscribe();
            let knows = async {
                let _ = known.wait_for(|known| *known != Known::Nothing).await;
                let is_english = !in_more && cloud.inside().is_english(&cloud);
                if !is_english {
                    let _ = known.wait_for(|known| *known == Known::Told).await;
                }
            };
            let _ = timeout_at(until, knows).await;
            let hearing = cloud.inside().hearing(&cloud);
            HeardIn::new(hearing, Some(cloud))
        })
    }

    /// Why the person is understood only in English, now and each time that
    /// changes.
    pub fn only_english(&self) -> watch::Receiver<Option<OnlyEnglish>> {
        let mut only_english = self.cloud.only_english.subscribe();
        // It may have been told already.
        only_english.mark_changed();
        only_english
    }

    /// Whether the computer is hearing now what the person said, and each time
    /// that changes.
    pub fn hears(&self) -> watch::Receiver<bool> {
        self.cloud.is_hearing.subscribe()
    }

    /// The conversation is ending, and what was said last isn't waited for long:
    /// so long at most.
    pub fn ends(&self) -> Duration {
        let is_sent = self.cloud.inside().is_sent(&self.cloud);
        let waits = if is_sent { LAST_FOR } else { Duration::ZERO };
        let until = Instant::now() + waits;
        self.cloud.hears_until.send_replace(Some(until));
        waits
    }
}

impl Inside {
    /// What the person has chosen now for the agent of `cloud`.
    fn hearing(&self, cloud: &Cloud) -> Hearing {
        let voices = self.voices.as_ref();
        voices.map_or(Hearing::English, |voices| {
            voices.heard_in(&cloud.place, &cloud.agent)
        })
    }

    /// Whether that is English, as far as the computer ever said.
    fn is_english(&self, cloud: &Cloud) -> bool {
        self.voices.is_some() && self.hearing(cloud).is_english()
    }

    /// Whether the computer hears who talks with the agent of `cloud`, by what
    /// it said itself: only while a language is learnt with it.
    fn is_had(&self, cloud: &Cloud) -> bool {
        self.learner.is_offered
            && self.learner.is_said
            && self.hearing(cloud).learning().is_some()
            && self.voices.as_ref().is_some_and(|voices| voices.hears)
    }

    /// Whether it is to hear this conversation: one that began as a learner's,
    /// who was told so.
    fn is_sent(&self, cloud: &Cloud) -> bool {
        let learns = |(begun, _): (Hearing, _)| begun.learning().is_some();
        cloud.may_send && self.learner.begun.is_some_and(learns) && self.is_had(cloud)
    }

    fn only_english(&self, cloud: &Cloud) -> Option<OnlyEnglish> {
        let (begun, lacks) = self.learner.begun?;
        match self.hearing(cloud) {
            Hearing::English => None,
            _ if begun.is_english() => Some(OnlyEnglish::Next),
            hearing if lacks.is_none() && is_known(hearing) => None,
            _ if self.is_had(cloud) && !self.is_sent(cloud) => Some(OnlyEnglish::Next),
            _ if self.is_sent(cloud) && !self.learner.has_missed => None,
            _ => lacks.or(Some(OnlyEnglish::NotFetched)),
        }
    }
}

/// How long the computer has for `samples`: what it gives OpenAI, which is paid
/// for meanwhile, and as much as the sound may take to get there over a poor
/// connection: it is 32 kB a second.
fn heard_for(samples: usize) -> Duration {
    let seconds = (samples / RATE as usize) as u64;
    let hears = Duration::from_secs(4 + seconds / 5).min(Duration::from_secs(15));
    hears + Duration::from_secs(2 + seconds / 5)
}

/// Whether the phone's model for more than English knows what is spoken.
fn is_known(hearing: Hearing) -> bool {
    let elsewhere = [Language::Japanese, Language::Mandarin, Language::Korean];
    hearing
        .learning()
        .is_none_or(|language| !elsewhere.contains(&language))
}

impl Cloud {
    /// The computer is there, and hears learners if it `is_offered`; or it is
    /// gone.
    pub(super) fn offers_hearing(&self, is_offered: bool) {
        {
            let mut inside = self.inside();
            let learner = &mut inside.learner;
            (learner.is_offered, learner.is_said) = (is_offered, false);
            learner.has_missed &= learner.rests.is_some();
        }
        self.tells_only_english();
    }

    pub(super) fn tells_only_english(&self) {
        let inside = self.inside();
        tells(&self.only_english, inside.only_english(self));
    }

    /// What someone learning a language says in `samples`.
    async fn hears_learner(self: &Arc<Self>, samples: &[f32]) -> Result<String, Unheard> {
        let heard = self.asks_to_hear(samples).await;
        {
            let mut inside = self.inside();
            let learner = &mut inside.learner;
            learner.has_missed = heard.is_err();
            match heard {
                Ok(_) => (learner.rests, learner.fails, learner.was_slow) = (None, 0, false),
                Err(Unheard::NotLearning) => learner.rests = Some(Rests::Unchanged),
                // Slow once may be the connection: it is asked again.
                Err(Unheard::Lacks(Why::Slow)) if !learner.was_slow => learner.was_slow = true,
                Err(Unheard::Lacks(why)) => learner.rests = rests_for(why, &mut learner.fails),
                Err(Unheard::NotAsked | Unheard::NotThis | Unheard::Away) => {}
            }
        }
        self.tells_only_english();
        match heard {
            Err(Unheard::NotLearning) => self.is_stale.notify_one(),
            Err(Unheard::Lacks(Why::Slow)) => {
                let cloud = Arc::clone(self);
                self.runtime.spawn(async move {
                    if cloud.stands().await == Stands::Dead {
                        cloud.computer.reconnects(true);
                    }
                });
            }
            _ => {}
        }
        heard
    }

    /// Of more than the computer takes, it is given the beginning.
    async fn asks_to_hear(&self, samples: &[f32]) -> Result<String, Unheard> {
        let samples = &samples[..samples.len().min(LONGEST)];
        let mut until = self.hears_until.subscribe();
        let is_late = |until: Instant| until <= Instant::now();
        let is_over = until.borrow().is_some_and(is_late);
        let is_asked = !is_over && {
            let mut inside = self.inside();
            inside.learner.rests = inside.learner.rests.filter(|rests| !rests.is_over());
            inside.learner.rests.is_none() && inside.is_sent(self)
        };
        if !is_asked {
            return Err(Unheard::NotAsked);
        }
        if samples.len() < SHORTEST {
            return Err(Unheard::NotThis);
        }
        let asked = self.computer.hear(&self.agent, wav(samples, RATE, 1));
        let too_late = async {
            let ends = until.wait_for(Option::is_some).await;
            let ends = ends.ok().and_then(|until| *until);
            match ends {
                Some(until) => sleep_until(until).await,
                None => pending().await,
            }
        };
        self.is_hearing.send_replace(true);
        let heard = tokio::select! {
            biased;
            () = self.computer.left() => Err(Unheard::Away),
            () = too_late => Err(Unheard::Lacks(Why::Slow)),
            answer = timeout(heard_for(samples.len()), asked) => match answer {
                Ok(Ok(answer)) => words_of(&answer),
                Ok(Err(_)) => match timeout(GONE_WITHIN, self.computer.left()).await {
                    Ok(()) => Err(Unheard::Away),
                    Err(_) => Err(Unheard::Lacks(Why::ComputerSilent)),
                },
                Err(_) => Err(Unheard::Lacks(Why::Slow)),
            }
        };
        self.is_hearing.send_replace(false);
        heard
    }
}

/// What is wrong with an answer isn't told any further than here: it could be
/// what the person said.
fn words_of(answer: &Answer) -> Result<String, Unheard> {
    #[derive(Deserialize)]
    struct Words {
        text: String,
    }
    #[derive(Deserialize)]
    struct Refusal {
        code: String,
    }
    if answer.status == 200 {
        let words = serde_json::from_slice::<Words>(&answer.body);
        return words
            .map(|words| words.text)
            .map_err(|_| Unheard::Lacks(Why::Unavailable));
    }
    let refusal = serde_json::from_slice::<Refusal>(&answer.body).ok();
    Err(match refusal.as_ref().map_or("", |refusal| &refusal.code) {
        "bad_sound" | "too_long" | "busy" => Unheard::NotThis,
        "not_learning" => Unheard::NotLearning,
        "no_key" => Unheard::Lacks(Why::NoKey),
        "no_access" => Unheard::Lacks(Why::NoAccess),
        "no_credit" => Unheard::Lacks(Why::NoCredit),
        "daily_limit" => Unheard::Lacks(Why::DailyLimit),
        "unavailable" => Unheard::Lacks(Why::Unavailable),
        "phone_removed" => Unheard::Lacks(Why::PhoneRemoved),
        "phone_not_allowed" | "phones_only" => Unheard::Lacks(Why::PhoneNotAllowed),
        "" if answer.status == 413 => Unheard::NotThis,
        _ => Unheard::Lacks(Why::ComputerSilent),
    })
}

#[cfg(test)]
mod tests;
