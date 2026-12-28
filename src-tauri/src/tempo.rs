//! The beat: whether there is one, how fast it goes and where it falls.
//!
//! Fed with the onset detector's `novelty`, one value a hop. The question
//! asked is always the same: does assuming a beat explain when things start
//! better than assuming none?
//!
//! *Evidence.* A beat at a certain moment is worth something when an onset
//! falls there that is strong next to the others of the last seconds, and
//! costs something when nothing does. Both are measured against what a moment
//! picked at random would give, so a busy texture, in which anything lines up
//! with something, proves little.
//!
//! *Paths.* Every moment could be a beat, at any tempo from `MIN_BPM` to
//! `MAX_BPM`. For each, the best history that leads there is kept: the beat
//! before it, one period earlier, at the same tempo or nearly, and so on
//! back. Half the tempo and twice the tempo are paths like any other, and the
//! one that explains more wins. Alongside runs the history without any beat,
//! which costs and gains nothing. Starting a run of beats costs as much as
//! several good beats bring in, because among thousands of possible runs some
//! fit by accident for a little while. So a handful of attacks never makes a
//! beat, and music without one stays without one: there is no tempo until
//! there is a beat.
//!
//! *Looking ahead.* The analysis runs seconds ahead of the playhead. A hop's
//! answer is read off the best path once `LOOK_SECS` more have been heard,
//! and is stored with the hop it is about. A lock therefore starts at the
//! first beat of the rhythm it was found in and ends at the last one, instead
//! of some seconds after either. Nothing yet to come is ever played or shown.

use std::collections::VecDeque;

pub const MIN_BPM: f32 = 40.0;
pub const MAX_BPM: f32 = 220.0;
/// Sound heard past a hop before it is answered for.
pub const LOOK_SECS: f32 = 3.2;

/// What a beat is worth with no onset near it, and what the strongest onset
/// adds to that. Both are logarithms of odds.
const MISS: f32 = -1.2;
const HIT: f32 = 4.0;
/// What it costs to start following a beat, and to stop.
const ENTER: f32 = 9.5;
const LEAVE: f32 = 4.0;
/// What a tempo costs per beat for each octave, squared, it is away from the
/// usual one. This only settles which of two equally good ones it is.
const UNUSUAL: f32 = 1.2;
const USUAL_BPM: f32 = 112.0;
/// What changing tempo costs from one beat to the next, times the logarithm
/// of the change, and the most rows it can go at once.
const CHANGE: f32 = 90.0;
const DRIFT: usize = 4;
/// A beat may come this many frames early or late without the tempo changing,
/// at a price.
const LOOSE: isize = 2;
const LOOSE_COST: [f32; 3] = [0.3, 0.9, 2.2];

/// Onsets are compared with the strong ones, and with how busy the music is,
/// over about this long.
const MEMORY_SECS: f32 = 5.0;
/// In a near silence no onset is strong, however weak the others are.
const LEAST_STRONG: f32 = 0.35;
/// An onset stands out against this much on either side.
const AROUND_SECS: f32 = 0.2;
/// How much an onset still says about a beat 0, 1 and 2 frames away.
const NEAR: [f32; 3] = [1.0, 0.8, 0.4];

/// Beats to either side that go into the tempo and the confidence.
const SPAN: usize = 6;
/// Confidence it takes to lock, and to stay locked.
const LOCK: f32 = 0.5;
const HOLD: f32 = 0.3;

/// Frames whose beats are remembered for reading a path back: `LOOK_SECS`,
/// and several beats at the slowest tempo. A power of two, like `RECENT`.
const FRAMES: usize = 1024;
/// Frames whose scores are kept, for the next beat to build on: the longest
/// period and a little.
const RECENT: usize = 256;
/// `from` of a beat with nothing before it.
const FIRST: u8 = u8::MAX;
/// Hops longer than this (files below 13 kHz) can't place a beat.
const LONGEST_HOP: f32 = 0.04;

/// What is known about the beat at one hop.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct HopBeat {
    /// Beats a minute; 0 unless a beat is being followed.
    pub bpm: f32,
    /// How sure it is that there is a beat and that this is it, 0..1.
    pub confidence: f32,
    /// Position within the beat, 0..1, 0 being the beat itself. Runs only
    /// while locked.
    pub phase: f32,
    /// Sure enough to move things by.
    pub locked: bool,
    /// Strength of a beat falling on this hop, 0..1; 0 on every other hop.
    pub beat: f32,
}

/// A beat of some path: its frame, counted from the start, and its row.
type Beat = (usize, usize);

/// A tempo: whole frames from beat to beat.
struct Row {
    period: isize,
    /// What a beat at this tempo costs for being unusual.
    cost: f32,
    /// What it costs to come here from each row up to `DRIFT` away.
    from: [f32; 2 * DRIFT + 1],
}

pub struct BeatTracker {
    /// Hops to a frame (about 11 ms), and frames a second.
    step: usize,
    fps: f32,
    rows: Vec<Row>,

    // ---- from novelty to evidence
    hops: usize,
    peak: f32,
    around: usize,
    /// Novelty per frame, newest at the back.
    novelty: VecDeque<f32>,
    /// Strength of the onset peaking in each frame, newest at the back.
    onsets: VecDeque<f32>,
    /// Running sums that the size of a strong onset is taken from.
    cubes: f32,
    squares: f32,
    /// What a moment picked at random is worth.
    chance: f32,

    // ---- paths, by frame modulo `FRAMES` or `RECENT`, then by row
    frame: usize,
    /// Best score of a path whose last beat this is.
    score: Vec<f32>,
    /// The best of `score` from each row on, and which it is: the paths that
    /// can still be waiting for their next beat after so long.
    ahead: Vec<(f32, u8)>,
    /// How each beat was reached: rows and frames off the straight way back.
    from: Vec<u8>,
    evidence: Vec<f32>,
    fit: Vec<f32>,
    /// Score of the best path without a beat now, and, for each frame, the
    /// beat after which that path stopped having them.
    none: f32,
    left: Vec<Option<Beat>>,

    // ---- answers
    /// Beats of the best path, latest first, and whether another follows.
    trail: Vec<(usize, usize, bool)>,
    last_beat: isize,
    bpm: f32,
    confidence: f32,
    locked: bool,
    /// Answers per hop, oldest first. Drained by the caller.
    pub out: Vec<HopBeat>,
}

impl BeatTracker {
    pub fn new(hop_secs: f32) -> Self {
        let step = (0.0116 / hop_secs).round().max(1.0) as usize;
        let fps = 1.0 / (hop_secs * step as f32);
        let period = |bpm: f32| ((60.0 * fps / bpm).round() as isize).max(LOOSE + 1);
        let periods = period(MAX_BPM)..=period(MIN_BPM);
        let rows: Vec<Row> = if hop_secs > LONGEST_HOP { 0..=0 } else { periods }
            .map(|p| {
                let octaves = (60.0 * fps / p.max(1) as f32 / USUAL_BPM).log2();
                let from = std::array::from_fn(|i| {
                    let q = p + i as isize - DRIFT as isize;
                    CHANGE * (q.max(1) as f32 / p.max(1) as f32).ln().abs()
                });
                Row { period: p, cost: UNUSUAL * octaves * octaves, from }
            })
            .collect();
        let n = rows.len();
        let around = ((AROUND_SECS * fps).round() as usize).max(3);
        Self {
            step,
            fps,
            rows,
            hops: 0,
            peak: 0.0,
            around,
            // As if silence came before, so the first answer is for frame 0.
            novelty: VecDeque::from(vec![0.0; around]),
            onsets: VecDeque::from(vec![0.0; NEAR.len() - 1]),
            cubes: 0.0,
            squares: 0.0,
            chance: 1.0,
            frame: 0,
            score: vec![f32::NEG_INFINITY; n * RECENT],
            ahead: vec![(f32::NEG_INFINITY, 0); n * RECENT],
            from: vec![FIRST; n * FRAMES],
            evidence: vec![0.0; FRAMES],
            fit: vec![0.0; FRAMES],
            none: 0.0,
            left: vec![None; FRAMES],
            trail: Vec::with_capacity(32),
            last_beat: isize::MIN / 2,
            bpm: 0.0,
            confidence: 0.0,
            locked: false,
            out: Vec::new(),
        }
    }

    /// Takes the next hop. Answers appear in `out` some seconds of hops later.
    pub fn push(&mut self, novelty: f32) {
        if self.rows.len() == 1 {
            self.out.push(HopBeat::default());
            return;
        }
        self.peak = self.peak.max(novelty);
        self.hops += 1;
        if self.hops % self.step == 0 {
            let x = std::mem::take(&mut self.peak);
            self.weigh(x);
        }
    }

    /// Novelty in, evidence for a beat out, some frames later.
    fn weigh(&mut self, x: f32) {
        self.novelty.push_back(x);
        if self.novelty.len() < 2 * self.around + 1 {
            return;
        }
        // A peak, by how far it stands above its surroundings.
        let n = &self.novelty;
        let mid = n[self.around];
        let top = (1..=2).all(|d| mid > n[self.around - d] && mid >= n[self.around + d]);
        let mean = n.iter().sum::<f32>() / n.len() as f32;
        let z = if top { (mid - mean).max(0.0) } else { 0.0 };
        self.novelty.pop_front();

        // Against the strong ones of the last seconds: a mean of them in
        // which the weak hardly count.
        let keep = (-1.0 / (MEMORY_SECS * self.fps)).exp();
        self.cubes = self.cubes * keep + z * z * z;
        self.squares = self.squares * keep + z * z;
        let strong = (self.cubes / self.squares.max(1e-9)).max(LEAST_STRONG);
        self.onsets.push_back((z / strong).min(1.0));
        let reach = NEAR.len() - 1;
        if self.onsets.len() < 2 * reach + 1 {
            return;
        }
        let near = self.onsets.iter().enumerate();
        let fit = near.map(|(i, o)| o * NEAR[i.abs_diff(reach)]).fold(0.0, f32::max);
        self.onsets.pop_front();

        let odds = (MISS + HIT * fit).exp();
        self.chance = self.chance * keep + odds * (1.0 - keep);
        self.follow(odds.ln() - self.chance.max(0.5).ln(), fit);
    }

    /// Extends every path by a frame.
    fn follow(&mut self, evidence: f32, fit: f32) {
        let now = self.frame;
        let n = self.rows.len();
        self.evidence[now % FRAMES] = evidence;
        self.fit[now % FRAMES] = fit;

        // The best way without a beat: as before, or out of a beat just now.
        let none_before = self.none;
        let mut left = None;
        if now > 0 {
            left = self.left[(now - 1) % FRAMES];
            let (v, p) = self.ahead[(now - 1) % RECENT * n];
            if v - LEAVE > self.none {
                self.none = v - LEAVE;
                left = Some((now - 1, p as usize));
            }
        }
        self.left[now % FRAMES] = left;

        // For each tempo, the best beat one period back, give or take.
        let mut best = [(f32::NEG_INFINITY, 0u8); RECENT];
        for (p, row) in self.rows.iter().enumerate() {
            for d in -LOOSE..=LOOSE {
                let s = now as isize - row.period + d;
                if s >= 0 {
                    let v = self.score[s as usize % RECENT * n + p] - LOOSE_COST[d.unsigned_abs()];
                    if v > best[p].0 {
                        best[p] = (v, (d + LOOSE) as u8);
                    }
                }
            }
            best[p].0 -= row.cost;
        }
        // A beat here at each tempo, reached from one at that tempo or
        // nearly, or the first of its run.
        let at = now % RECENT * n;
        for (p, row) in self.rows.iter().enumerate() {
            let mut b = (none_before - ENTER - row.cost, FIRST);
            for q in p.saturating_sub(DRIFT)..(p + DRIFT + 1).min(n) {
                let i = q + DRIFT - p;
                let v = best[q].0 - row.from[i];
                if v > b.0 {
                    b = (v, (i as u8) << 4 | best[q].1);
                }
            }
            self.score[at + p] = b.0 + evidence;
            self.from[now % FRAMES * n + p] = b.1;
        }
        let mut top = (f32::NEG_INFINITY, 0);
        for p in (0..n).rev() {
            if self.score[at + p] > top.0 {
                top = (self.score[at + p], p as u8);
            }
            self.ahead[at + p] = top;
        }

        // Scores only mean something next to each other. Kept small, so hours
        // of music don't wear their precision away.
        if self.none > 4096.0 {
            let base = std::mem::take(&mut self.none);
            self.score.iter_mut().for_each(|s| *s -= base);
            self.ahead.iter_mut().for_each(|a| a.0 -= base);
        }

        self.frame += 1;
        let look = (LOOK_SECS * self.fps) as usize;
        if now >= look {
            self.trace(now, now - look);
            self.answer(now - look);
        }
    }

    /// Reads the best path as of frame `now` back to some beats before `at`.
    fn trace(&mut self, now: usize, at: usize) {
        let n = self.rows.len();
        // The best path still waiting for its next beat.
        let mut end = (f32::NEG_INFINITY, None);
        let shortest = self.rows[0].period + LOOSE;
        for s in now.saturating_sub((self.rows[n - 1].period + LOOSE) as usize)..=now {
            // Rows are a frame apart: those too short for the time gone by
            // since `s` have missed theirs.
            let p = ((now - s) as isize - shortest).max(0) as usize;
            let (v, p) = self.ahead[s % RECENT * n + p];
            if v > end.0 {
                end = (v, Some((s, p as usize)));
            }
        }
        self.trail.clear();
        let mut follows = false;
        let mut beat = if end.0 > self.none { end.1 } else { self.left[now % FRAMES] };
        let mut past = 0;
        while let Some((f, p)) = beat {
            if now - f >= FRAMES || past == SPAN {
                break;
            }
            self.trail.push((f, p, follows));
            past += (f <= at) as usize;
            let from = self.from[f % FRAMES * n + p];
            follows = from != FIRST;
            beat = if follows {
                let q = p + (from >> 4) as usize - DRIFT;
                Some(((f as isize - self.rows[q].period + (from & 15) as isize - LOOSE) as usize, q))
            } else if f > 0 {
                self.left[(f - 1) % FRAMES]
            } else {
                None
            };
        }
    }

    /// Answers for frame `at` from the path in `trail`.
    fn answer(&mut self, at: usize) {
        let mut hop = HopBeat::default();
        let mut sure = 0.0;
        let mut fresh = None;
        // The beat at or before `at`, unless its run ended there.
        if let Some(i) = self.trail.iter().position(|b| b.0 <= at) {
            let (f, row, follows) = self.trail[i];
            let period = self.rows[row].period as usize;
            let next = if follows { self.trail[i - 1].0 } else { f + period };
            if at < next {
                (sure, hop.bpm) = self.judge(i);
                hop.phase = (at - f) as f32 / (next - f).max(1) as f32;
                // A frame or two late if the path has only just settled.
                if at - f < 3 && f as isize - self.last_beat > (period / 2) as isize {
                    fresh = Some(f);
                    hop.beat = 0.3 + 0.7 * self.fit[f % FRAMES];
                }
            }
        }

        let ease = 1.0 - (-1.0 / (0.35 * self.fps)).exp();
        self.confidence = if self.locked || sure < self.confidence { self.confidence + (sure - self.confidence) * ease } else { sure };
        self.locked = hop.bpm > 0.0 && self.confidence > if self.locked { HOLD } else { LOCK };
        if self.locked {
            let same = (hop.bpm / self.bpm.max(1.0) - 1.0).abs() < 0.04;
            self.bpm = if same { self.bpm + (hop.bpm - self.bpm) * 0.05 } else { hop.bpm };
            hop.bpm = self.bpm;
            hop.locked = true;
            if let Some(f) = fresh {
                self.last_beat = f as isize;
            }
        } else {
            self.bpm = 0.0;
            hop = HopBeat::default();
        }
        hop.confidence = self.confidence;
        self.out.push(hop);
        hop.beat = 0.0;
        self.out.extend(std::iter::repeat_n(hop, self.step - 1));
    }

    /// Confidence and tempo at the `i`th beat of `trail`, from the beats of
    /// its run around it.
    fn judge(&self, i: usize) -> (f32, f32) {
        let mut a = i;
        while a > 0 && self.trail[a].2 && i - a < SPAN {
            a -= 1;
        }
        let mut z = i;
        while z + 1 < self.trail.len() && self.trail[z + 1].2 && z - i < SPAN {
            z += 1;
        }
        let run = &self.trail[a..=z];
        let m = run.len();

        // How well the beats are borne out, the nearest counting most, and
        // whether there are enough of them.
        let (mut sum, mut weight) = (0.0, 0.0);
        for (k, b) in run.iter().enumerate() {
            let w = 1.0 / (1.0 + (k + a).abs_diff(i) as f32 * 0.25);
            sum += w * ((self.evidence[b.0 % FRAMES] + 0.4) / 1.9).clamp(0.0, 1.0);
            weight += w;
        }
        let sure = sum / weight * (m as f32 / SPAN as f32).min(1.0);
        if m < 2 {
            return (sure, 0.0);
        }

        // Tempo is the slope of a straight line through their times.
        let base = run[m - 1].0;
        let time = |k: usize| (run[m - 1 - k].0 - base) as f32;
        let mid = (m - 1) as f32 / 2.0;
        let mean = (0..m).map(time).sum::<f32>() / m as f32;
        let (mut num, mut den) = (0.0, 0.0);
        for k in 0..m {
            let x = k as f32 - mid;
            num += x * (time(k) - mean);
            den += x * x;
        }
        (sure, 60.0 * self.fps * den / num.max(1e-6))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Novelty as clean strokes `every` so many hops would make it.
    fn strokes(t: &mut BeatTracker, hops: usize, every: usize) {
        for i in 0..hops {
            t.push(if i % every == 0 { 1.5 } else { 0.0 });
        }
    }

    #[test]
    fn answers_for_the_hop_it_is_about() {
        let hop = 0.01;
        let mut t = BeatTracker::new(hop);
        strokes(&mut t, 1200, 50);
        // As far behind as it says, and a beat exactly on each stroke.
        let behind = (1200 - t.out.len()) as f32 * hop;
        assert!(behind >= LOOK_SECS && behind < LOOK_SECS + AROUND_SECS + 0.05, "{behind}");
        for (i, b) in t.out.iter().enumerate().skip(100) {
            assert_eq!(b.beat > 0.0, i % 50 == 0, "hop {i}");
            assert!(b.locked && (b.bpm - 120.0).abs() < 0.5, "hop {i}: {b:?}");
            assert!((b.phase - (i % 50) as f32 / 50.0).abs() < 0.021, "hop {i}: {b:?}");
        }
    }

    /// Two hours of a beat, and it is still as precise.
    #[test]
    fn doesnt_wear_out() {
        let hop = 0.0116;
        let mut t = BeatTracker::new(hop);
        for _ in 0..12 {
            t.out.clear();
            strokes(&mut t, 43 * 1200, 43);
        }
        let real = 60.0 / (hop * 43.0);
        for b in &t.out {
            assert!(b.locked && (b.bpm - real).abs() < 0.1 && b.confidence > 0.9, "{b:?}");
        }
    }

    /// Hops too long to place a beat with: it says so, one answer a hop.
    #[test]
    fn stays_out_of_what_it_cannot_judge() {
        let mut t = BeatTracker::new(512.0 / 8000.0);
        strokes(&mut t, 900, 8);
        assert_eq!(t.out, vec![HopBeat::default(); 900]);
    }
}
