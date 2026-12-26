use tracing::Level;
use tracing_subscriber::filter::{LevelFilter, Targets};

/// What the phone's log keeps. The voice logs what it hears for a computer's
/// log: none of that is kept here.
pub fn log_filter() -> Targets {
    Targets::new()
        .with_default(LevelFilter::INFO)
        .with_target("desk_voice", Level::WARN)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_the_voice_heard_is_in_no_log() {
        let filter = log_filter();
        for of in ["desk_voice", "desk_voice::speech", "desk_voice::cascade"] {
            assert!(!filter.would_enable(of, &Level::INFO), "{of}");
            assert!(filter.would_enable(of, &Level::WARN), "{of}");
        }
        assert!(filter.would_enable("desk_mobile_voice::shell", &Level::INFO));
    }
}
