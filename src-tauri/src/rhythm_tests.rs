//! Onsets and beat, tried on sound whose rhythm is known: drums, pads, drones
//! and noise made here and run through the whole analysis the way a decoder
//! feeds it. Every case also runs at the other end of what can go wrong: a
//! beat that isn't there must not be found, one that is must not be missed.

use crate::beat::{BandAnalyzer, HopFrame};
use crate::tempo::HopBeat;
use std::f32::consts::TAU;

const CD: u32 = 44_100;
/// An attack shows in the hop whose window it is entering, so hits and beats
/// come this many samples before the sound itself, give or take `NEAR`
/// seconds or a hop.
const LEAD: f32 = 1500.0;
const NEAR: f32 = 0.025;

/// Random, but the same every time.
struct Dice(u32);

impl Dice {
    fn unit(&mut self) -> f32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 17;
        self.0 ^= self.0 << 5;
        (self.0 >> 8) as f32 / (1u32 << 24) as f32
    }

    fn between(&mut self, a: f32, b: f32) -> f32 {
        a + (b - a) * self.unit()
    }

    fn noise(&mut self) -> f32 {
        self.unit() * 2.0 - 1.0
    }
}

/// A recording in the making. Mono.
struct Sound {
    rate: u32,
    x: Vec<f32>,
    dice: Dice,
}

impl Sound {
    fn new(rate: u32, secs: f32) -> Self {
        Self { rate, x: vec![0.0; (secs * rate as f32) as usize], dice: Dice(0x2F6E_2B1) }
    }

    /// Mixes `f(seconds since at)` in, for `secs`.
    fn add(&mut self, at: f32, secs: f32, mut f: impl FnMut(f32, &mut Dice) -> f32) {
        let from = (at.max(0.0) * self.rate as f32).round() as usize;
        let to = (((at + secs) * self.rate as f32) as usize).min(self.x.len());
        for i in from..to {
            self.x[i] += f((i - from) as f32 / self.rate as f32, &mut self.dice);
        }
    }

    fn click(&mut self, at: f32, amp: f32) {
        self.add(at, 0.06, |t, _| amp * (TAU * 1500.0 * t).sin() * (-t / 0.008).exp());
    }

    fn kick(&mut self, at: f32, amp: f32) {
        // Falls from 140 to 50 Hz.
        self.add(at, 0.35, |t, _| {
            let phase = 50.0 * t + 90.0 * 0.03 * (1.0 - (-t / 0.03).exp());
            amp * (TAU * phase).sin() * (-t / 0.09).exp()
        });
    }

    fn snare(&mut self, at: f32, amp: f32) {
        self.add(at, 0.25, |t, d| amp * (0.6 * d.noise() + 0.5 * (TAU * 190.0 * t).sin()) * (-t / 0.05).exp());
    }

    fn hat(&mut self, at: f32, amp: f32) {
        let mut last = 0.0;
        self.add(at, 0.08, |t, d| {
            let n = d.noise();
            let high = n - last;
            last = n;
            amp * 0.5 * high * (-t / 0.018).exp()
        });
    }

    /// A chord that breathes in and out over `fade` seconds.
    fn pad(&mut self, at: f32, secs: f32, fade: f32, notes: &[f32], amp: f32) {
        for (i, &hz) in notes.iter().enumerate() {
            let (a, detune) = (amp / notes.len() as f32, 0.21 + 0.13 * i as f32);
            self.add(at, secs, |t, _| {
                let env = ((t / fade).min(1.0) * ((secs - t) / fade).clamp(0.0, 1.0)).max(0.0);
                let env = env * env * (3.0 - 2.0 * env);
                let tone = |hz: f32| (TAU * hz * t).sin() + 0.4 * (TAU * 2.0 * hz * t).sin() + 0.2 * (TAU * 3.0 * hz * t).sin();
                a * env * 0.5 * (tone(hz) + tone(hz + detune))
            });
        }
    }

    /// Noise through a slowly wandering low-pass: wind, surf, tape.
    fn wind(&mut self, at: f32, secs: f32, amp: f32) {
        let mut y = 0.0;
        self.add(at, secs, |t, d| {
            let open = 0.02 + 0.015 * (TAU * 0.07 * t).sin();
            y += (d.noise() - y) * open;
            amp * 4.0 * y * (0.7 + 0.3 * (TAU * 0.11 * t).sin()) * (t / 2.0).min(1.0)
        });
    }

    /// A struck bowl or bell: starts softly, rings for seconds.
    fn chime(&mut self, at: f32, hz: f32, amp: f32) {
        self.add(at, 5.0, |t, _| {
            let env = (t / 0.03).min(1.0) * (-t / 1.4).exp();
            amp * env * ((TAU * hz * t).sin() + 0.5 * (TAU * 2.76 * hz * t).sin() * (-t / 0.5).exp())
        });
    }
}

struct Heard {
    hop: f32,
    /// `LEAD` and `NEAR` in seconds.
    lead: f32,
    near: f32,
    frames: Vec<HopFrame>,
    beats: Vec<HopBeat>,
}

fn hear(s: &Sound) -> Heard {
    hear_from(s, 0.0)
}

/// As after a seek: the analysis starts anew at `from`. Times count from there.
fn hear_from(s: &Sound, from: f32) -> Heard {
    let mut a = BandAnalyzer::new(s.rate, 1);
    let (mut frames, mut beats) = (Vec::new(), Vec::new());
    for chunk in s.x[(from * s.rate as f32) as usize..].chunks(1152) {
        a.push(chunk);
        frames.append(&mut a.frames);
        beats.append(&mut a.beats);
        assert!(beats.len() <= frames.len());
    }
    a.finish();
    frames.append(&mut a.frames);
    beats.append(&mut a.beats);
    assert_eq!(frames.len(), beats.len(), "every hop is answered for");
    let hop = a.hop_secs() as f32;
    Heard { hop, lead: LEAD / s.rate as f32, near: NEAR.max(1.2 * hop), frames, beats }
}

impl Heard {
    fn span(&self, from: f32, to: f32) -> std::ops::Range<usize> {
        let at = |t: f32| ((t / self.hop) as usize).min(self.beats.len());
        at(from)..at(to)
    }

    /// Share of the time between `from` and `to` that a beat is followed.
    fn locked(&self, from: f32, to: f32) -> f32 {
        let s = &self.beats[self.span(from, to)];
        s.iter().filter(|b| b.locked).count() as f32 / s.len().max(1) as f32
    }

    fn bpms(&self, from: f32, to: f32) -> Vec<f32> {
        let mut v: Vec<f32> = self.beats[self.span(from, to)].iter().filter(|b| b.locked).map(|b| b.bpm).collect();
        v.sort_by(f32::total_cmp);
        v
    }

    fn bpm(&self, from: f32, to: f32) -> f32 {
        let v = self.bpms(from, to);
        v.get(v.len() / 2).copied().unwrap_or(0.0)
    }

    /// When beats fall, as heard.
    fn beat_times(&self, from: f32, to: f32) -> Vec<f32> {
        let s = self.span(from, to);
        s.filter(|&i| self.beats[i].beat > 0.0).map(|i| i as f32 * self.hop + self.lead).collect()
    }

    /// Onsets of bass (0), mids (1) or treble (2), as heard: time, strength.
    fn hits(&self, third: usize, from: f32, to: f32) -> Vec<(f32, f32)> {
        self.events(from, to, |f| f.hits[third])
    }

    fn impacts(&self, from: f32, to: f32) -> Vec<(f32, f32)> {
        self.events(from, to, |f| f.impact)
    }

    fn events(&self, from: f32, to: f32, f: impl Fn(&HopFrame) -> f32) -> Vec<(f32, f32)> {
        let s = self.span(from, to);
        s.map(|i| (i as f32 * self.hop + self.lead, f(&self.frames[i]))).filter(|e| e.1 > 0.0).collect()
    }

    fn change(&self, from: f32, to: f32) -> f32 {
        let s = &self.frames[self.span(from, to)];
        s.iter().map(|f| f.change).sum::<f32>() / s.len().max(1) as f32
    }

    /// No tempo, no beat, no phase running, at any time between.
    fn assert_beatless(&self, from: f32, to: f32, what: &str) {
        let held = self.locked(from, to);
        assert_eq!(held, 0.0, "{what}: locked {:.0}% of the time, at {:.1} BPM", held * 100.0, self.bpm(from, to));
        for b in &self.beats[self.span(from, to)] {
            assert!(b.bpm == 0.0 && b.beat == 0.0 && b.phase == 0.0, "{what}: {b:?}");
        }
    }

    /// Locked to `bpm` between `from` and `to`, with a beat on every
    /// `offset + n * 60 / bpm` and nowhere else.
    fn assert_follows(&self, bpm: f32, offset: f32, from: f32, to: f32, what: &str) {
        let held = self.locked(from, to);
        assert!(held > 0.97, "{what}: locked only {:.0}% of the time", held * 100.0);
        let all = self.bpms(from, to);
        let (low, mid, high) = (all[all.len() / 50], all[all.len() / 2], all[all.len() - 1 - all.len() / 50]);
        assert!((mid / bpm - 1.0).abs() < 0.01, "{what}: {mid:.1} BPM instead of {bpm}");
        assert!(low > bpm * 0.97 && high < bpm * 1.03, "{what}: tempo wanders from {low:.1} to {high:.1}");
        let period = 60.0 / bpm;
        let times = self.beat_times(from, to);
        let expected = (to - from) / period;
        assert!((times.len() as f32 - expected).abs() <= 1.5, "{what}: {} beats instead of {expected:.0}", times.len());
        for t in times {
            let off = ((t - offset) / period + 0.5).rem_euclid(1.0) - 0.5;
            assert!((off * period).abs() < self.near, "{what}: beat at {t:.3} s is {:.0} ms off", off * period * 1000.0);
        }
        // The phase runs from one beat to the next.
        for i in self.span(from, to) {
            let t = i as f32 * self.hop + self.lead;
            let off = ((t - offset) / period - self.beats[i].phase + 0.5).rem_euclid(1.0) - 0.5;
            assert!((off * period).abs() < self.near + self.hop, "{what}: phase {:.2} at {t:.3} s", self.beats[i].phase);
        }
    }
}

fn metronome(rate: u32, bpm: f32, secs: f32) -> Sound {
    let mut s = Sound::new(rate, secs);
    let mut t = 0.5;
    while t < secs {
        s.click(t, 0.5);
        t += 60.0 / bpm;
    }
    s
}

/// A bar of eight eighths, over and over: `x` marks a stroke.
struct Pattern<'a> {
    kick: &'a str,
    snare: &'a str,
    hat: &'a str,
}

/// Plays bars of `p` from `from` to `to`, each step half a beat, every stroke
/// up to `loose` seconds early or late.
fn play(s: &mut Sound, p: &Pattern, bpm: f32, from: f32, to: f32, loose: f32) {
    let step = 30.0 / bpm;
    let mut n = 0;
    loop {
        let t = from + n as f32 * step;
        if t >= to {
            break;
        }
        let on = |line: &str| line.as_bytes()[n % line.len()] == b'x';
        let when = |s: &mut Sound| t + loose * s.dice.noise();
        if on(p.kick) {
            let t = when(s);
            s.kick(t, 0.7);
        }
        if on(p.snare) {
            let t = when(s);
            s.snare(t, 0.45);
        }
        if on(p.hat) {
            let t = when(s);
            s.hat(t, 0.25);
        }
        n += 1;
    }
}

const ROCK: Pattern = Pattern { kick: "x...x...", snare: "..x...x.", hat: "xxxxxxxx" };

/// Bells and strokes at random moments, `gap` seconds apart on average.
fn scatter(s: &mut Sound, from: f32, to: f32, gap: f32, mut strike: impl FnMut(&mut Sound, f32)) {
    let mut t = from;
    loop {
        t += -gap * (1.0 - s.dice.unit()).max(1e-6).ln();
        if t >= to {
            break;
        }
        strike(s, t);
    }
}

fn ambient(secs: f32) -> Sound {
    let mut s = Sound::new(CD, secs);
    let chords: [&[f32]; 4] = [&[110.0, 164.8, 220.0, 277.2], &[92.5, 146.8, 220.0, 293.7], &[82.4, 164.8, 207.7, 246.9], &[73.4, 146.8, 185.0, 277.2]];
    let mut t = 0.0;
    let mut i = 0;
    while t < secs {
        s.pad(t, 11.0, 4.0, chords[i % 4], 0.35);
        t += 7.3;
        i += 1;
    }
    s.wind(0.0, secs, 0.05);
    s
}

// ---- nothing to follow ----

#[test]
fn silence_is_silent() {
    let h = hear(&Sound::new(CD, 12.0));
    h.assert_beatless(0.0, 12.0, "silence");
    assert!(h.beats.iter().all(|b| b.confidence == 0.0));
    assert!(h.frames.iter().all(|f| f.hits == [0.0; 3] && f.onsets.iter().all(|&o| o == 0)));
    assert!(h.frames.iter().all(|f| f.impact == 0.0 && f.change == 0.0));
}

/// Hiss 80 dB down is not music.
#[test]
fn hiss_below_hearing_is_silence_too() {
    let mut s = Sound::new(CD, 12.0);
    s.add(0.0, 12.0, |_, d| 1e-4 * d.noise());
    // With a crackle now and then.
    scatter(&mut s, 0.0, 12.0, 0.4, |s, t| s.click(t, 0.002));
    let h = hear(&s);
    h.assert_beatless(0.0, 12.0, "hiss");
    assert!(h.impacts(0.0, 12.0).is_empty(), "{:?}", h.impacts(0.0, 12.0));
}

#[test]
fn sustained_tone_has_no_beats() {
    for hz in [55.0, 220.0, 1000.0] {
        let mut s = Sound::new(CD, 20.0);
        // With a player's vibrato and slight swells.
        s.add(0.5, 19.0, |t, _| {
            let bend = 0.004 * hz / (TAU * 5.3) * TAU * (TAU * 5.3 * t).sin();
            0.4 * (t / 0.05).min(1.0) * (1.0 + 0.08 * (TAU * 2.1 * t).sin()) * (TAU * hz * t + bend).sin()
        });
        let h = hear(&s);
        h.assert_beatless(0.0, 20.0, "tone");
        // It may begin. Then nothing begins any more.
        for third in 0..3 {
            assert!(h.hits(third, 1.0, 19.0).is_empty(), "{hz} Hz: {:?}", h.hits(third, 1.0, 19.0));
        }
        assert!(h.impacts(1.0, 19.0).is_empty());
    }
}

/// Two strings a little out of tune cancel twice a second. It pulses, but
/// nobody plays anything.
#[test]
fn tones_beating_against_each_other_are_no_beat() {
    let mut s = Sound::new(CD, 24.0);
    s.add(0.5, 23.0, |t, _| 0.3 * (t / 0.3).min(1.0) * ((TAU * 220.0 * t).sin() + (TAU * 222.0 * t).sin()));
    let h = hear(&s);
    h.assert_beatless(0.0, 24.0, "beating tones");
    assert!(h.impacts(1.5, 23.0).is_empty(), "{:?}", h.impacts(1.5, 23.0));
}

#[test]
fn ambient_pad_moves_without_a_beat() {
    let h = hear(&ambient(45.0));
    h.assert_beatless(0.0, 45.0, "pad");
    assert!(h.impacts(0.0, 45.0).is_empty(), "nothing to shake at: {:?}", h.impacts(0.0, 45.0));
    // Still something to draw: the energy swells and the sound changes.
    let bass: Vec<f32> = h.frames[h.span(6.0, 40.0)].iter().map(|f| f.bands[0]).collect();
    let (low, high) = bass.iter().fold((1.0f32, 0.0f32), |(a, b), &x| (a.min(x), b.max(x)));
    assert!(high - low > 0.25, "bass energy only moves from {low:.2} to {high:.2}");
    assert!(h.change(6.0, 40.0) > 0.01, "{}", h.change(6.0, 40.0));
}

/// A pad swelling from nothing to full, again and again, is not a stroke.
#[test]
fn swells_are_not_onsets() {
    let mut s = Sound::new(CD, 40.0);
    for i in 0..8 {
        s.pad(i as f32 * 5.0, 5.0, 1.2, &[98.0, 196.0, 293.7, 392.0], 0.6);
    }
    let h = hear(&s);
    h.assert_beatless(0.0, 40.0, "swells");
    assert!(h.hits(0, 0.0, 40.0).is_empty(), "{:?}", h.hits(0, 0.0, 40.0));
    assert!(h.impacts(0.0, 40.0).is_empty(), "{:?}", h.impacts(0.0, 40.0));
}

/// Chords following each other at one level: something changes, nothing hits.
#[test]
fn chord_changes_are_not_kicks() {
    let mut s = Sound::new(CD, 40.0);
    let chords: [&[f32]; 3] = [&[110.0, 220.0, 277.2, 329.6], &[98.0, 196.0, 246.9, 293.7], &[87.3, 174.6, 220.0, 261.6]];
    for i in 0..18 {
        // Overlapping by the fade, so the level holds.
        s.pad(i as f32 * 2.2, 2.45, 0.25, chords[i % 3], 0.6);
    }
    let h = hear(&s);
    assert!(h.impacts(1.0, 38.0).is_empty(), "{:?}", h.impacts(1.0, 38.0));
    let strong: Vec<_> = h.hits(0, 1.0, 38.0).into_iter().filter(|h| h.1 > 0.5).collect();
    assert!(strong.is_empty(), "{strong:?}");
    h.assert_beatless(0.0, 38.0, "chords");
}

/// Bells over a pad, whenever they like.
#[test]
fn scattered_bells_hold_no_beat() {
    for seed in 1..=6 {
        let mut s = ambient(60.0);
        s.dice = Dice(seed * 7919);
        scatter(&mut s, 0.0, 58.0, 0.9, |s, t| {
            let (hz, amp) = (s.dice.between(300.0, 1400.0), s.dice.between(0.05, 0.2));
            s.chime(t, hz, amp);
        });
        let h = hear(&s);
        let held = h.locked(0.0, 58.0);
        assert!(held < 0.1, "seed {seed}: locked {:.0}% of the time at {:.0} BPM", held * 100.0, h.bpm(0.0, 58.0));
    }
}

/// Strokes as loud and as many as a drummer's, at random moments.
#[test]
fn irregular_drumming_holds_no_beat() {
    let mut total = 0.0;
    for seed in 1..=8 {
        let mut s = Sound::new(CD, 60.0);
        s.dice = Dice(seed * 104_729);
        scatter(&mut s, 0.0, 59.0, 0.28, |s, t| match (s.dice.unit() * 3.0) as u32 {
            0 => s.kick(t, 0.7),
            1 => s.snare(t, 0.45),
            _ => s.hat(t, 0.3),
        });
        let h = hear(&s);
        assert!(h.hits(0, 0.0, 59.0).len() > 30, "the strokes are heard");
        let held = h.locked(0.0, 59.0);
        assert!(held < 0.2, "seed {seed}: locked {:.0}% of the time at {:.0} BPM", held * 100.0, h.bpm(0.0, 59.0));
        total += held / 8.0;
    }
    assert!(total < 0.05, "locked {:.0}% of the time", total * 100.0);
}

/// A few strokes that happen to be even are not yet a rhythm.
#[test]
fn a_handful_of_attacks_is_no_beat() {
    let mut s = Sound::new(CD, 20.0);
    for i in 0..4 {
        s.kick(5.0 + 0.5 * i as f32, 0.7);
    }
    hear(&s).assert_beatless(0.0, 20.0, "four kicks");
}

// ---- something to follow ----

#[test]
fn follows_a_metronome() {
    for bpm in [60.0, 90.0, 120.0, 150.0] {
        let h = hear(&metronome(CD, bpm, 30.0));
        h.assert_follows(bpm, 0.5, 4.0, 26.0, &format!("metronome at {bpm}"));
        assert!(h.beats[h.span(6.0, 24.0)].iter().all(|b| b.confidence > 0.7), "{bpm}: unsure");
        // Every click is an onset, and none is counted twice.
        let clicks = (20.0 * bpm / 60.0).round();
        let n = h.hits(1, 4.0 + 0.5, 24.0 + 0.5).len() as f32;
        assert!((n - clicks).abs() <= 1.0, "{bpm}: {n} onsets for {clicks} clicks");
    }
}

/// The hops of a 96 kHz file are less than half as long.
#[test]
fn follows_at_any_sample_rate() {
    for rate in [16_000, 22_050, 48_000, 88_200, 96_000, 192_000] {
        let h = hear(&metronome(rate, 100.0, 16.0));
        h.assert_follows(100.0, 0.5, 4.0, 13.0, &format!("{rate} Hz"));
    }
}

#[test]
fn follows_kick_and_snare() {
    for bpm in [72.0, 96.0, 118.0, 140.0] {
        let mut s = Sound::new(CD, 30.0);
        play(&mut s, &ROCK, bpm, 0.5, 30.0, 0.0);
        let h = hear(&s);
        h.assert_follows(bpm, 0.5, 4.0, 26.0, &format!("rock at {bpm}"));
    }
}

/// People are 10 ms early or late, and there is a band around them.
#[test]
fn follows_a_loose_drummer_in_a_band() {
    let mut s = ambient(40.0);
    play(&mut s, &ROCK, 104.0, 0.5, 40.0, 0.012);
    let h = hear(&s);
    assert!(h.locked(4.0, 36.0) > 0.95, "locked {:.2}", h.locked(4.0, 36.0));
    assert!((h.bpm(4.0, 36.0) - 104.0).abs() < 1.5, "{}", h.bpm(4.0, 36.0));
}

/// More strokes between the beats than on them. The beats still are where
/// the pulse is, and only there.
#[test]
fn syncopation_is_not_mistaken_for_beats() {
    // Tresillo in the bass, off-beat hats, backbeat.
    let p = Pattern { kick: "x..x..x.", snare: "..x...x.", hat: ".x.x.x.x" };
    let mut s = Sound::new(CD, 40.0);
    play(&mut s, &p, 100.0, 0.5, 40.0, 0.004);
    let h = hear(&s);
    let strokes = 32.0 * 100.0 / 60.0 * 2.0;
    let beats = h.beat_times(4.0, 36.0).len() as f32;
    assert!(beats < strokes * 0.6, "{beats} beats in {strokes} steps");
    h.assert_follows(100.0, 0.5, 4.0, 36.0, "tresillo");
}

/// Slow music with busy hats is slow.
#[test]
fn half_time_is_not_doubled() {
    for bpm in [66.0, 74.0, 82.0] {
        let mut s = Sound::new(CD, 40.0);
        play(&mut s, &ROCK, bpm, 0.5, 40.0, 0.004);
        let h = hear(&s);
        h.assert_follows(bpm, 0.5, 5.0, 36.0, &format!("{bpm} with eighths"));
    }
    // The backbeat once a bar: still no reason to count twice as fast.
    let p = Pattern { kick: "x.......", snare: "....x...", hat: "x.x.x.x." };
    let mut s = Sound::new(CD, 40.0);
    play(&mut s, &p, 140.0, 0.5, 40.0, 0.0);
    let bpm = hear(&s).bpm(5.0, 36.0);
    assert!((bpm - 140.0).abs() < 2.0 || (bpm - 70.0).abs() < 1.0, "{bpm}");
}

#[test]
fn follows_a_new_tempo() {
    let mut s = Sound::new(CD, 50.0);
    play(&mut s, &ROCK, 96.0, 0.5, 25.0, 0.0);
    play(&mut s, &ROCK, 128.0, 25.5, 50.0, 0.0);
    let h = hear(&s);
    h.assert_follows(96.0, 0.5, 4.0, 22.0, "before");
    h.assert_follows(128.0, 25.5, 30.0, 46.0, "after");
}

/// A band speeding up by a quarter over half a minute is followed all along.
#[test]
fn follows_a_drifting_tempo() {
    let mut s = Sound::new(CD, 40.0);
    let (mut t, mut n) = (0.5, 0);
    while t < 40.0 {
        s.kick(t, 0.7);
        if n % 2 == 1 {
            s.snare(t, 0.45);
        }
        n += 1;
        t += 60.0 / (96.0 + 24.0 * t / 40.0);
    }
    let h = hear(&s);
    assert!(h.locked(4.0, 36.0) > 0.95, "locked {:.2}", h.locked(4.0, 36.0));
    for at in [8.0, 20.0, 32.0] {
        let (bpm, real) = (h.bpm(at - 1.0, at + 1.0), 96.0 + 24.0 * at / 40.0);
        assert!((bpm - real).abs() < 3.0, "{bpm:.1} at {at} s instead of {real:.1}");
    }
}

/// Two beats without a stroke don't end a rhythm.
#[test]
fn a_break_is_bridged() {
    let mut s = Sound::new(CD, 30.0);
    play(&mut s, &ROCK, 120.0, 0.5, 14.5, 0.0);
    play(&mut s, &ROCK, 120.0, 15.5, 30.0, 0.0);
    hear(&s).assert_follows(120.0, 0.5, 4.0, 26.0, "break");
}

/// A kick a long way under a loud pad.
#[test]
fn finds_a_quiet_beat_under_a_pad() {
    let mut s = ambient(40.0);
    let mut t = 0.5;
    while t < 40.0 {
        s.kick(t, 0.12);
        s.hat(t + 0.25, 0.05);
        t += 0.5;
    }
    let h = hear(&s);
    assert!(h.locked(5.0, 36.0) > 0.8, "locked {:.2}", h.locked(5.0, 36.0));
    assert!((h.bpm(5.0, 36.0) - 120.0).abs() < 1.5, "{}", h.bpm(5.0, 36.0));
}

// ---- beginnings and ends ----

#[test]
fn a_beat_that_stops_is_let_go() {
    let mut s = ambient(60.0);
    play(&mut s, &ROCK, 112.0, 0.5, 28.0, 0.0);
    let h = hear(&s);
    h.assert_follows(112.0, 0.5, 4.0, 26.0, "with drums");
    // The last stroke is at 27.8 s. A bar later at most, it is over.
    h.assert_beatless(31.0, 60.0, "after them");
    let sure = |t: f32| h.beats[h.span(t, t + 0.1)][0].confidence;
    assert!(sure(20.0) > 0.7 && sure(33.0) < 0.1, "{} then {}", sure(20.0), sure(33.0));
    assert!(h.impacts(29.0, 60.0).is_empty());
}

#[test]
fn a_beat_that_starts_late_is_found() {
    let mut s = ambient(50.0);
    play(&mut s, &ROCK, 112.0, 25.0, 50.0, 0.0);
    let h = hear(&s);
    h.assert_beatless(0.0, 23.5, "before the drums");
    h.assert_follows(112.0, 25.0, 28.0, 46.0, "with drums");
}

/// Every track is analysed from nothing, so a beat can't cross over.
#[test]
fn the_next_track_starts_afresh() {
    let first = hear(&metronome(CD, 120.0, 20.0));
    assert!(first.beats.last().is_some_and(|b| b.bpm > 0.0 || b.confidence >= 0.0));
    hear(&ambient(20.0)).assert_beatless(0.0, 20.0, "next track");
    let mut s = Sound::new(CD, 24.0);
    play(&mut s, &ROCK, 87.0, 1.1, 24.0, 0.0);
    hear(&s).assert_follows(87.0, 1.1, 5.0, 20.0, "one after that");
}

/// Wherever playback jumps to, the beats are where the music has them.
#[test]
fn a_seek_finds_the_phase_again() {
    let mut s = Sound::new(CD, 50.0);
    play(&mut s, &ROCK, 109.0, 0.5, 50.0, 0.0);
    for from in [7.13, 19.4, 26.77] {
        let h = hear_from(&s, from);
        h.assert_follows(109.0, 0.5 - from, 4.0, 18.0, &format!("from {from} s"));
    }
}

// ---- strokes ----

#[test]
fn strokes_land_in_their_own_bands() {
    let mut s = Sound::new(CD, 12.0);
    for i in 0..5 {
        s.kick(1.0 + 2.0 * i as f32, 0.7);
        s.hat(2.0 + 2.0 * i as f32, 0.3);
    }
    let h = hear(&s);
    let near = |v: &[(f32, f32)], t: f32| v.iter().any(|e| (e.0 - t).abs() < NEAR);
    let (bass, treble) = (h.hits(0, 0.0, 12.0), h.hits(2, 0.0, 12.0));
    for i in 0..5 {
        let (kick, hat) = (1.0 + 2.0 * i as f32, 2.0 + 2.0 * i as f32);
        assert!(near(&bass, kick), "kick at {kick}: {bass:?}");
        assert!(!near(&bass, hat), "hat at {hat} in the bass: {bass:?}");
        assert!(near(&treble, hat), "hat at {hat}: {treble:?}");
    }
    // The hats show in the top onset bands and not in the lowest.
    let at = h.span(2.0 - h.lead - 0.03, 2.0 - h.lead + 0.03);
    assert!(h.frames[at.clone()].iter().any(|f| f.onsets[6] > 60 || f.onsets[7] > 60));
    assert!(h.frames[at].iter().all(|f| f.onsets[0] == 0 && f.onsets[1] == 0));
}

/// One blow out of the quiet is one impact, and no rhythm.
#[test]
fn a_single_blow_is_one_impact() {
    let mut s = ambient(30.0);
    s.kick(15.0, 0.9);
    s.snare(15.0, 0.5);
    let h = hear(&s);
    let all = h.impacts(0.0, 30.0);
    assert_eq!(all.len(), 1, "{all:?}");
    assert!((all[0].0 - 15.0).abs() < NEAR && all[0].1 > 0.6, "{all:?}");
    h.assert_beatless(0.0, 30.0, "one blow");
}

/// A drum machine's thousandth kick shakes nothing any more; the crash that
/// goes far beyond it does.
#[test]
fn steady_kicks_wear_off_as_impacts() {
    let mut s = Sound::new(CD, 24.0);
    s.pad(0.0, 24.0, 0.5, &[110.0, 165.0, 220.0], 0.12);
    play(&mut s, &ROCK, 120.0, 0.5, 24.0, 0.0);
    // Three times a kick's level.
    s.kick(16.5, 1.6);
    s.snare(16.5, 1.5);
    let h = hear(&s);
    let steady = h.impacts(6.0, 16.0);
    assert!(steady.iter().all(|e| e.1 < 0.45), "{steady:?}");
    let crash = h.impacts(16.4, 16.6);
    assert!(crash.iter().any(|e| e.1 > 0.6), "{crash:?} after {steady:?}");
}

/// A clap that trails its kick by a hair belongs to the same blow, and gets
/// no say of its own: the ear is as used to it as to the kick. So it goes
/// for a stroke a second and for one a bar.
#[test]
fn a_blow_in_two_parts_wears_off_as_one() {
    for (every, trail) in [(1.0, 0.03), (1.0, 0.05), (2.0, 0.04), (0.5, 0.04)] {
        let mut s = Sound::new(CD, 40.0);
        s.pad(0.0, 40.0, 0.5, &[110.0, 165.0, 220.0], 0.12);
        let mut at = 0.5;
        while at < 40.0 {
            s.kick(at, 0.4);
            s.snare(at + trail, 0.7);
            at += every;
        }
        let h = hear(&s);
        let first = h.impacts(0.0, 1.0);
        assert!(first.iter().any(|e| e.1 > 0.7), "every {every} s: {first:?}");
        let late = h.impacts(16.0, 40.0);
        assert!(late.iter().all(|e| e.1 < 0.5), "every {every} s, {trail} s behind: {late:?}");
    }
}
