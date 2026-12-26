use std::borrow::Borrow;
use std::collections::VecDeque;

/// Many more than a conversation shows at a time.
const KEEPS: usize = 500;

/// The latest things known, with what is known of each: the oldest are
/// forgotten, so that a conversation may go on all day.
#[derive(Debug)]
pub struct Recent<K, V = ()>(VecDeque<(K, V)>);

impl<K, V> Default for Recent<K, V> {
    fn default() -> Self {
        Self(VecDeque::new())
    }
}

impl<K: PartialEq, V> Recent<K, V> {
    pub fn get<Q>(&self, key: &Q) -> Option<&V>
    where
        K: Borrow<Q>,
        Q: PartialEq + ?Sized,
    {
        self.iter()
            .find(|(known, _)| known.borrow() == key)
            .map(|(_, value)| value)
    }

    pub fn get_mut<Q>(&mut self, key: &Q) -> Option<&mut V>
    where
        K: Borrow<Q>,
        Q: PartialEq + ?Sized,
    {
        self.iter_mut()
            .find(|(known, _)| known.borrow() == key)
            .map(|(_, value)| value)
    }

    pub fn contains<Q>(&self, key: &Q) -> bool
    where
        K: Borrow<Q>,
        Q: PartialEq + ?Sized,
    {
        self.get(key).is_some()
    }

    /// Whether `key` wasn't known.
    pub fn put(&mut self, key: K, value: V) -> bool {
        if let Some((_, known)) = self.0.iter_mut().find(|(known, _)| *known == key) {
            *known = value;
            return false;
        }
        if self.0.len() == KEEPS {
            self.0.pop_front();
        }
        self.0.push_back((key, value));
        true
    }

    pub fn take<Q>(&mut self, key: &Q) -> Option<V>
    where
        K: Borrow<Q>,
        Q: PartialEq + ?Sized,
    {
        let at = self.iter().position(|(known, _)| known.borrow() == key)?;
        self.0.remove(at).map(|(_, value)| value)
    }

    pub fn forget<Q>(&mut self, key: &Q)
    where
        K: Borrow<Q>,
        Q: PartialEq + ?Sized,
    {
        self.take(key);
    }

    pub fn retain(&mut self, is_kept: impl Fn(&V) -> bool) {
        self.0.retain(|(_, value)| is_kept(value));
    }

    pub fn into_keys(self) -> impl Iterator<Item = K> {
        self.0.into_iter().map(|(key, _)| key)
    }

    pub fn iter(&self) -> impl Iterator<Item = &(K, V)> {
        self.0.iter()
    }

    pub fn iter_mut(&mut self) -> impl Iterator<Item = &mut (K, V)> {
        self.0.iter_mut()
    }

    pub fn values_mut(&mut self) -> impl Iterator<Item = &mut V> {
        self.iter_mut().map(|(_, value)| value)
    }
}

impl<K: PartialEq> Recent<K> {
    pub fn insert(&mut self, key: K) -> bool {
        self.put(key, ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_oldest_are_forgotten_and_none_is_known_twice() {
        let mut recent = Recent::default();
        assert!(recent.insert(0));
        assert!(!recent.insert(0));
        (1..=KEEPS).for_each(|n| assert!(recent.insert(n)));
        assert_eq!(recent.iter().count(), KEEPS);
        assert!(!recent.contains(&0) && recent.contains(&1));
    }
}
