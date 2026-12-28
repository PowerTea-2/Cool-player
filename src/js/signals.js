// What the visuals are told about the music, worked out from the engine's
// snapshots. It knows no page, no clock and no engine, so it runs the same in
// the app (audioState.js feeds it) and in the tests.
//
// Who decides what:
//
//   the engine  hears. Onsets, blows that stand out, the tempo, the beat and
//               how sure it is of them come from its analysis thread
//               (onset.rs, tempo.rs), lined up with what is being played.
//               Nothing here detects anything.
//   this file   eases what is continuous, turns every event into one that is
//               seen once and a pulse that dies away, and keeps the beat's
//               phase running between two snapshots.
//
// Two kinds of motion come out of it, and an effect should know which it uses:
//
//   musical      bands, spectrum, energy, swell, change, the hits and
//                bigHit. There with or without a beat.
//   on the beat  beatEvent, beatPulse, beatPhase, tempoBpm. Only while the
//                engine is following a beat (beatLocked), at rest otherwise.

const BANDS = 64;
const FLOOR_DB = -84;
const RANGE_DB = 46; // what the spectrum's 0..1 spans, below its loudest
export const WAVE_SAMPLES = 512;

// Events arrive as a level that jumps up and dies away, always falling
// between two of them, so one that has climbed by this much is new.
const RISE = 0.04;
const HIT_FADE = 0.14; // seconds
const ONSET_FADE = 0.12;
const BLOW_FADE = 0.22;
const BEAT_FADE = 0.2;
const LOST_FADE = 0.06; // of a beat's pulse once the beat is lost
// The snapshot's phase is as coarse as the engine's clock, a few hundredths
// of a beat. Nearer than this it is eased toward, further off it is taken.
const PHASE_SLACK = 0.12;

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const ease = (x, target, rate, dt) => x + (target - x) * (1 - Math.exp(-rate * dt));

// The waveform comes as bytes around 128 on a square-root law (beat.rs).
const EXPAND = Float32Array.from({ length: 256 }, (_, b) => {
  const v = (b - 128) / 127;
  return v * Math.abs(v);
});

/** How far what moves on the beat may go: 0 unless one is being followed, then by how sure of it the engine is. */
export const inTime = (audio) => (audio.beatLocked ? audio.beatConfidence : 0);

export function createSignals() {
  const audio = {
    connected: false,
    playing: false,
    position: 0,
    duration: 0,
    bands: [0, 0, 0], // smoothed bass/mid/treble 0..1
    rawBands: [0, 0, 0],
    hitPulse: [0, 0, 0], // decaying per-band hit pulse 0..1
    hitEvents: [0, 0, 0], // strength of a hit that started THIS frame, else 0
    onsetPulse: new Float32Array(8),
    onsetEvents: new Float32Array(8), // the same as hitEvents, for the eight onset bands
    bigHit: 0, // decaying pulse of a blow that stands out of the music around it
    bigHitEvent: 0, // how much of one arrived THIS frame, else 0
    // The beat, all zero unless one is being followed. The tempo alone moves
    // nothing: it is there to be read, and to carry the phase.
    beatLocked: false,
    beatConfidence: 0, // 0..1, how sure the engine is; below the lock it's still telling
    tempoBpm: 0,
    beatPhase: 0, // 0..1 within the current beat, 0 being the beat itself
    beatEvent: 0, // strength of a beat that fell THIS frame, else 0
    beatPulse: 0, // decaying pulse of the beats 0..1
    spectrumDb: new Float32Array(BANDS), // raw dBFS per band
    spectrum: new Float32Array(BANDS), // auto-ranged 0..1 for visuals
    peak: [0, 0],
    rms: [0, 0],
    correlation: 1,
    momentaryLufs: -Infinity,
    shortTermLufs: -Infinity,
    energy: 0, // fast overall energy 0..1
    swell: 0, // the same as a slow breath: a second to rise, two or three to settle
    change: 0, // how much the sound is changing 0..1, onsets or not
    trend: 0, // slow loudness trend 0..1
    balance: 0.5, // treble share of bass+treble, smoothed
    temperament: 0, // 0 calm .. 1 intense
    ipcMs: 0,
    ipcHz: 0,
    displayHz: 0, // measured monitor refresh, 0 until known
    // The stereo waveform under the playhead, -1..1. The engine sends it only
    // while someone wants it; whoever draws it keeps setting waveWanted.
    waveWanted: false,
    // Nothing that moves with the sound is on screen, so ten looks a second do.
    unwatched: false,
    waveL: new Float32Array(WAVE_SAMPLES),
    waveR: new Float32Array(WAVE_SAMPLES),
    waveSecs: WAVE_SAMPLES / 22050, // time it spans
  };

  const prevHits = [0, 0, 0];
  const prevOnsets = new Float32Array(8);
  let prevBlow = 0;
  let prevBeat = 0;
  let refDb = -30; // auto-range reference (slow peak tracker) for the spectrum
  let pace = 0.3; // the tempo's say in the temperament; 0.3 speaks for neither

  function takeEvents(f, dt) {
    for (let i = 0; i < 3; i++) {
      const h = f.hits[i] || 0;
      audio.hitEvents[i] = h > prevHits[i] + RISE ? h : 0;
      prevHits[i] = h;
      audio.hitPulse[i] = Math.max(audio.hitPulse[i] * Math.exp(-dt / HIT_FADE), audio.hitEvents[i]);
    }
    for (let i = 0; i < 8; i++) {
      const o = (f.onsets[i] || 0) / 255;
      audio.onsetEvents[i] = o > prevOnsets[i] + RISE ? o : 0;
      prevOnsets[i] = o;
      audio.onsetPulse[i] = Math.max(audio.onsetPulse[i] * Math.exp(-dt / ONSET_FADE), audio.onsetEvents[i]);
    }
    // The engine may first give a blow as smaller than it turns out to be, so
    // the event is what has been added to it: two of them make one blow.
    const blow = f.impact || 0;
    audio.bigHitEvent = blow > prevBlow + RISE ? blow - prevBlow : 0;
    prevBlow = blow;
    audio.bigHit = Math.max(audio.bigHit * Math.exp(-dt / BLOW_FADE), blow);
  }

  function loseBeat() {
    audio.beatLocked = false;
    audio.tempoBpm = 0;
    audio.beatPhase = 0;
    audio.beatEvent = 0;
    prevBeat = 0;
  }

  function takeBeat(f) {
    audio.beatConfidence = (f.playing && f.beat_confidence) || 0;
    if (!f.playing || !f.beat_locked || !(f.tempo_bpm > 0)) return loseBeat();
    const off = f.beat_phase - audio.beatPhase;
    const near = off - Math.round(off); // the short way round
    const known = audio.beatLocked && Math.abs(near) < PHASE_SLACK;
    audio.beatPhase = known ? (audio.beatPhase + near * 0.3 + 1) % 1 : f.beat_phase;
    audio.beatLocked = true;
    audio.tempoBpm = f.tempo_bpm;
    const beat = f.beat || 0;
    audio.beatEvent = beat > prevBeat + RISE ? beat : 0;
    prevBeat = beat;
    audio.beatPulse = Math.max(audio.beatPulse, audio.beatEvent);
  }

  // Spectrum: dBFS, then auto-ranged against a slow peak reference so
  // quiet masters still fill the ring and loud ones don't pin it.
  function takeSpectrum(f, dt) {
    let loudest = FLOOR_DB;
    for (let i = 0; i < BANDS; i++) {
      const db = FLOOR_DB + ((f.spectrum[i] || 0) / 255) * -FLOOR_DB;
      audio.spectrumDb[i] = db;
      if (db > loudest) loudest = db;
    }
    if (f.playing) {
      refDb = loudest > refDb ? refDb + (loudest - refDb) * 0.3 : ease(refDb, loudest, 1 / 4, dt);
      refDb = Math.max(refDb, -60);
    }
    for (let i = 0; i < BANDS; i++) audio.spectrum[i] = clamp01((audio.spectrumDb[i] - (refDb - RANGE_DB)) / RANGE_DB);
  }

  function takeWave(f) {
    if (!f.wave) return;
    const bytes = atob(f.wave);
    if (bytes.length < WAVE_SAMPLES * 2) return;
    for (let i = 0; i < WAVE_SAMPLES; i++) {
      audio.waveL[i] = EXPAND[bytes.charCodeAt(i)];
      audio.waveR[i] = EXPAND[bytes.charCodeAt(WAVE_SAMPLES + i)];
    }
    if (f.wave_secs > 0) audio.waveSecs = f.wave_secs;
  }

  return {
    audio,

    /** Takes a snapshot, `dt` seconds after the last one. */
    ingest(f, dt) {
      audio.connected = true;
      audio.playing = f.playing;
      audio.position = f.position_secs;
      // The decoder only knows the length when the container declares it;
      // otherwise keep the tag-read length the library set on track start.
      if (f.duration_secs > 0) audio.duration = f.duration_secs;
      audio.peak = f.peak;
      audio.rms = f.rms;
      audio.correlation = f.correlation;
      audio.momentaryLufs = Number.isFinite(f.momentary_lufs) ? f.momentary_lufs : -Infinity;
      audio.shortTermLufs = Number.isFinite(f.short_term_lufs) ? f.short_term_lufs : -Infinity;

      // Bands: fast attack, slower release.
      for (let i = 0; i < 3; i++) {
        const target = f.bands[i] || 0;
        audio.rawBands[i] = target;
        audio.bands[i] = ease(audio.bands[i], target, target > audio.bands[i] ? 28 : 7, dt);
      }
      takeEvents(f, dt);
      takeBeat(f);
      takeSpectrum(f, dt);

      const change = (f.playing && f.change) || 0;
      audio.change = ease(audio.change, change, change > audio.change ? 7 : 1.6, dt);

      const loud = Number.isFinite(audio.shortTermLufs) ? (audio.shortTermLufs + 36) / 28 : 0;
      audio.trend = ease(audio.trend, clamp01(loud), 1 / 6, dt);
      audio.balance = ease(audio.balance, audio.bands[2] / (audio.bands[0] + audio.bands[2] + 1e-3), 1 / 4, dt);
      pace = ease(pace, audio.beatLocked ? clamp01((audio.tempoBpm - 70) / 110) : 0.3, 1 / 3, dt);
      const mood = f.playing ? Math.min(1, audio.trend * 0.5 + pace * 0.3 + audio.balance * 0.2) : 0;
      audio.temperament = ease(audio.temperament, mood, 1 / 5, dt);

      takeWave(f);

      const e = f.playing ? audio.bands[0] * 0.5 + audio.bands[1] * 0.3 + audio.bands[2] * 0.2 : 0;
      audio.energy = ease(audio.energy, e, 10, dt);
      audio.swell = ease(audio.swell, e, e > audio.swell ? 1.1 : 0.45, dt);
    },

    /** Moves on by a drawn frame, snapshot or not. */
    advance(dt) {
      if (audio.beatLocked) audio.beatPhase = (audio.beatPhase + (dt * audio.tempoBpm) / 60) % 1;
      audio.beatPulse *= Math.exp(-dt / (audio.beatLocked ? BEAT_FADE : LOST_FADE));
      if (audio.playing) return;
      for (let i = 0; i < 3; i++) audio.bands[i] *= Math.exp(-dt * 4);
      for (let i = 0; i < BANDS; i++) audio.spectrum[i] *= Math.exp(-dt * 5);
      audio.energy *= Math.exp(-dt * 4);
      audio.swell *= Math.exp(-dt * 1.2);
      if (audio.waveWanted) {
        const keep = Math.exp(-dt * 9);
        for (let i = 0; i < WAVE_SAMPLES; i++) {
          audio.waveL[i] *= keep;
          audio.waveR[i] *= keep;
        }
      }
    },

    /** Events are one-shot: this ends those of the frame before. */
    spend() {
      audio.hitEvents[0] = audio.hitEvents[1] = audio.hitEvents[2] = 0;
      audio.bigHitEvent = 0;
      audio.beatEvent = 0;
      audio.onsetEvents.fill(0);
    },

    /** The engine has stopped answering, so what it last said of the beat is stale. */
    disconnect() {
      audio.connected = false;
      audio.beatConfidence = 0;
      loseBeat();
    },
  };
}
