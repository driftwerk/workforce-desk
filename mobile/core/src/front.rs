use std::future::Future;

use tokio::sync::watch;

/// Whether the app is in front. It isn't once it was put away or the phone
/// locked; it still is under Control Center or a notification.
pub struct Front(watch::Sender<bool>);

impl Default for Front {
    fn default() -> Self {
        Self(watch::Sender::new(true))
    }
}

impl Front {
    pub fn is(&self, in_front: bool) {
        self.0.send_replace(in_front);
    }

    /// Tells `tells` what `shown` holds, now and each time it changes. Nothing
    /// while the app is away, and the newest once it is back.
    pub fn follows<T>(
        &self,
        mut shown: watch::Receiver<T>,
        tells: impl Fn(T) + Send + 'static,
    ) -> impl Future<Output = ()> + Send + 'static
    where
        T: Clone + Send + Sync + 'static,
    {
        let mut front = self.0.subscribe();
        async move {
            while front.wait_for(|in_front| *in_front).await.is_ok() {
                let newest = shown.borrow_and_update().clone();
                tells(newest);
                if shown.changed().await.is_err() {
                    return;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use tokio::sync::mpsc;
    use tokio::task::yield_now;

    use super::*;

    #[tokio::test]
    async fn while_it_is_away_nothing_is_told_and_then_only_the_newest() {
        let front = Front::default();
        let shown = watch::Sender::new(0);
        let (tells, mut told) = mpsc::unbounded_channel();
        let follows = front.follows(shown.subscribe(), move |now| {
            let _ = tells.send(now);
        });
        let follows = tokio::spawn(follows);
        assert_eq!(told.recv().await, Some(0));
        shown.send_replace(1);
        assert_eq!(told.recv().await, Some(1));

        front.is(false);
        for now in 2..5 {
            shown.send_replace(now);
            for _ in 0..10 {
                yield_now().await;
            }
        }
        assert!(told.try_recv().is_err());
        front.is(true);
        assert_eq!(told.recv().await, Some(4));
        front.is(false);
        front.is(true);
        for _ in 0..10 {
            yield_now().await;
        }
        assert!(told.try_recv().is_err(), "it has that already");

        drop(shown);
        assert_eq!(told.recv().await, None);
        follows.await.unwrap();
    }
}
