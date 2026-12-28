// Synthetic engine for running the UI in a plain browser (no Tauri).
// Mirrors the shapes returned by the Rust commands closely enough to
// design against: a fake library, a 124 BPM groove driving the spectrum,
// onsets and meters, and a plausible diagnostics report.

import { isPhone } from "./phone.js";

const listeners = new Map();
const BPM = 124;
// ?mix=bass, vocal or percussion leans the groove one way, to see what each
// layer does with it. [kick, snare, hat, pad] Two have no beat for the engine
// to follow: "piano", an arpeggio with a melody over it, taken freely, and
// "ambient", chords that swell and change with a bell now and then.
const MIXES = { bass: [1.15, 0.25, 0.15, 0.35], vocal: [0.35, 0.3, 0.3, 1.5], percussion: [0.8, 1.15, 1.35, 0.15], piano: [0, 0, 0, 1], ambient: [0, 0, 0, 1.4] };
const MIX_NAME = new URLSearchParams(location.search).get("mix");
const MIX = MIXES[MIX_NAME] ?? [1, 1, 1, 1];

const ALBUMS = [
  ["Night Transit", "Halcyon Drift", ["#1d3557", "#e63946"]],
  ["Carbon Bloom", "Ostra", ["#2b2d42", "#8d99ae"]],
  ["Lowlight Sessions", "Mara Velde", ["#3a0ca3", "#4cc9f0"]],
  ["Field Recordings", "Aster & Kiln", ["#264653", "#e9c46a"]],
  ["Signal Fade", "Northbound", ["#14213d", "#fca311"]],
  ["Glass Hours", "Ivo Lenz", ["#22223b", "#c9ada7"]],
];
const TITLES = [
  "Afterimage", "Coldwater", "Static Bloom", "Meridian", "Slow Orbit", "Paper Moons",
  "Undertow", "Halflight", "Northern Line", "Vapour", "Small Hours", "Tessellate",
];

const root = "/home/listener/Music";
const tracks = [];
ALBUMS.forEach(([album, artist], a) => {
  const n = 4 + (a % 3);
  for (let i = 0; i < n; i++) {
    tracks.push({
      path: `${root}/${artist} - ${album}/${String(i + 1).padStart(2, "0")} ${TITLES[(a * 3 + i) % TITLES.length]}.flac`,
      title: TITLES[(a * 3 + i) % TITLES.length],
      artist,
      album,
      duration_secs: 180 + ((a * 37 + i * 53) % 140),
      has_art: a !== 3,
    });
  }
});
tracks.push({
  path: `${root}/demo-loose-single.mp3`,
  title: "Loose single",
  artist: "Unknown Artist",
  album: "Unknown Album",
  duration_secs: 204,
  has_art: false,
});

// ?library=5000 fills the list with that many more tracks, twelve to an
// album, to feel how it copes with a real collection.
const extra = Math.min(50000, Number(new URLSearchParams(location.search).get("library")) || 0);
for (let i = 0; i < extra; i++) {
  const a = Math.floor(i / 12);
  const [, artist] = ALBUMS[a % ALBUMS.length];
  const album = `${ALBUMS[a % ALBUMS.length][0]} vol. ${a + 2}`;
  const title = `${TITLES[i % TITLES.length]} ${a}`;
  tracks.push({
    path: `${root}/${artist} - ${album}/${String((i % 12) + 1).padStart(2, "0")} ${title}.flac`,
    title,
    artist,
    album,
    duration_secs: 150 + ((i * 53) % 200),
    has_art: a % 6 !== 3,
  });
}

const artCache = new Map();
function makeArt(albumIndex) {
  if (artCache.has(albumIndex)) return artCache.get(albumIndex);
  const [, , [c1, c2]] = ALBUMS[albumIndex];
  const c = document.createElement("canvas");
  c.width = c.height = 512;
  const g = c.getContext("2d");
  const grad = g.createLinearGradient(0, 0, 512, 512);
  grad.addColorStop(0, c1);
  grad.addColorStop(1, c2);
  g.fillStyle = grad;
  g.fillRect(0, 0, 512, 512);
  g.globalAlpha = 0.35;
  for (let i = 0; i < 9; i++) {
    g.beginPath();
    g.arc(256 + Math.sin(i * 1.7 + albumIndex) * 140, 256 + Math.cos(i * 2.3) * 140, 30 + i * 14, 0, Math.PI * 2);
    g.strokeStyle = i % 2 ? "#ffffff" : "#000000";
    g.lineWidth = 3 + i;
    g.stroke();
  }
  g.globalAlpha = 1;
  g.fillStyle = "rgba(255,255,255,.85)";
  g.font = "600 34px sans-serif";
  g.fillText(ALBUMS[albumIndex][0], 36, 470);
  const uri = c.toDataURL("image/jpeg", 0.85);
  artCache.set(albumIndex, uri);
  return uri;
}

let current = null;
let startedAt = 0;
let pausedAt = 0;
let playing = false;
let volume = 1;
let outputDevice = null;
let exclusive = false;

let jog = null; // the track under a hand: { rate, from, at }

function position() {
  if (!current) return 0;
  if (jog) return Math.max(0, Math.min(current.duration_secs - 0.01, jog.from + (jog.rate * (performance.now() - jog.at)) / 1000));
  return (playing ? performance.now() - startedAt : pausedAt) / 1000;
}

function emit(event, payload) {
  for (const h of listeners.get(event) || []) h({ payload });
}

// --- synthetic groove -----------------------------------------------------

const beat = 60 / BPM;
const env = (t, decay) => (t >= 0 ? Math.exp(-t / decay) : 0);
let lastHitBeat = [-1, -1, -1];
// What the engine says of music it finds no beat in.
const NO_BEAT = { tempo_bpm: 0, beat_confidence: 0.06, beat_phase: 0, beat_locked: false, beat: 0 };

// Each note: where it lies in the spectrum's 64 bins, seconds into the
// phrase, how hard. The phrase is eight seconds long.
const PIANO = [];
[[14, 20, 25, 30], [12, 19, 24, 29], [15, 21, 26, 31], [13, 20, 24, 28]].forEach((chord, bar) => {
  for (let i = 0; i < 8; i++) PIANO.push([chord[[0, 1, 2, 3, 2, 1, 2, 3][i]], bar * 2 + i * 0.25, i ? 0.5 : 0.75]);
  PIANO.push([[36, 38, 41, 39][bar], bar * 2 + 0.02, 0.9], [[40, 36, 43, 34][bar], bar * 2 + 1.27, 0.7]);
});
let lastPiano = 0;
function piano(t) {
  const at = t % 8;
  const spectrum = new Array(64);
  const onsets = new Array(8).fill(0);
  let level = 0;
  for (let i = 0; i < 64; i++) spectrum[i] = 26 - i * 0.2;
  for (const [bin, start, force] of PIANO) {
    const age = (at - start + 8) % 8;
    const e = force * env(age, bin > 32 ? 0.9 : 0.55);
    level += e * 0.12;
    if (e < 0.02) continue;
    // The note and two of its overtones.
    for (const [up, much] of [[0, 1], [8, 0.55], [13, 0.35]]) {
      for (let i = Math.max(0, bin + up - 3); i < Math.min(64, bin + up + 4); i++) spectrum[i] += e * much * 190 * Math.exp(-((i - bin - up) ** 2) / 1.6);
    }
    if (age < 0.05 && Math.abs(t - lastPiano) > 0.06) onsets[Math.floor(bin / 8)] = Math.round(force * 200);
  }
  if (onsets.some(Boolean)) lastPiano = t;
  const lows = Math.max(...spectrum.slice(0, 16)) / 255;
  return {
    ...NO_BEAT,
    bands: [Math.min(1, lows * 0.5), Math.min(1, 0.15 + level), Math.min(1, level * 0.4)],
    hits: [0, onsets[4] || onsets[5] ? 0.4 : 0, 0],
    impact: 0,
    change: 0.3,
    spectrum: spectrum.map((x) => Math.min(255, Math.round(x))),
    onsets,
    peak: [level, level * 0.95],
    rms: [level * 0.4, level * 0.38],
    correlation: 0.6,
    momentary_lufs: -22 + level * 6,
    short_term_lufs: -20,
  };
}

let lastBell = -1;
function ambient(t) {
  const slow = (rate, at) => 0.5 + 0.5 * Math.sin(t * rate + at);
  const swell = 0.35 + 0.65 * slow(0.42, -1.2);
  const spectrum = new Array(64);
  for (let i = 0; i < 64; i++) {
    let v = 20;
    // Three chords' worth of notes, each coming and going in its own time.
    for (const [bin, rate, at] of [[9, 0.21, 0], [15, 0.33, 2], [22, 0.27, 4], [29, 0.39, 1], [37, 0.31, 3], [46, 0.23, 5]]) {
      v += swell * slow(rate, at) * (190 - bin * 1.6) * Math.exp(-((i - bin) ** 2) / 14);
    }
    spectrum[i] = Math.min(255, Math.round(v));
  }
  const bell = Math.floor(t / 6.7);
  const rings = t % 6.7 < 0.06 && bell !== lastBell;
  if (rings) lastBell = bell;
  const level = 0.1 + 0.16 * swell;
  return {
    ...NO_BEAT,
    bands: [0.2 + 0.6 * swell * slow(0.21, 0), 0.25 + 0.6 * swell * slow(0.31, 3), 0.1 + 0.35 * swell * slow(0.23, 5)],
    hits: [0, 0, rings ? 0.35 : 0],
    impact: 0,
    change: 0.12 + 0.3 * slow(0.42, 0.4),
    spectrum,
    onsets: new Array(8).fill(0).map((_, i) => (rings && i === 6 ? 90 : 0)),
    peak: [level * 1.4, level * 1.3],
    rms: [level * 0.6, level * 0.57],
    correlation: 0.3 + 0.2 * slow(0.17, 0),
    momentary_lufs: -26 + 8 * swell,
    short_term_lufs: -23,
  };
}

function synth(t) {
  if (MIX_NAME === "piano") return piano(t);
  if (MIX_NAME === "ambient") return ambient(t);
  const b = t / beat;
  const inBeat = (b % 1) * beat;
  const inHalf = ((b * 2) % 1) * (beat / 2);
  const bar = Math.floor(b / 4);
  const drop = bar % 8 >= 4; // louder section every other 4 bars
  const kick = env(inBeat, 0.09) * (drop ? 1 : 0.75) * MIX[0];
  const snare = Math.floor(b) % 2 === 1 ? env(inBeat, 0.12) * MIX[1] : 0;
  const hat = env(inHalf, 0.035) * (0.6 + 0.4 * Math.sin(b * 3.1)) * MIX[2];
  const pad = (0.5 + 0.25 * Math.sin(t * 0.4)) * MIX[3];

  const spectrum = new Array(64);
  for (let i = 0; i < 64; i++) {
    const f = i / 63;
    let db = -58 + 14 * Math.sin(f * 7 + t * 0.6) * 0.4 - f * 18; // tilted noise floor
    db += pad * 20 * Math.exp(-((f - 0.45) ** 2) / 0.02);
    db += kick * 44 * Math.exp(-((f - 0.06) ** 2) / 0.006);
    db += snare * 34 * Math.exp(-((f - 0.55) ** 2) / 0.03);
    db += hat * 30 * Math.exp(-((f - 0.86) ** 2) / 0.012);
    db += (drop ? 6 : 0) + (Math.random() - 0.5) * 3;
    spectrum[i] = Math.max(0, Math.min(255, Math.round(((db + 84) / 84) * 255)));
  }

  const hits = [0, 0, 0];
  const onsets = new Array(8).fill(0);
  const hb = Math.floor(b * 2);
  let impact = 0;
  let struck = 0;
  if (inBeat < 0.06 && lastHitBeat[0] !== Math.floor(b)) {
    lastHitBeat[0] = Math.floor(b);
    hits[0] = drop ? 0.85 : 0.5;
    onsets[0] = onsets[1] = Math.round(hits[0] * 255);
    // The louder part opens with a blow. After it a kick is only a kick.
    impact = b % 32 >= 16 && b % 32 < 17 ? 0.95 : 0.2 * hits[0];
    struck = Math.floor(b) % 4 === 0 ? 1 : 0.75;
  }
  if (snare > 0.6 && lastHitBeat[1] !== Math.floor(b)) {
    lastHitBeat[1] = Math.floor(b);
    hits[1] = 0.6;
    onsets[3] = onsets[4] = 150;
  }
  if (inHalf < 0.03 && lastHitBeat[2] !== hb) {
    lastHitBeat[2] = hb;
    hits[2] = 0.45;
    onsets[6] = onsets[7] = 120;
  }

  const lvl = 0.18 + kick * 0.5 + snare * 0.2;
  return {
    bands: [Math.min(1, kick + 0.15), Math.min(1, 0.3 + snare * 0.6 + pad * 0.2), Math.min(1, 0.2 + hat * 0.7)],
    hits,
    impact,
    change: 0.35,
    tempo_bpm: BPM,
    beat_confidence: 0.93,
    beat_phase: b % 1,
    beat_locked: true,
    beat: struck,
    spectrum,
    onsets,
    peak: [Math.min(1, lvl * 1.9), Math.min(1, lvl * 1.8)],
    rms: [lvl * 0.55, lvl * 0.52],
    correlation: 0.72 + 0.2 * Math.sin(t * 0.3),
    momentary_lufs: -11 + kick * 3 + (drop ? 0 : -4),
    short_term_lufs: drop ? -10.5 : -14.2,
  };
}

/**
 * The groove as sound, in the engine's encoding: a 52 Hz kick in the middle,
 * a chord whose notes sit apart in the stereo image, noise for the snare and
 * the hat, hat to one side.
 */
const WAVE_SECS = 1024 / 44100;
const noise = (n) => ((Math.sin(n * 127.1) * 43758.5453) % 1);
function wave(t, { bands }, held) {
  const out = new Uint8Array(1024);
  const [k, s, h] = [Math.max(0, bands[0] - 0.15), held[1], held[2]];
  const p = 0.16 * MIX[3];
  for (let i = 0; i < 512; i++) {
    const at = t - WAVE_SECS + (i / 512) * WAVE_SECS;
    const w = Math.PI * 2 * at;
    const kick = Math.sin(w * 52) * k * 0.5;
    const snare = noise(Math.floor(at * 22050)) * s * 0.2 + Math.sin(w * 185) * s * 0.12;
    const hat = noise(Math.floor(at * 22050) + 0.37) * h * 0.16;
    const l = kick + snare + hat * 0.6 + p * (Math.sin(w * 220) + 0.6 * Math.sin(w * 330 + 0.6) + 0.3 * Math.sin(w * 880));
    const r = kick + snare + hat + p * (Math.sin(w * 220 + 1.1) + 0.6 * Math.sin(w * 440 + 0.3) + 0.3 * Math.sin(w * 660));
    for (const [v, o] of [[l, 0], [r, 512]]) {
      const x = Math.max(-1, Math.min(1, v));
      out[o + i] = Math.round(128 + Math.sign(x) * Math.sqrt(Math.abs(x)) * 127);
    }
  }
  return btoa(String.fromCharCode(...out));
}

// --- events fade over 70 ms, as the engine's do (EVENT_HOLD_SECS) -----------
let held = { hits: [0, 0, 0], onsets: new Array(8).fill(0), impact: 0, beat: 0, t: 0 };

function frame({ wave: wanted } = {}) {
  const t = position();
  const dur = current ? current.duration_secs : 0;
  if (!current || (!playing && !jog)) {
    return {
      ...NO_BEAT,
      playing: false,
      position_secs: t,
      duration_secs: dur,
      bands: [0, 0, 0],
      hits: [0, 0, 0],
      impact: 0,
      change: 0,
      beat_confidence: 0,
      spectrum: new Array(64).fill(0),
      onsets: new Array(8).fill(0),
      peak: [0, 0],
      rms: [0, 0],
      correlation: 1,
      momentary_lufs: -Infinity,
      short_term_lufs: -Infinity,
    };
  }
  if (t >= dur) {
    const i = tracks.indexOf(current);
    const next = tracks[(i + 1) % tracks.length];
    load(next.path);
    emit("track-changed", next.path);
  }
  const s = synth(t);
  const dt = Math.abs(t - held.t);
  held.t = t;
  const decay = Math.max(0, 1 - dt / 0.07);
  held.hits = held.hits.map((h, i) => Math.max(h * decay, s.hits[i]));
  held.onsets = held.onsets.map((h, i) => Math.max(Math.round(h * decay), s.onsets[i]));
  held.impact = Math.max(held.impact * decay, s.impact);
  held.beat = Math.max(held.beat * decay, s.beat);
  return {
    playing: true,
    position_secs: t,
    duration_secs: dur,
    ...s,
    hits: held.hits,
    onsets: held.onsets,
    impact: held.impact,
    beat: held.beat,
    wave: wanted ? wave(t, s, held.hits) : "",
    wave_secs: WAVE_SECS,
  };
}

function load(path) {
  current = tracks.find((t) => t.path === path) || null;
  startedAt = performance.now();
  playing = true;
}

function diagnostics() {
  const t = position();
  const hiRes = current && /Lowlight|Glass/.test(current.album);
  const rate = hiRes ? 96000 : 44100;
  const bits = hiRes ? 24 : 16;
  const mp3 = Boolean(current?.path.endsWith(".mp3"));
  const kbps = mp3 ? 320 : (rate * bits * 2 * 0.58) / 1000;
  const truncated = false; // both outputs carry more than 16 bits here
  return {
    state: !current ? "idle" : playing ? "playing" : "paused",
    error: null,
    volume,
    source: current && {
      path: current.path,
      file_name: current.path.split("/").pop(),
      container: mp3 ? "MP3" : "FLAC",
      codec: mp3 ? "mp3" : "flac",
      codec_long: mp3 ? "MPEG Audio Layer 3" : "Free Lossless Audio Codec",
      sample_rate: rate,
      channels: 2,
      declared_sample_rate: null,
      float: false,
      bits_per_sample: mp3 ? null : bits,
      total_frames: Math.round(current.duration_secs * rate),
      duration_secs: current.duration_secs,
      file_size: Math.round((current.duration_secs * kbps * 1000) / 8),
      bitrate_kbps: kbps,
      bitrate_estimated: false,
      lossless: !mp3,
    },
    output: current && {
      host: isPhone ? "AAudio" : "ALSA",
      device: isPhone ? "Android output" : exclusive ? "hw:CARD=PCH,DEV=0" : outputDevice ?? "pipewire",
      sample_rate: rate,
      channels: 2,
      sample_format: exclusive ? "32-bit integer" : "32-bit float",
      bits: exclusive ? 32 : 24,
      integer: exclusive,
      tier: exclusive ? "exclusive" : "shared",
      tier_detail: exclusive ? "Exclusive: the card is this app's alone" : "Shared: through the system mixer",
      resampled_from: null,
    },
    engine: {
      ring_capacity_frames: rate * 5,
      ring_fill_frames: Math.round(rate * (4.6 + Math.random() * 0.3)),
      ring_seconds: 5,
      callback_frames: 1024,
      callback_ms: (1024 * 1000) / rate,
      callbacks: Math.round((t * rate) / 1024),
      underruns: 0,
      frames_rendered: Math.round(t * rate),
      decoded_frames: Math.round((t + 5) * rate),
      decode_realtime_factor: 212.4,
      decode_finished: false,
      decode_errors: 0,
      next_mode: "gapless",
      next_path: tracks[(tracks.indexOf(current) + 1) % tracks.length]?.path ?? null,
      gapless_handoffs: 0,
      tick_ms: 10,
    },
    loudness: {
      momentary_lufs: -11.8,
      short_term_lufs: -12.4,
      integrated_lufs: -12.9,
      loudness_range_lu: 6.3,
      max_momentary_lufs: -8.1,
      max_short_term_lufs: -9.7,
      sample_peak_dbfs: [-0.4, -0.6],
      true_peak_dbtp: [0.3, -0.2],
      plr_db: 13.2,
      clipped_samples: 0,
      measured_secs: t,
    },
    analysis: {
      fft_size: 2048,
      hop_size: 512,
      hop_ms: (512 * 1000) / rate,
      window: "Hann",
      spectrum_bands: 64,
      onset_bands: 8,
      spectrum_floor_db: -84,
      analyzed_secs: t + 5,
      analysis_lead_secs: 5,
      beat_lead_secs: 1.6,
    },
    resampler: null,
    truncated,
    // As /proc/asound shows it: the card the mixer is running, and how.
    hardware: current && playing ? [{ card: "HDA Intel PCH", device: "ALC1220 Analog", format: "S32_LE", rate: exclusive ? rate : 48000, channels: 2 }] : [],
    bit_perfect: Boolean(current) && exclusive && volume >= 1,
    verdict: !current ? "none" : volume < 1 ? "altered" : exclusive ? "bit_perfect" : "shared",
    output_choice: outputDevice,
    exclusive_requested: exclusive,
    exclusive_supported: true,
    exclusive_problem: null,
    path_notes: current
      ? [
          exclusive
            ? "Exclusive: hw:CARD=PCH,DEV=0 belongs to this app alone, no mixer in the path."
            : "Shared output: The engine hands the samples over untouched. The system mixer passes them through unchanged only when its rate matches the file's and its volume is at 100%, and it may mix in other apps. Turn on Exclusive mode under Output to take the card directly.",
          ...(volume < 1 ? [`Software volume at ${Math.round(volume * 100)}% scales every sample.`] : []),
        ]
      : ["Nothing is playing yet."],
  };
}

// --- lyrics ---------------------------------------------------------------
// Original filler verses timed to the 124 BPM groove (two bars a line),
// one word-timed line, and a long pause for the interlude marker.
const VERSES = [
  [5.0, "Static on the window, the city holding still"],
  [8.9, "I count the headlights climbing up the hill"],
  [12.8, "Every signal fading as the night comes in"],
  [16.6, "We were never quiet, we were only listening"],
  [20.5, ""],
  [28.3, "Hold on to the afterglow"],
  [32.2, "Let the low end carry you home"],
  [36.0, "Hold on, hold on, the colours run"],
  [39.9, "Into the morning, into the sun"],
  [43.8, ""],
  [51.6, "Paper moons are drifting where the river bends"],
  [55.5, "Every frequency a message that the evening sends"],
  [59.4, "Turn it up until the windows start to glow"],
  [63.2, "Hold on to the afterglow"],
];

function mockLyrics({ path }) {
  const t = tracks.find((x) => x.path === path);
  const searched = [".lrc file", "tags", "LRCLIB"];
  if (!t || t.album === "Unknown Album") return { lyrics: null, searched, error: null };
  const lines = VERSES.map(([time, text]) => ({ time, text, words: [] }));
  if (t.album === "Field Recordings") {
    return {
      lyrics: { source: "tags", origin: "VorbisComments", synced: false, instrumental: false, lines: lines.filter((l) => l.text).map((l) => ({ ...l, time: -1 })) },
      searched: searched.slice(0, 2),
      error: null,
    };
  }
  // Word timing on the first chorus line, as enhanced LRC would give.
  const chorus = lines[5];
  let at = chorus.time;
  chorus.words = chorus.text.split(/(?<= )/).map((w) => {
    const word = { time: at, text: w };
    at += 0.35 + w.trim().length * 0.07;
    return word;
  });
  return { lyrics: { source: "lrclib", origin: "lrclib.net", synced: true, instrumental: false, lines }, searched, error: null };
}

export async function invoke(cmd, args = {}) {
  switch (cmd) {
    case "default_music_dir":
      return root;
    case "pick_folder":
      return root;
    case "scan_folder":
      await new Promise((r) => setTimeout(r, 120));
      return tracks.map((t) => ({ ...t }));
    case "get_album_art": {
      const t = tracks.find((x) => x.path === args.path);
      if (!t || !t.has_art) return null;
      return makeArt(ALBUMS.findIndex(([album]) => t.album.startsWith(album)));
    }
    case "load_and_play":
      load(args.path);
      return null;
    case "music_library":
      if (!args.ask && new URLSearchParams(location.search).has("ask")) return null;
      await new Promise((r) => setTimeout(r, 120));
      return tracks.map((t) => ({ ...t }));
    case "now_playing":
      return current?.path ?? null;
    case "set_queue":
      return null;
    case "toggle_pause":
      if (!current) return null;
      if (playing) {
        pausedAt = performance.now() - startedAt;
        playing = false;
      } else {
        startedAt = performance.now() - pausedAt;
        playing = true;
      }
      return null;
    case "jog": {
      const t = position();
      jog = args.rate == null ? null : { rate: args.rate, from: t, at: performance.now() };
      if (playing) startedAt = performance.now() - t * 1000;
      else pausedAt = t * 1000;
      return null;
    }
    case "seek":
      if (playing) startedAt = performance.now() - args.seconds * 1000;
      else pausedAt = args.seconds * 1000;
      return null;
    case "set_volume":
      volume = args.volume;
      return null;
    case "get_frame":
      return frame(args);
    case "get_diagnostics":
      return diagnostics();
    case "set_exclusive":
      exclusive = Boolean(args.on);
      return null;
    case "platform_info":
      return { os: "browser", webview: "Browser preview", frame_pacing: "display", gpus: [] };
    case "set_output_device":
      outputDevice = args.name ?? null;
      return null;
    case "list_audio_devices":
      return ["default", "pipewire", "hw:CARD=PCH,DEV=0", "plughw:CARD=PCH,DEV=0", "hw:CARD=DAC,DEV=0"];
    case "get_lyrics":
      await new Promise((r) => setTimeout(r, 350));
      return mockLyrics(args);
    default: {
      const { discover } = await import("./mock-discover.js");
      const answer = await discover(cmd, args, emit, (track) => tracks.push(track));
      if (answer === undefined) throw new Error(`mock: unknown command ${cmd}`);
      return answer;
    }
  }
}

export async function listen(event, handler) {
  if (!listeners.has(event)) listeners.set(event, []);
  listeners.get(event).push(handler);
  return () => listeners.set(event, listeners.get(event).filter((h) => h !== handler));
}
