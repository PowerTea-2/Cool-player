// Stand-ins for Discover in the browser preview (see mock.js). Everything
// here is invented. In the address, `?tools=none`, `noytdlp`, `noffmpeg` or
// `old` shows Import without its programs, and `?tools=busy` makes it slow.

const params = new URLSearchParams(location.search);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const calls = (window.mockCalls = []); // what was asked, for checks

const SOURCES = [
  { id: "youtube", name: "YouTube", nature: "Uploads by anyone, artists and labels among them" },
  { id: "apple", name: "Apple Music", nature: "Store catalogue: releases delivered by labels and distributors" },
  { id: "deezer", name: "Deezer", nature: "Streaming catalogue: releases delivered by labels and distributors" },
  { id: "archive", name: "Internet Archive", nature: "Community uploads: concerts, netlabels and old records" },
  { id: "musicbrainz", name: "MusicBrainz", nature: "Community database: details and links, nothing to listen to" },
];
const tag = (label, stated = false) => ({ label, stated });
const picture = (hue) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="hsl(${hue} 22% 22%)"/><circle cx="4" cy="4" r="2.4" fill="hsl(${hue} 30% 62%)"/></svg>`)}`;
const failed = new Set();

function hits(source, scope, words) {
  const name = words.replace(/\b\w/g, (c) => c.toUpperCase());
  const hit = (over, i) => ({ kind: "song", title: name, artist: "The Example Band", album: "Sample Pressing", artwork: picture(i * 47), duration_secs: 214 + i * 9, year: "2019", tags: [], note: null, url: `https://example.org/${source}/${i + 1}`, ...over });
  if (scope === "artists") return source === "archive" ? [] : [hit({ kind: "artist", artist: null, album: null, duration_secs: null, year: null, note: "Rock" }, 0)];
  if (scope === "albums") return ["", " (Live)", " (Remastered)"].map((x, i) => hit({ kind: "album", title: name + x, album: null, duration_secs: null, tags: x ? [tag(x.slice(2, 6) === "Live" ? "Live" : "Remaster")] : [] }, i));
  if (source === "youtube")
    return [
      hit({ kind: "video", title: `The Example Band - ${name} (Official Video)`, artist: null, uploader: "ExampleBandVEVO", album: null, year: null, tags: [tag("Official video")], note: "Verified channel" }, 0),
      hit({ kind: "video", album: null, year: null, tags: [tag("Official audio", true)] }, 1),
      hit({ kind: "video", title: `${name} (cover)`, artist: null, uploader: "Someone At Home", album: null, year: null, tags: [tag("Cover")] }, 2),
    ];
  if (source === "archive") return [hit({ kind: "recording", title: `${name} at the Town Hall`, album: null, duration_secs: null, tags: [tag("Live", true)], note: "Town Hall" }, 3)];
  if (source === "musicbrainz") return [hit({ artwork: null, year: null }, 0), hit({ artwork: null, duration_secs: null, album: null, tags: [tag("Live", true)], note: "live, 1994-02-08: Town Hall" }, 1)];
  return [
    hit({}, 0),
    hit({ kind: "video", tags: [tag("Music video", true)], album: null }, 1),
    hit({ title: `${name} (Live at the Town Hall)`, tags: [tag("Live")] }, 2),
    hit({ title: `${name} (Someone Else Remix)`, tags: [tag("Remix")] }, 3),
    hit({ title: `${name} (Cover)`, artist: "Another Example", tags: [tag("Cover")] }, 4),
    hit({ title: `${name} (Acoustic)`, tags: [tag("Acoustic")], artwork: "https://example.invalid/missing.jpg" }, 5),
    hit({ title: `${name} (Karaoke Version)`, artist: "Example Karaoke", tags: [tag("Karaoke")] }, 6),
  ];
}

const jobs = new Map();
let lastId = 0;
let looking = 0;

function tools() {
  const t = params.get("tools");
  return {
    supported: true,
    ytdlp: t === "none" || t === "noytdlp" ? null : { path: "/usr/bin/yt-dlp", version: t === "old" ? "2025.01.15" : "2026.12.12", age_days: t === "old" ? 400 : 10, old: t === "old", update: "pipx upgrade yt-dlp" },
    ffmpeg: t === "none" || t === "noffmpeg" ? null : { path: "/usr/bin/ffmpeg", version: "6.1.1", mp3: true },
    install_ytdlp: 'pipx install "yt-dlp[default]"',
    install_ffmpeg: "sudo apt install ffmpeg",
  };
}
const FORMATS = [
  { id: "251", container: "webm", codec: "opus", bitrate_kbps: 131.4, sample_rate: 48000, channels: 2, size: 3500000, size_estimated: false, note: "medium", language: null, lossless: false, in_video: false, targets: [{ target: "mp3", needs_ffmpeg: true }, { target: "flac", needs_ffmpeg: true }] },
  { id: "140", container: "m4a", codec: "aac", bitrate_kbps: 129.5, sample_rate: 44100, channels: 2, size: 3400000, size_estimated: true, note: null, language: null, lossless: false, in_video: false, targets: [{ target: "original", needs_ffmpeg: false }, { target: "mp3", needs_ffmpeg: true }, { target: "flac", needs_ffmpeg: true }] },
  { id: "x", container: "mp3", codec: null, bitrate_kbps: null, sample_rate: null, channels: null, size: null, size_estimated: true, note: null, language: null, lossless: null, in_video: false, targets: [{ target: "original", needs_ffmpeg: false }, { target: "mp3", needs_ffmpeg: true }, { target: "flac", needs_ffmpeg: true }] },
];

async function run(entry, emit, added) {
  const mine = (entry.run = (entry.run ?? 0) + 1);
  const slow = params.get("tools") === "busy" ? 8 : 1;
  const set = (over) => {
    if (entry.run !== mine) return false;
    Object.assign(entry.job, over);
    emit("import-job", { ...entry.job });
    return true;
  };
  await wait(60);
  if (/twice/.test(entry.request.url) && !entry.anyway) return set({ stage: "duplicate", twin: "/music/The Example Band - Song.mp3" });
  for (let k = 0; k <= 10; k++) {
    if (!set({ stage: "downloading", progress: k / 10, done_bytes: k * 340000, total_bytes: 3400000, speed: 1200000 })) return;
    await wait(60 * slow);
    if (k === 4 && /fail/.test(entry.request.url) && mine === 1) return set({ stage: "failed", progress: null, speed: null, problem: { message: "Couldn't reach the site. Check your connection.", detail: "timed out", retry: true } });
  }
  if (!set({ stage: "converting", progress: 0.5, speed: null })) return;
  await wait(120 * slow);
  if (!set({ stage: "adding", progress: null })) return;
  await wait(60);
  const { target } = entry.request;
  const made = {
    original: { container: "M4A", codec: "aac", sample_rate: 44100, bits_per_sample: null, bitrate_kbps: 129, size: 3400000, lossless: false },
    mp3: { container: "MP3", codec: "mp3", sample_rate: 48000, bits_per_sample: null, bitrate_kbps: 246, size: 6500000, lossless: false },
    flac: { container: "FLAC", codec: "flac", sample_rate: 48000, bits_per_sample: 24, bitrate_kbps: 1410, size: 37000000, lossless: true },
  }[target];
  const path = `${entry.request.folder}/${entry.job.artist} - ${entry.job.title}.${made.container.toLowerCase()}`;
  added({ path, title: entry.job.title, artist: entry.job.artist ?? "Unknown Artist", album: "Unknown Album", duration_secs: 214, has_art: false });
  set({ stage: "done", made: { ...made, path, channels: 2, bitrate_estimated: false, converted: target !== "original" } });
}

/** Answers a command of Discover's; undefined for any other. */
export async function discover(cmd, args, emit, added) {
  calls.push([cmd, args]);
  switch (cmd) {
    case "search_sources":
      return SOURCES;
    case "search_music": {
      await wait(200 + SOURCES.findIndex((s) => s.id === args.source) * 150);
      if (args.query === "nothing") return [];
      const key = args.source + args.query;
      if (args.source === "youtube" && !tools().ytdlp) throw { message: `YouTube is searched through yt-dlp, which isn't installed. To install it, run: ${tools().install_ytdlp}`, retry: true };
      if (args.source === "deezer" && /offline/.test(args.query) && !failed.has(key)) {
        failed.add(key);
        throw { message: "Couldn't reach it. Check your connection.", retry: true };
      }
      return hits(args.source, args.scope, args.query);
    }
    case "open_link":
      window.open(args.url, "_blank", "noopener");
      return null;
    case "copy_text":
      window.mockClipboard = args.text;
      return null;
    case "paste_text":
      return window.mockClipboard ?? "https://example.org/a-song";
    case "import_tools":
      await wait(120);
      return tools();
    case "import_inspect": {
      const mine = ++looking;
      await wait(params.get("tools") === "busy" ? 5000 : 500);
      if (mine !== looking) throw { message: "Cancelled.", retry: true };
      if (/private/.test(args.url)) throw { message: "This is private.", detail: "[example] Private video", retry: false };
      return { url: args.url, site: "example.org", title: "A Song From a Link", artist: null, album: null, uploader: "Example Uploads", duration_secs: 214, year: null, license: "Creative Commons Attribution", artwork: picture(200), formats: FORMATS };
    }
    case "import_stop_inspecting":
      looking++;
      return null;
    case "import_start": {
      const { request } = args;
      const id = ++lastId;
      const job = { id, title: request.typed.title ?? request.page.title, artist: request.typed.artist ?? request.page.artist, target: request.target, stage: "waiting", progress: null, done_bytes: 0, total_bytes: null, speed: null, problem: null, twin: null, made: null };
      const entry = { job, request };
      jobs.set(id, entry);
      run(entry, emit, added);
      return { ...job };
    }
    case "import_jobs":
      return [...jobs.values()].map((e) => ({ ...e.job }));
    case "import_cancel": {
      const e = jobs.get(args.id);
      e.run++;
      Object.assign(e.job, { stage: "cancelled", progress: null, speed: null });
      emit("import-job", { ...e.job });
      return null;
    }
    case "import_retry": {
      const e = jobs.get(args.id);
      e.anyway = args.anyway;
      Object.assign(e.job, { stage: "waiting", problem: null, twin: null });
      run(e, emit, added);
      return null;
    }
    case "import_forget":
      jobs.delete(args.id);
      return null;
    default:
      calls.pop();
      return undefined;
  }
}
