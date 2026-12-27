//! The sound around the playhead, kept so it can be run by hand: backward,
//! faster or held still, as a record is under a finger.
//!
//! Everything the render callback takes from the decoder passes through here
//! on its way out. In ordinary playback that is a copy and nothing more: the
//! samples leave exactly as they came. While the ring round the cover is
//! being turned, the callback reads between them instead, at whatever speed
//! the hand gives. Letting go carries on from wherever that led.
//!
//! What was heard before the oldest sample here (after a jump there is
//! little) is decoded again on a thread of its own and joined on as a
//! `Piece`.
//!
//! Used on the audio callback: nothing here allocates once made.

/// Most pieces joined on at once. More than a hand turns back in one go.
pub const MAX_PIECES: usize = 8;

/// A stretch of earlier sound: interleaved frames, the first of them `from`.
pub struct Piece {
    pub from: u64,
    pub samples: Vec<f32>,
}

pub struct Tape {
    ring: Vec<f32>,
    frames: usize,
    channels: usize,
    /// The ring holds the frames `start..end` of the track.
    start: u64,
    end: u64,
    /// Earlier sound, each piece ending where the one before it starts and
    /// the first of them at `start`.
    pieces: Vec<Piece>,
}

impl Tape {
    pub fn new(frames: usize, channels: usize) -> Self {
        let (frames, channels) = (frames.max(8), channels.max(1));
        Self { ring: vec![0.0; frames * channels], frames, channels, start: 0, end: 0, pieces: Vec::with_capacity(MAX_PIECES) }
    }

    pub fn oldest(&self) -> u64 {
        self.pieces.last().map_or(self.start, |p| p.from)
    }

    /// One past the newest frame.
    pub fn end(&self) -> u64 {
        self.end
    }

    /// Empties it; the next frame is number `at`.
    pub fn reset(&mut self, at: u64, spent: impl FnMut(Vec<f32>)) {
        self.start = at;
        self.end = at;
        self.let_go(spent);
    }

    /// Hands the pieces' memory out, to be freed off the audio thread.
    fn let_go(&mut self, mut spent: impl FnMut(Vec<f32>)) {
        while let Some(p) = self.pieces.pop() {
            spent(p.samples);
        }
    }

    pub fn push(&mut self, frame: &[f32], spent: impl FnMut(Vec<f32>)) {
        if (self.end - self.start) as usize == self.frames {
            self.start += 1;
            if !self.pieces.is_empty() {
                self.let_go(spent); // they no longer join on
            }
        }
        let at = (self.end % self.frames as u64) as usize * self.channels;
        self.ring[at..at + self.channels].copy_from_slice(&frame[..self.channels]);
        self.end += 1;
    }

    /// Joins on a piece that ends where the tape starts; gives back any other.
    pub fn join(&mut self, piece: Piece) -> Result<(), Piece> {
        let len = (piece.samples.len() / self.channels) as u64;
        if len == 0 || self.pieces.len() == MAX_PIECES || piece.from + len != self.oldest() {
            return Err(piece);
        }
        self.pieces.push(piece);
        Ok(())
    }

    /// The samples of frame `i`, which must be on the tape.
    pub fn frame(&self, i: u64) -> &[f32] {
        if i >= self.start {
            let at = (i % self.frames as u64) as usize * self.channels;
            return &self.ring[at..at + self.channels];
        }
        for p in &self.pieces {
            if i >= p.from {
                let at = (i - p.from) as usize * self.channels;
                return &p.samples[at..at + self.channels];
            }
        }
        &self.ring[..self.channels]
    }

    /// The sound at `pos`, between two frames, on a smooth curve through the
    /// four around it. `out` takes one sample a channel.
    pub fn between(&self, pos: f64, out: &mut [f32]) {
        let (lo, hi) = (self.oldest(), self.end);
        if hi == lo {
            out.fill(0.0);
            return;
        }
        let base = pos.max(0.0).floor();
        let t = (pos - base) as f32;
        let i = base as i64;
        let at = |k: i64| self.frame((i + k).clamp(lo as i64, hi as i64 - 1) as u64);
        let (a, b, c, d) = (at(-1), at(0), at(1), at(2));
        for ch in 0..self.channels.min(out.len()) {
            let m1 = (c[ch] - a[ch]) * 0.5;
            let m2 = (d[ch] - b[ch]) * 0.5;
            let step = c[ch] - b[ch];
            out[ch] = b[ch] + t * (m1 + t * (3.0 * step - 2.0 * m1 - m2 + t * (m1 + m2 - 2.0 * step)));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn filled(frames: usize, upto: u64) -> Tape {
        let mut t = Tape::new(frames, 2);
        for i in 0..upto {
            t.push(&[i as f32, -(i as f32)], |_| {});
        }
        t
    }

    #[test]
    fn keeps_the_last_frames_exactly() {
        let t = filled(100, 250);
        assert_eq!((t.oldest(), t.end()), (150, 250));
        assert_eq!(t.frame(150), [150.0, -150.0]);
        assert_eq!(t.frame(249), [249.0, -249.0]);
    }

    #[test]
    fn reads_between_frames() {
        let t = filled(100, 100);
        let mut out = [0.0; 2];
        t.between(41.25, &mut out);
        assert!((out[0] - 41.25).abs() < 1e-3 && (out[1] + 41.25).abs() < 1e-3, "{out:?}");
        t.between(41.0, &mut out);
        assert_eq!(out, [41.0, -41.0]);
    }

    #[test]
    fn earlier_sound_joins_only_where_it_fits() {
        let mut t = Tape::new(100, 1);
        t.reset(500, |_| {});
        t.push(&[500.0], |_| {});
        let piece = |from: u64, n: u64| Piece { from, samples: (from..from + n).map(|i| i as f32).collect() };
        assert!(t.join(piece(300, 100)).is_err());
        assert!(t.join(piece(400, 100)).is_ok());
        assert!(t.join(piece(350, 50)).is_ok());
        assert_eq!(t.oldest(), 350);
        for i in [350, 399, 400, 499, 500] {
            assert_eq!(t.frame(i), [i as f32]);
        }
        // Once the ring drops a frame, there'd be a hole between them.
        let mut freed = 0;
        for i in 501..601 {
            t.push(&[i as f32], |_| freed += 1);
        }
        assert_eq!((t.oldest(), freed), (501, 2));
    }
}
