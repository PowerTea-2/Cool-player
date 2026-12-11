// Lyrics for the current track: fetched from the engine (which looks in a
// .lrc beside the file, the tags, then LRCLIB), and the timing math every
// reader shares: which line is being sung, and how far through it.

import { invoke } from "./bridge.js";
import { prefs, onPrefChange } from "./prefs.js";

export const lyrics = {
  /** "idle" (lyrics off or nothing playing), "loading", "ready", "none", "error" */
  status: "idle",
  track: null,
  /** { source, origin, synced, instrumental, lines: [{ time, text, words }] } */
  doc: null,
  searched: [],
  error: null,
  /** Bumped whenever doc or status changes, so readers can rebuild. */
  version: 0,
};

let pending = null;
let wanted = null;

function set(fields) {
  Object.assign(lyrics, fields);
  lyrics.version++;
}

/** Called for every track change; fetches only while lyrics are shown. */
export function lyricsForTrack(track) {
  wanted = track;
  if (!prefs.lyrics || !track) {
    set({ status: "idle", track, doc: null, searched: [], error: null });
    return;
  }
  if (lyrics.track?.path === track.path && (lyrics.status === "ready" || lyrics.status === "loading")) return;
  set({ status: "loading", track, doc: null, searched: [], error: null });
  const req = invoke("get_lyrics", {
    path: track.path,
    title: track.title || "",
    artist: track.artist || "",
    album: track.album || "",
    duration: track.duration_secs || 0,
    online: Boolean(prefs.lyricsOnline),
  });
  pending = req;
  req
    .then((r) => {
      if (pending !== req) return;
      const doc = r?.lyrics ?? null;
      const usable = doc && (doc.instrumental || doc.lines.some((l) => l.text));
      set({ status: usable ? "ready" : r?.error ? "error" : "none", doc: usable ? doc : null, searched: r?.searched ?? [], error: r?.error ?? null });
    })
    .catch((err) => {
      if (pending !== req) return;
      set({ status: "error", doc: null, error: String(err) });
    });
}

onPrefChange((k) => {
  if (k === "lyrics" || k === "lyricsOnline") {
    // Turning lookup on after a miss should try again.
    if (k === "lyricsOnline") lyrics.track = null;
    lyricsForTrack(wanted);
  }
});

/** Lyric clock: the playhead shifted by the user's timing offset. */
export function lyricTime(position) {
  return position - (Number(prefs.lyricsOffset) || 0);
}

/** Index of the line being sung at time t (synced docs), or -1 before the first. */
export function lineAt(doc, t) {
  const lines = doc?.lines;
  if (!lines?.length || !doc.synced) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  if (t < lines[0].time) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid].time <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * How far through line i the singer is, as a fractional character index
 * into its text. Word-timed lines follow their words; line-timed ones
 * sweep at a singing pace, finishing before the next line starts.
 */
export function charProgress(doc, i, t) {
  const line = doc.lines[i];
  const n = line.text.length;
  if (!n) return 0;
  const next = doc.lines[i + 1]?.time ?? line.time + 6;
  const words = line.words;
  if (words?.length) {
    let offset = 0;
    // Word texts concatenate to the line (before trimming); find each word's span.
    const lead = words[0].text.length - words[0].text.trimStart().length;
    offset = -lead;
    for (let k = 0; k < words.length; k++) {
      const w = words[k];
      const start = Math.max(0, offset);
      const end = Math.min(n, offset + w.text.length);
      const wEnd = words[k + 1]?.time ?? Math.min(next, w.time + Math.max(0.3, w.text.length * 0.09));
      if (t < w.time) return start;
      if (t < wEnd) return start + (end - start) * ((t - w.time) / Math.max(0.05, wEnd - w.time));
      offset += w.text.length;
    }
    return n;
  }
  const span = Math.min(Math.max(0.9, n * 0.075), Math.max(0.4, (next - line.time) * 0.92));
  const p = Math.max(0, Math.min(1, (t - line.time) / span));
  // Ease out slightly: phrases start quick and hold the last syllable.
  return n * (1 - Math.pow(1 - p, 1.35));
}

/** Pause before line i (or before the first line when i is -1), if long enough to show. */
export function gapAt(doc, i, t) {
  if (!doc?.synced || !doc.lines.length) return null;
  const MIN = 4.5;
  if (i < 0) {
    const end = doc.lines[0].time;
    return end - 0 >= MIN && t < end ? { start: 0, end } : null;
  }
  const line = doc.lines[i];
  if (line.text) return null;
  const end = doc.lines[i + 1]?.time;
  return end != null && end - line.time >= MIN ? { start: line.time, end } : null;
}
