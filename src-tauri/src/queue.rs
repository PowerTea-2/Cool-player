//! Play order, kept on the engine's side.
//!
//! On the desktop the page decides what follows each track. A phone
//! suspends the page while the screen is locked, so there the order lives
//! here, and the app can move on by itself.

use serde::Deserialize;

/// What the lock screen needs to know about a track.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct QueuedTrack {
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    /// A file whose tags hold the cover: this track, or one from its album.
    pub art_path: Option<String>,
}

#[derive(Default)]
pub struct Queue {
    tracks: Vec<QueuedTrack>,
    /// By path, so that it survives a new order, and a track may start
    /// before the page has sent one.
    current: Option<String>,
}

impl Queue {
    /// Replaces the order. The current track stays current.
    pub fn set(&mut self, tracks: Vec<QueuedTrack>) {
        self.tracks = tracks;
    }

    fn position(&self) -> Option<usize> {
        let path = self.current.as_deref()?;
        self.tracks.iter().position(|t| t.path == path)
    }

    /// Makes `path` the current track.
    pub fn start(&mut self, path: &str) {
        self.current = Some(path.to_string());
    }

    pub fn current(&self) -> Option<&QueuedTrack> {
        self.tracks.get(self.position()?)
    }

    /// The track after the current one; None at the end.
    pub fn next(&self) -> Option<&QueuedTrack> {
        self.tracks.get(self.position()? + 1)
    }

    /// The track before the current one; the first one stays put.
    pub fn previous(&self) -> Option<&QueuedTrack> {
        self.tracks.get(self.position()?.saturating_sub(1))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn order(paths: &[&str]) -> Vec<QueuedTrack> {
        paths.iter().map(|p| QueuedTrack { path: p.to_string(), ..Default::default() }).collect()
    }
    fn path(t: Option<&QueuedTrack>) -> Option<&str> {
        t.map(|t| t.path.as_str())
    }

    #[test]
    fn steps_through_the_order_and_stops_at_its_ends() {
        let mut q = Queue::default();
        assert_eq!(q.next(), None);
        q.set(order(&["a", "b"]));
        assert_eq!(q.next(), None, "nothing has started yet");
        q.start("a");
        assert_eq!(path(q.next()), Some("b"));
        assert_eq!(path(q.previous()), Some("a"));
        q.start("b");
        assert_eq!(q.next(), None);
        assert_eq!(path(q.previous()), Some("a"));
    }

    #[test]
    fn a_rescan_keeps_the_current_track() {
        let mut q = Queue::default();
        q.set(order(&["b"]));
        q.start("b");
        q.set(order(&["a", "b", "c"]));
        assert_eq!(path(q.current()), Some("b"));
        assert_eq!(path(q.next()), Some("c"));
        q.set(order(&["x"]));
        assert_eq!(q.current(), None);
    }

    #[test]
    fn a_track_may_start_before_the_order_is_known() {
        let mut q = Queue::default();
        q.start("a");
        assert_eq!(q.current(), None);
        q.set(order(&["a", "b"]));
        assert_eq!(path(q.current()), Some("a"));
        assert_eq!(path(q.next()), Some("b"));
    }
}
