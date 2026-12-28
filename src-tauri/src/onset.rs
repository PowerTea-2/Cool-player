//! Onsets: the moments where something starts.
//!
//! Fed one hop at a time with the spectrum `beat.rs` has already computed.
//!
//! 1. Spectral flux. Each frequency bin is compared, on a log scale, with
//!    itself about 20 ms earlier, and only what rose counts. The comparison is
//!    with the loudest of three neighbouring bins, so a voice or a string
//!    that slides between them hasn't started anything. A band's flux is the
//!    mean over its bins, which makes a narrow band and a wide one
//!    comparable, and lets a new partial or two weigh little among hundreds.
//! 2. A band whose bins rise while its energy doesn't is a change of notes,
//!    not a stroke, and is held down.
//! 3. A peak counts as an onset when it stands clear of that band's own
//!    recent flux, is loud enough to matter, comes at least a moment after
//!    the last one, and is over quickly. Swells rise for hundreds of
//!    milliseconds and don't pass the last test.
//!
//! The last test needs to see a little of what follows, so a hop's answer
//! comes `delay()` hops after the hop itself. Nothing is late for it: the
//! analysis runs seconds ahead of what is being heard, and the answer is
//! stored with the hop it belongs to.
//!
//! What this can tell is that something started, how suddenly, how strongly
//! and in which part of the spectrum. It doesn't know what played it.

pub const ONSET_BANDS: usize = 8;

/// The earlier spectrum each hop is compared with.
const LAG_SECS: f32 = 0.022;
/// How far ahead and behind a peak has to have fallen away.
const FLANK_SECS: f32 = 0.058;
/// Around a peak, the part that still is the peak.
const NEAR_SECS: f32 = 0.024;
/// Bins quieter than this don't count, however much they rise. A full-scale
/// sine is 1.
const FLOOR_AMP: f32 = 3e-4;
/// Nor do bins this far below the loudest sound of the last seconds.
const FLOOR_BELOW_LOUD: f32 = 3e-3;
/// Shortest time between two onsets of one band.
const REFRACTORY_SECS: f32 = 0.07;
/// How fast the picture of a band's ordinary flux follows the music.
const FLOOR_SECS: f32 = 1.0;
/// How long the loudest moment is remembered, as a time constant.
const LOUD_SECS: f32 = 8.0;
/// The same for one band. Shorter, so a quiet verse is heard after a chorus.
const FULL_SECS: f32 = 1.0;
/// How long the ear stays used to a blow, as a time constant.
const WORN_SECS: f32 = 8.0;
/// How far back the sound a blow breaks into is taken from.
const BEFORE_SECS: f32 = 0.14;
/// Weaker blows are ordinary hits.
const IMPACT_LEAST: f32 = 0.2;
/// Hops of history per band. Covers both flanks at 192 kHz.
const HISTORY: usize = 64;

/// What one hop holds.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Onset {
    /// Strength of an onset peaking in this hop, 0..1, per log-spaced band.
    pub bands: [f32; ONSET_BANDS],
    /// The same for bass, mids and treble.
    pub hits: [f32; 3],
    /// A blow that stands out of the music around it, 0..1.
    pub impact: f32,
    /// How much the spectrum is changing, onset or not, 0..1.
    pub change: f32,
    /// How much of the spectrum has just jumped, for the beat tracker. Not
    /// judged against anything yet.
    pub novelty: f32,
}

/// Low bands count for more in `novelty`: what a rhythm stands on is
/// usually there.
const NOVELTY_WEIGHTS: [f32; ONSET_BANDS] = [1.8, 1.6, 1.0, 1.0, 0.9, 0.8, 0.7, 0.6];

/// One hop of one band.
#[derive(Clone, Copy, Default)]
struct Step {
    flux: f32,
    /// Energy: summed squares of the bins' amplitudes.
    energy: f32,
}

struct Band {
    lo: usize,
    hi: usize,
    steps: [Step; HISTORY],
    /// Ordinary flux, and how far it strays from that. Onsets hardly count
    /// toward either.
    mean: f32,
    stray: f32,
    /// Size of this band's onsets lately.
    usual: f32,
    /// The most energy it held in the last seconds.
    full: f32,
    /// Flux of the last onset, and hops since.
    last: f32,
    since: usize,
    /// The flux has dropped back since the last onset.
    armed: bool,
}

pub struct Onsets {
    lag: usize,
    look: usize,
    near: usize,
    refractory: usize,
    /// Hops before a hit that a blow is measured against.
    before: usize,
    keep_floor: f32,
    keep_loud: f32,
    keep_worn: f32,
    keep_full: f32,
    /// Bins analysed, and the amplitudes of the last `lag` hops.
    bins: usize,
    past: Vec<f32>,
    rise: Vec<f32>,
    hop: usize,
    /// The eight bands, then bass, mids and treble.
    bands: Vec<Band>,
    /// Energy of the whole spectrum, per hop.
    total: [f32; HISTORY],
    loud: f32,
    /// How used to blows the ear is, 0..1, and how loud those were.
    worn: f32,
    blows: f32,
    blow: Blow,
}

/// The latest blow. Bass and mids don't always peak in the same hop, so one
/// may come in parts; all are judged by what the ear knew before the first.
struct Blow {
    /// Hops since it began.
    since: usize,
    worn: f32,
    blows: f32,
    /// Its strongest part so far, and the impact given out for it.
    force: f32,
    impact: f32,
}

fn smoothstep(a: f32, b: f32, x: f32) -> f32 {
    let t = ((x - a) / (b - a)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn db(ratio: f32) -> f32 {
    10.0 * ratio.max(1e-12).log10()
}

impl Onsets {
    /// `ranges` are bins, first and one past the last.
    pub fn new(hop_secs: f32, bands: &[(usize, usize)], thirds: &[(usize, usize); 3]) -> Self {
        let hops = |secs: f32| (secs / hop_secs).round() as usize;
        let bins = bands.iter().chain(thirds).map(|r| r.1).max().unwrap_or(1) + 1;
        let lag = hops(LAG_SECS).clamp(1, 16);
        let look = hops(FLANK_SECS).clamp(3, HISTORY / 2 - 4);
        let near = hops(NEAR_SECS).clamp(1, look - 1);
        let band = |&(lo, hi): &(usize, usize)| Band {
            lo,
            hi: hi.max(lo + 1),
            steps: [Step::default(); HISTORY],
            mean: 0.02,
            stray: 0.03,
            usual: 1.0,
            full: 0.0,
            last: 0.0,
            since: usize::MAX / 2,
            armed: true,
        };
        Self {
            lag,
            look,
            near,
            refractory: hops(REFRACTORY_SECS).max(1),
            before: hops(BEFORE_SECS).clamp(near + 2, HISTORY - look - 2),
            keep_floor: (-hop_secs / FLOOR_SECS).exp(),
            keep_loud: (-hop_secs / LOUD_SECS).exp(),
            keep_worn: (-hop_secs / WORN_SECS).exp(),
            keep_full: (-hop_secs / FULL_SECS).exp(),
            bins,
            past: vec![0.0; bins * lag],
            rise: vec![0.0; bins],
            hop: 0,
            bands: bands.iter().chain(thirds).map(band).collect(),
            total: [0.0; HISTORY],
            loud: 0.0,
            worn: 0.0,
            blows: 0.0,
            blow: Blow { since: usize::MAX / 2, worn: 0.0, blows: 0.0, force: 0.0, impact: 0.0 },
        }
    }

    /// Hops between a spectrum going in and its answer coming out.
    pub fn delay(&self) -> usize {
        self.look
    }

    /// Takes the next hop's spectrum, as the amplitude of a sine in each bin,
    /// and answers for the hop `delay()` before it (nothing until then).
    pub fn push(&mut self, amp: impl Fn(usize) -> f32) -> Option<Onset> {
        let now = self.hop;
        let slot = (now % self.lag) * self.bins;
        let floor = FLOOR_AMP.max(self.loud.sqrt() * FLOOR_BELOW_LOUD);

        // The slot about to be written holds the spectrum from `lag` hops ago.
        let past = &mut self.past[slot..slot + self.bins];
        let mut total = 0.0;
        let mut before = past[0];
        for k in 0..self.bins {
            let a = amp(k);
            let here = past[k];
            let after = if k + 1 < self.bins { past[k + 1] } else { 0.0 };
            let was = before.max(here).max(after);
            self.rise[k] = if a > was { ((a + floor) / (was + floor)).ln() } else { 0.0 };
            total += a * a;
            before = here;
            past[k] = a;
        }
        // Before there is anything to compare with, nothing has risen.
        if now < self.lag {
            self.rise.fill(0.0);
        }
        self.total[now % HISTORY] = total;
        self.loud = (self.loud * self.keep_loud).max(total);

        for b in &mut self.bands {
            let n = (b.hi - b.lo) as f32;
            let energy: f32 = past[b.lo..b.hi].iter().map(|a| a * a).sum();
            let mean = self.rise[b.lo..b.hi].iter().sum::<f32>() / n;
            // A stroke adds energy; a change of notes mostly moves it.
            let was = b.steps[(now + HISTORY - self.lag) % HISTORY].energy;
            let quiet = n * floor * floor;
            let added = smoothstep(0.4, 3.0, db((energy + quiet) / (was + quiet)));
            // Two tones a hair apart cancel now and then, and coming back out
            // of nothing looks sudden. But it has yet to get anywhere.
            b.full = (b.full * self.keep_full).max(energy);
            let reached = smoothstep(-36.0, -22.0, db(energy / b.full.max(1e-12)));
            b.steps[now % HISTORY] = Step { flux: mean * (0.2 + 0.8 * added) * reached, energy };
        }

        self.hop += 1;
        (now >= self.look).then(|| self.answer(now - self.look))
    }

    /// Judges hop `at`, with `look` hops after it known.
    fn answer(&mut self, at: usize) -> Onset {
        let mut out = Onset::default();
        let loud = self.loud;
        let (look, near) = (self.look, self.near);
        for (i, b) in self.bands.iter_mut().enumerate() {
            let flux = |d: isize| {
                let h = at as isize + d;
                if h < 0 { 0.0 } else { b.steps[h as usize % HISTORY].flux }
            };
            let x = flux(0);
            if i < ONSET_BANDS {
                out.novelty += NOVELTY_WEIGHTS[i] * x.min(2.5).powf(0.6) / ONSET_BANDS as f32;
                out.change += x.min(1.0) / ONSET_BANDS as f32;
            }

            // Fewer bins average out less of a noise's own flicker.
            let least = 0.09 + 0.34 / ((b.hi - b.lo) as f32).sqrt();
            let bar = least + b.mean + 3.0 * b.stray;
            b.since = b.since.saturating_add(1);
            // Ready again once the last onset's flux has died down.
            b.armed |= x < 0.5 * b.last.min(2.0 * bar);

            let peak = (1..=near as isize).all(|d| x > flux(-d) && x >= flux(d));
            if peak && x > bar && b.armed && b.since > self.refractory {
                // Over quickly: well before it and well after it, the flux is
                // down. A swell's stays up.
                let far = look - near;
                let flank = |s: isize| (0..far as isize).map(|d| flux(s * (near as isize + 1 + d))).sum::<f32>() / far as f32;
                let sudden = x - b.mean > 1.8 * (flank(1).max(flank(-1)) - b.mean).max(0.0);
                let energy = (0..=near).map(|d| b.steps[(at + d) % HISTORY].energy).fold(0.0, f32::max);
                let audible = energy > (FLOOR_AMP * FLOOR_AMP) * 10.0 && db(energy / loud.max(1e-12)) > -50.0;
                if sudden && audible {
                    let strength = (0.12 + 0.88 * (x - 0.4 * bar) / (b.usual - 0.4 * bar).max(0.15)).clamp(0.1, 1.0);
                    b.usual += (x.clamp(0.4, 2.5) - b.usual) * 0.15;
                    b.last = x;
                    b.since = 0;
                    b.armed = false;
                    match i.checked_sub(ONSET_BANDS) {
                        None => out.bands[i] = strength,
                        Some(third) => out.hits[third] = strength,
                    }
                }
            }

            let usual = x.min(b.mean + 2.5 * b.stray + 0.02);
            let keep = self.keep_floor;
            b.mean = b.mean * keep + usual * (1.0 - keep);
            b.stray = b.stray * keep + (usual - b.mean).abs() * (1.0 - keep);
        }
        out.change = 1.0 - (-out.change / 0.16).exp();
        out.impact = self.impact(at, out.hits[0].max(out.hits[1] * 0.85));
        out
    }

    /// Whether a hit in hop `at` is a blow: how far the whole sound jumped,
    /// and how loud it got next to the loudest lately. The ear gets used to
    /// blows, so a steady drum is only one at first, until a stroke goes well
    /// beyond the others.
    fn impact(&mut self, at: usize, hit: f32) -> f32 {
        self.worn *= self.keep_worn;
        self.blow.since = self.blow.since.saturating_add(1);
        if hit <= 0.0 {
            return 0.0;
        }
        let total = |h: isize| if h < 0 { 0.0 } else { self.total[h as usize % HISTORY] };
        let at = at as isize;
        let (near, far) = (self.near as isize, self.before as isize);
        let after = (0..=near).map(|d| total(at + d)).fold(0.0, f32::max);
        let before = (near + 1..=far).map(|d| total(at - d)).sum::<f32>() / (far - near).max(1) as f32;
        let jump = smoothstep(2.0, 12.0, db((after + 1e-9) / (before + 1e-9)));
        let level = smoothstep(-14.0, -3.0, db(after / self.loud.max(1e-12))) * smoothstep(-55.0, -38.0, db(after));
        let force = hit * jump * level;
        if self.blow.since >= self.refractory {
            self.blow = Blow { since: 0, worn: self.worn, blows: self.blows, force: 0.0, impact: 0.0 };
        }
        let b = &mut self.blow;
        let beyond = smoothstep(2.0, 7.0, db(after / b.blows.max(1e-12)));
        if force > b.force {
            b.force = force;
            self.worn = b.worn + (1.0 - b.worn) * 0.5 * force;
            self.blows = b.blows + (after - b.blows) * (0.4 * force).max(beyond * force);
        }
        let stands_out = force * (1.0 - 0.9 * b.worn * (1.0 - beyond));
        if stands_out < IMPACT_LEAST || stands_out <= b.impact {
            return 0.0;
        }
        b.impact = stands_out;
        stands_out
    }
}
