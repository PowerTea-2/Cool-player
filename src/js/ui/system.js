// System sheet: every engine metric, live meters, and the visual controls.
// DOM is built once; updates only touch text nodes whose value changed.

import { audio } from "../audioState.js";
import { mobile } from "../platform.js";
import { prefs, onPrefChange, resetVisualPrefs } from "../prefs.js";
import { PALETTES, PALETTE_ORDER, resolvePalette, toCss } from "../palette.js";
import { invoke } from "../bridge.js";
import { lyrics, lyricTime, lineAt } from "../lyrics.js";
import { el, fmtTime, fmtRate, fmtBytes, fmtDb, fmtInt, channelsName, linToDb } from "./format.js";

/**
 * How faithful the path is, in words. Bit-perfect needs the card to
 * itself; a lossless file through the system mixer is still lossless up
 * to the mixer, which is worth saying rather than lumping it in with
 * paths the engine itself altered.
 */
export function verdictOf(d) {
  const lossless = Boolean(d?.source?.lossless);
  switch (d?.verdict) {
    case "bit_perfect":
      return { led: "ok", title: lossless ? "Bit-perfect" : "Bit-perfect (from a lossy file)", short: "Bit-perfect" };
    case "shared":
      return lossless
        ? { led: "lossless", title: "Lossless, shared output", short: "Lossless" }
        : { led: "lossless", title: "Shared output", short: "Shared" };
    case "altered":
      return { led: "warn", title: "Not bit-perfect", short: "Altered" };
    default:
      return { led: "", title: "Nothing is playing", short: "" };
  }
}

export function createSystem({ renderer }) {
  const sheet = document.getElementById("system");
  const nav = document.getElementById("system-nav");
  const body = document.getElementById("system-body");
  const vals = new Map();
  let diag = null;
  let devices = [];
  let open = false;
  let textTimer = 0;

  // ------------------------------------------------------------ helpers
  function v(key, cls = "kv-value") {
    const s = el("span", { class: cls });
    vals.set(key, s);
    return s;
  }
  function set(key, text, state) {
    const n = vals.get(key);
    if (!n) return;
    const t = text == null || text === "" ? "–" : String(text);
    if (n.textContent !== t) {
      n.textContent = t;
      // Long values are ellipsized; keep the full text one hover away.
      if (n.classList.contains("kv-value")) n.title = t.length > 32 ? t : "";
    }
    if (state !== undefined) {
      const base = n.classList.contains("kv-value") ? "kv-value" : n.className.split(" ")[0];
      const mono = n.classList.contains("mono") ? " mono" : "";
      const next = `${base}${mono}${state ? " " + state : ""}`;
      if (n.className !== next) n.className = next;
    }
  }
  const kv = (label, key, extra = "") => el("div", { class: "kv" }, el("span", { class: "kv-label", text: label }), v(key, `kv-value ${extra}`.trim()));
  const plate = (title, ...rows) => el("div", { class: "plate" }, title ? el("h4", { text: title }) : null, ...rows);
  const readout = (label, key, unit) =>
    el("div", { class: "readout" }, el("div", { class: "r-label", text: label }), el("div", { class: "r-value" }, v(key, "num"), unit ? el("span", { class: "unit", text: unit }) : null));

  const sections = [];
  function section(id, title, lede, ...content) {
    const s = el("section", { class: "sec", id: `sec-${id}` }, el("h3", { text: title }), lede ? el("p", { class: "lede", text: lede }) : null, ...content);
    const hint = v(`hint-${id}`, "nav-hint");
    const b = el("button", { class: "nav-item", "data-sec": id }, el("span", { text: title }), hint);
    b.addEventListener("click", () => s.scrollIntoView({ block: "start" }));
    nav.append(b);
    body.append(s);
    sections.push({ id, s, b });
    return s;
  }

  function canvas(h) {
    const c = el("canvas", { class: "meter-canvas", height: String(h) });
    c.style.height = `${h}px`;
    return c;
  }

  // ------------------------------------------------------------ build
  nav.append(el("h2", { text: "System" }));

  const pathNode = (stage, key) =>
    el("div", { class: "path-node", "data-node": key }, el("div", { class: "stage", text: stage }), v(`${key}-big`, "big"), v(`${key}-s1`, "small"), v(`${key}-s2`, "small"));

  section(
    "path",
    "Signal path",
    "Every stage between the file and your speakers. The path is bit-perfect only when nothing on the way resamples, mixes or scales the samples.",
    el("div", { class: "path" }, pathNode("File", "n-file"), pathNode("Decoder", "n-dec"), pathNode("Buffer", "n-buf"), pathNode("Output", "n-out"), pathNode("Device", "n-dev")),
    el("div", { class: "verdict" }, v("verdict-led", "led"), el("div", {}, el("strong", {}, v("verdict-title", "verdict-title")), el("ul", { id: "verdict-notes" })))
  );

  const levelCv = canvas(236);
  const specCv = canvas(236);
  const corrCv = canvas(30);
  const histCv = canvas(150);
  section(
    "levels",
    "Levels and loudness",
    "Sample peak and RMS per channel, EBU R128 loudness measured over what has actually played, and the live spectrum the visualizer reads.",
    el("div", { class: "meters" }, levelCv, specCv),
    el("div", { class: "meter-readouts" },
      readout("Momentary", "r-m", "LUFS"),
      readout("Short-term", "r-s", "LUFS"),
      readout("Integrated", "r-i", "LUFS"),
      readout("Loudness range", "r-lra", "LU"),
      readout("Peak left", "r-pl", "dBFS"),
      readout("Peak right", "r-pr", "dBFS"),
      readout("Crest factor", "r-crest", "dB"),
      readout("Correlation", "r-corr", "")
    ),
    el("div", { class: "grid two" },
      plate("Stereo correlation", corrCv, el("p", { class: "lede", style: "font-size:12px;margin-top:8px", text: "+1 is mono-compatible, 0 is wide, below 0 means phase problems." })),
      plate("Short-term loudness, last 60 seconds", histCv)
    ),
    el("div", { class: "grid two" },
      plate("Track loudness",
        kv("Integrated", "l-i"),
        kv("Loudness range", "l-lra"),
        kv("Max momentary", "l-mm"),
        kv("Max short-term", "l-ms"),
        kv("Peak to loudness ratio", "l-plr"),
        kv("Measured", "l-meas")),
      plate("Peaks",
        kv("Sample peak left", "l-pl"),
        kv("Sample peak right", "l-pr"),
        kv("Clipped samples", "l-clip"),
        kv("Gain to −14 LUFS", "l-g14"),
        kv("Gain to −23 LUFS", "l-g23"))
    )
  );

  section(
    "source",
    "Source",
    "What the decoder found in the file.",
    el("div", { class: "grid two" },
      plate("Format",
        kv("Container", "s-cont"),
        kv("Codec", "s-codec"),
        kv("Sample rate", "s-rate"),
        kv("Bit depth", "s-bits"),
        kv("Channels", "s-ch"),
        kv("Average bitrate", "s-br")),
      plate("File",
        kv("Name", "s-name"),
        kv("Size", "s-size"),
        kv("Duration", "s-dur"),
        kv("Frames", "s-frames"),
        kv("Location", "s-path", "mono")))
  );

  const deviceList = el("div", { class: "device-list", role: "radiogroup", "aria-label": "Output device" });
  const deviceRefresh = el("button", { class: "ghost-btn", text: "Rescan outputs" });
  deviceRefresh.addEventListener("click", () => refreshDevices(true));
  const exclusiveSwitch = toggle(
    "exclusive",
    "Exclusive mode",
    "Takes the sound card from the system mixer so samples reach it untouched. Other apps go silent until you turn this off or close the player."
  );
  const exclusiveInput = exclusiveSwitch.querySelector("input");
  section(
    "output",
    "Output",
    mobile
      ? "The stream the engine opened. iOS decides where it plays: switch between the speaker, headphones and AirPlay in Control Center."
      : "The stream the engine opened, and every output the audio host can see. No sound? Pick the output your speakers or DAC are on. Automatic follows the system's sound server (PipeWire or PulseAudio) when there is one. hw: devices bypass every mixer.",
    mobile ? null : plate(null, exclusiveSwitch, kv("Exclusive status", "o-excl")),
    el("div", { class: "grid two" },
      plate("Stream",
        kv("Audio host", "o-host"),
        kv("Device", "o-dev"),
        kv("Mode", "o-tier"),
        kv("Sample rate", "o-rate"),
        kv("Channels", "o-ch"),
        kv("Sample format", "o-fmt"),
        kv("Device buffer", "o-buf"),
        kv("Volume", "o-vol")),
      mobile ? null : plate("Play through", deviceList, el("div", { class: "device-foot" }, deviceRefresh)))
  );

  section(
    "engine",
    "Engine",
    "Decode runs ahead of playback into a lock-free ring buffer; the real-time callback only copies samples out of it.",
    el("div", { class: "grid two" },
      plate("Playback",
        kv("State", "e-state"),
        kv("Position", "e-pos"),
        kv("Playhead", "e-frames"),
        kv("Callbacks", "e-cb"),
        kv("Underruns", "e-under"),
        kv("Control tick", "e-tick")),
      plate("Decode",
        kv("Ring buffer", "e-ring"),
        kv("Ring capacity", "e-cap"),
        kv("Decoded frames", "e-dec"),
        kv("Decode speed", "e-rtf"),
        kv("Decode finished", "e-fin"),
        kv("Decode errors", "e-err")),
      plate("Next track",
        kv("Handoff", "e-next"),
        kv("Queued file", "e-nextp", "mono"),
        kv("Gapless handoffs", "e-hand")))
  );

  section(
    "analysis",
    "Analysis",
    "The visualizer listens to a separate FFT analysis of the decoded audio. It never touches the playback path.",
    el("div", { class: "grid two" },
      plate("Transform",
        kv("FFT size", "a-fft"),
        kv("Hop", "a-hop"),
        kv("Window", "a-win"),
        kv("Spectrum bands", "a-bands"),
        kv("Onset bands", "a-onsets"),
        kv("Spectrum floor", "a-floor"),
        kv("Analysed ahead", "a-lead")),
      plate("What the visuals hear",
        kv("Lows", "a-bass"),
        kv("Mids", "a-mid"),
        kv("Highs", "a-treble"),
        kv("Tempo estimate", "a-tempo"),
        kv("Temperament", "a-temper"),
        kv("Peak tier", "a-big"),
        kv("Spectrum reference", "a-ref")))
  );

  section(
    "renderer",
    "Renderer",
    "One WebGL2 canvas draws every effect; the interface floats above it.",
    el("div", { class: "grid two" },
      plate("GPU",
        kv("GPU", "g-gpu"),
        kv("Driver", "g-drv"),
        kv("WebGL renderer", "g-webgl"),
        kv("Webview", "g-wv"),
        kv("Display server", "g-server"),
        kv("Canvas", "g-res"),
        kv("Resolution", "g-dpr"),
        kv("Scene target", "g-fmt")),
      plate("Frame",
        kv("Display refresh", "g-hz"),
        kv("Frame rate target", "g-target"),
        kv("Frame rate", "g-fps"),
        kv("Frame pacing", "g-pacing"),
        kv("Script time per frame", "g-ms"),
        kv("Draw calls", "g-draws"),
        kv("Sparks", "g-sprites"),
        kv("Glitter motes", "g-motes"),
        kv("LED dots", "g-dots"),
        kv("Pressure waves", "g-waves"),
        kv("Lyric quads", "g-lyrics"),
        kv("Spectrum bars", "g-bars"),
        kv("Engine round trip", "g-ipc"),
        kv("Engine poll rate", "g-ipchz"),
        kv("Script memory", "g-heap"))),
    el("div", { class: "pacing-notes", id: "pacing-box", hidden: "" }, el("h4", { text: "Why not the display's rate" }), el("ul", { id: "pacing-notes" }))
  );

  // Facts the webview can't report itself (real GPU, frame pacing).
  let platform = null;
  invoke("platform_info")
    .then((p) => (platform = p))
    .catch(() => {});

  // ANGLE (Windows) strings read like "ANGLE (NVIDIA, NVIDIA GeForce RTX
  // 3070 (0x00002484) Direct3D11 vs_5_0 ps_5_0, D3D11)".
  function cleanAngle(s) {
    const m = /^ANGLE \(([^,]+),\s*(.+),\s*([^,]+)\)$/.exec(s || "");
    if (!m) return s;
    const name = m[2].replace(/\s*\(0x[0-9a-f]+\)/i, "").replace(/\s+Direct3D\S*.*$/i, "").trim();
    return `${name}, ${m[3].trim()}`;
  }
  // WebKit answers every WebGL renderer query with "Apple GPU" so pages
  // can't fingerprint the hardware; it says nothing about the real GPU.
  const maskedGl = (s) => !s || (/^Apple GPU$/i.test(s.trim()) && platform?.os !== "macos");

  // --- Visual controls ----------------------------------------------------
  // Palette slots in band order: lows take the second color, mids the
  // first, highs the third (see the renderer's palette upload).
  const byBand = (c) => [c[1], c[0], c[2]];

  function swatches() {
    const wrap = el("div", { class: "palettes", role: "radiogroup", "aria-label": "Effect palette" });
    const help = {
      mood: "Ion when calm, Ember as the track builds",
      ion: "Violet lows, cyan mids, magenta highs",
      aurora: "Azure lows, mint mids, orchid highs",
      ember: "Red lows, amber mids, gold highs",
      phosphor: "Cyan lows, green mids, white highs",
    };
    for (const key of PALETTE_ORDER) {
      const cols = key === "mood" ? [...byBand(PALETTES.ion.colors).slice(0, 2), ...byBand(PALETTES.ember.colors).slice(0, 2)] : byBand(PALETTES[key].colors);
      const b = el("button", { class: "swatch", role: "radio", "aria-checked": String(prefs.palette === key), "data-pal": key },
        el("div", { class: "swatch-bar", style: `background:linear-gradient(90deg, ${cols.map((c) => toCss(c)).join(", ")})` }),
        el("span", { class: "swatch-name", text: PALETTES[key].name }),
        el("span", { class: "swatch-help", text: help[key] }));
      b.addEventListener("click", () => (prefs.palette = key));
      wrap.append(b);
    }
    onPrefChange((k) => {
      if (k === "palette") wrap.querySelectorAll(".swatch").forEach((s) => s.setAttribute("aria-checked", String(s.dataset.pal === prefs.palette)));
    });
    return wrap;
  }

  function toggle(key, label, help) {
    const input = el("input", { type: "checkbox", role: "switch" });
    input.checked = Boolean(prefs[key]);
    input.addEventListener("change", () => (prefs[key] = input.checked));
    onPrefChange((k, val) => k === key && (input.checked = Boolean(val)));
    return el("label", { class: "control" },
      el("div", { class: "control-text" }, el("div", { class: "c-label", text: label }), help ? el("div", { class: "c-help", text: help }) : null),
      el("span", { class: "switch" }, input, el("span")));
  }

  function slider(key, label, help, min, max, step, fmt) {
    const input = el("input", { type: "range", min, max, step, "aria-label": label });
    const out = el("span", { class: "c-value" });
    const sync = () => {
      input.value = String(prefs[key]);
      out.textContent = fmt(prefs[key]);
      input.style.setProperty("--pct", `${((prefs[key] - min) / (max - min)) * 100}%`);
    };
    input.addEventListener("input", () => (prefs[key] = Number(input.value)));
    onPrefChange((k) => k === key && sync());
    sync();
    return el("div", { class: "control slider" },
      el("div", { class: "control-text" }, el("div", { class: "c-label", text: label }), help ? el("div", { class: "c-help", text: help }) : null),
      el("div", { class: "control-row" }, input, out));
  }

  function segmented(key, label, help, options) {
    const group = el("div", { class: "segmented", role: "radiogroup", "aria-label": label });
    const sync = () => group.querySelectorAll("button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.v === String(prefs[key]))));
    for (const [value, text] of options) {
      const b = el("button", { role: "radio", "data-v": String(value), text });
      b.addEventListener("click", () => (prefs[key] = value));
      group.append(b);
    }
    onPrefChange((k) => k === key && sync());
    sync();
    return el("div", { class: "control" },
      el("div", { class: "control-text" }, el("div", { class: "c-label", text: label }), help ? el("div", { class: "c-help", text: help }) : null),
      group);
  }

  // Frame rate as whole fractions of the display's refresh: anything else
  // can't be paced evenly (120 fps on a 180 Hz panel alternates one- and
  // two-refresh frames and judders). Labels follow the measured refresh.
  const frameRateControl = segmented(
    "frameDivisor",
    "Frame rate",
    "Match the display for the smoothest motion; a fraction of it saves power and heat.",
    [[1, "Display"], [2, "½"], [3, "⅓"], [4, "¼"]]
  );
  let labelledHz = -1;
  function syncFrameRateLabels() {
    if (audio.displayHz === labelledHz) return;
    labelledHz = audio.displayHz;
    frameRateControl.querySelectorAll(".segmented button").forEach((b) => {
      const d = Number(b.dataset.v);
      b.textContent = labelledHz ? `${Math.round(labelledHz / d)} fps` : d === 1 ? "Display" : `1/${d}`;
    });
  }

  const resetBtn = el("button", { class: "ghost-btn", text: "Reset visuals to defaults" });
  resetBtn.addEventListener("click", resetVisualPrefs);

  // Theme cards: each previews its look in miniature.
  function themes() {
    const wrap = el("div", { class: "themes", role: "radiogroup", "aria-label": "Theme" });
    const cards = [
      ["lacquer", "Lacquer", "Colored light on polished black: a corona, silk ribbons and a liquid floor."],
      ["dot", "Dot", "Monochrome dot-matrix planes in depth, red for accents. The camera swings with the pointer."],
      ["chrome", "Chrome", "Liquid metal, Y2K: globules, ferrofluid and a mirror floor, all reflecting each other."],
    ];
    for (const [key, name, help] of cards) {
      const b = el("button", { class: "theme-card", role: "radio", "aria-checked": String(prefs.theme === key), "data-v": key },
        el("span", { class: `theme-preview ${key}`, "aria-hidden": "true" }),
        el("span", { class: "theme-name", text: name }),
        el("span", { class: "theme-help", text: help }));
      b.addEventListener("click", () => (prefs.theme = key));
      wrap.append(b);
    }
    onPrefChange((k) => {
      if (k === "theme") wrap.querySelectorAll(".theme-card").forEach((c) => c.setAttribute("aria-checked", String(c.dataset.v === prefs.theme)));
    });
    return wrap;
  }
  // Controls that belong to one theme; CSS hides the other theme's.
  const only = (theme, node) => {
    node.dataset.for = theme;
    return node;
  };

  const pct = (x) => `${Math.round(x * 100)}%`;
  // A band's plate, headed by a dot in that band's live palette color.
  const bandPlate = (band, title, ...rows) =>
    el("div", { class: "plate band", "data-band": band }, el("h4", {}, el("span", { class: "band-dot", "aria-hidden": "true" }), el("span", { text: title })), ...rows);

  section(
    "visuals",
    "Visuals",
    null,
    only("lacquer", el("p", { class: "lede", text: "Each part of the spectrum drives its own layers, in its own color: lows move the corona, pressure waves and floor; mids shape the ribbons, ring and rays; highs light the glitter and sparks. The interface itself stays black." })),
    only("dot", el("p", { class: "lede", text: "Each part of the spectrum lights its own plane of dots: lows the far panel and the ring around the cover, mids the equalizer, highs the sparkle nearest to you." + (mobile ? "" : " Press T to switch themes.") })),
    only("chrome", el("p", { class: "lede", text: "A liquid chrome stage where every part mirrors every other: lows swell the globules and ripple the floor, mids raise the ferrofluid round the cover, highs pour a rainbow over the metal and set off star glints. Press T to switch themes." })),
    mobile ? null : plate("Theme", themes()),
    only("lacquer", plate("Palette", swatches())),
    only("lacquer", el("div", { class: "grid three" },
      bandPlate("low", "Lows",
        slider("lowGain", "Response", "Kick and bass, 30–150 Hz.", 0, 2, 0.05, pct),
        toggle("corona", "Bass corona", "A liquid rim around the cover that swells with the bass."),
        toggle("shockwaves", "Pressure waves", "A refracting ring rolls out on every kick."),
        toggle("floor", "Liquid floor", "A mirror under the scene that ripples as waves cross it."),
        toggle("cameraPunch", "Camera punch", "Zoom and pump on the biggest hits.")),
      bandPlate("mid", "Mids",
        slider("midGain", "Response", "Voices and instruments, 150 Hz–2.5 kHz.", 0, 2, 0.05, pct),
        toggle("ribbons", "Silk ribbons", "Five ribbons shaped by the mid spectrum; plucks run along them."),
        toggle("ring", "Spectrum ring", "Every band at once, colored by where it sits."),
        toggle("rays", "Light rays")),
      bandPlate("high", "Highs",
        slider("highGain", "Response", "Cymbals and air, 2.5–16 kHz.", 0, 2, 0.05, pct),
        toggle("glitter", "Sky glitter", "Drifting motes that glint on hi-hats."),
        toggle("sparks", "Sparks", "Thrown off the ring on peaks, off the ribbons on plucks, off each finished lyric line."),
        toggle("aberration", "Chromatic split")))),
    only("dot", el("div", { class: "grid three" },
      bandPlate("low", "Lows",
        slider("lowGain", "Response", "Kick and bass, 30–150 Hz.", 0, 2, 0.05, pct),
        toggle("dotRing", "Bass ring", "Dots around the cover light with the low bands and stack outward as they grow."),
        toggle("dotRipples", "Kick ripples", "Each kick rolls a ring across the far panel and flicks dots off the cover."),
        toggle("dotClock", "Clock", "Time into the track, on the far panel. The colon keeps the beat.")),
      bandPlate("mid", "Mids",
        slider("midGain", "Response", "Voices and instruments, 150 Hz–2.5 kHz.", 0, 2, 0.05, pct),
        toggle("dotEq", "Equalizer", mobile ? "Mirrored columns under the title; peaks hold in red." : "Mirrored columns either side of the cover; peaks hold in red."),
        toggle("cameraPunch", "Camera punch", "Kicks dolly in, big hits shake, mid hits roll the camera.")),
      bandPlate("high", "Highs",
        slider("highGain", "Response", "Cymbals and air, 2.5–16 kHz.", 0, 2, 0.05, pct),
        toggle("dotSparkle", "Near sparkle", "Out-of-focus dots in front of everything; hi-hats light them."),
        toggle("sparks", "Particles", "Burst off the ring on big hits and off each finished lyric line.")))),
    only("chrome", el("div", { class: "grid three" },
      bandPlate("low", "Lows",
        slider("lowGain", "Response", "Kick and bass, 30–150 Hz.", 0, 2, 0.05, pct),
        toggle("chromeBlobs", "Globules", "Liquid chrome riding the orbit rings: the bass swells them, kicks fling them out, and they merge as they pass."),
        toggle("chromeFloor", "Mirror floor", "A chrome floor with a grid to the horizon that mirrors the whole stage."),
        toggle("chromeFloorFx", "Floor lights", "The floor comes alive: a spectrum of lit tiles fans out from the cover, tracers run the grid, caustics swim with the mids."),
        toggle("chromeRipples", "Kick ripples", "Each kick rolls a ripple across the floor and a shockwave through the frame.")),
      bandPlate("mid", "Mids",
        slider("midGain", "Response", "Voices and instruments, 150 Hz–2.5 kHz.", 0, 2, 0.05, pct),
        toggle("chromeSpikes", "Ferrofluid", "Spikes off the bezel, one per slice of the mids; a mid hit runs a pluck round them."),
        toggle("chromeRings", "Orbit rings", "Two chrome rings round the cover that lean with the mids."),
        toggle("chromeBubbles", "Bubbles", "Released from the spikes on mid hits, rising off the floor with the air."),
        toggle("cameraPunch", "Camera punch", "Kicks dolly in, big hits shake and bulge the frame, mid hits roll the camera.")),
      bandPlate("high", "Highs",
        slider("highGain", "Response", "Cymbals and air, 2.5–16 kHz.", 0, 2, 0.05, pct),
        slider("chromeIri", "Iridescence", "The rainbow film over the metal, which the highs brighten.", 0, 2, 0.05, pct),
        toggle("chromeStars", "Star glints", "Four-point stars off every hot highlight; hi-hats light more."),
        toggle("sparks", "Droplets", "Splashed off the globules on big hits and off each finished lyric line; they bounce on the floor."),
        toggle("aberration", "Chromatic split")))),
    el("div", { class: "grid two" },
      plate("Response",
        slider("intensity", "Intensity", "Scales every effect at once.", 0, 1.5, 0.05, pct),
        only("lacquer", segmented("ringDirection", "Spectrum direction", "Bars grow away from the cover, or in toward it.", [["outward", "Outward"], ["inward", "Inward"]])),
        only("lacquer", segmented("barCount", "Spectrum bars", null, [[64, "64"], [96, "96"], [128, "128"], [160, "160"]])),
        frameRateControl,
        segmented("renderScale", "Render resolution", "Automatic lowers resolution just enough to hold the frame rate, and raises it again when there's headroom.", [["auto", "Auto"], [0.5, "50%"], [0.75, "75%"], [1, "100%"]])),
      plate("Surface and motion",
        mobile
          ? toggle("parallax", "Touch parallax", "Drag to turn the scene. It drifts on its own when you let go.")
          : toggle("parallax", "Pointer parallax", "The scene turns to follow the pointer, and drifts on its own when the pointer rests."),
        slider("parallaxDepth", "Parallax depth", "How far it turns.", 0, 2, 0.05, pct),
        only("dot", slider("dotRelief", "Relief", "How far lit dots rise off their panels toward you.", 0, 2, 0.05, pct)),
        only("chrome", slider("chromeGoo", "Gooeyness", "How readily the globules, spikes and bezel flow into each other.", 0.2, 2, 0.05, pct)),
        toggle("bloom", "Bloom"),
        only("lacquer", toggle("backdrop", "Cover backdrop", "Tints the background with the cover's colors.")),
        only("lacquer", toggle("grain", "Film grain")))),
    el("div", { class: "grid two" },
      plate("Interface",
        toggle("autoHideChrome", "Hide controls while listening", mobile ? "Controls fade after a few seconds. Touch anywhere to bring them back." : "Controls fade after a few seconds without input."),
        mobile ? toggle("keepAwake", "Keep the screen on", "While music plays and the app is open.") : null,
        toggle("showFps", "Frame rate overlay")),
      plate("Defaults", el("p", { class: "lede", style: "margin:0 0 12px", text: "Restores palette, intensity, band response and every layer. " + (mobile ? "Library and lyrics" : "Theme, volume, library and lyrics") + " settings stay as they are." }), resetBtn))
  );

  const fmtOffset = (x) => (Math.abs(x) < 0.001 ? "As tagged" : `${x > 0 ? "+" : "−"}${Math.abs(x).toFixed(2)} s`);
  section(
    "lyrics",
    "Lyrics",
    "Lines come from a .lrc file beside the track, then the file's own tags, then an online lookup. Timed lyrics light up as they're sung; " + (mobile ? "tap" : "click") + " a line to jump to it.",
    el("div", { class: "grid two" },
      plate("Reader",
        toggle("lyrics", "Show lyrics", mobile ? "Also at the top of the screen." : "Also on the title bar, or press Y."),
        toggle("lyricsOnline", "Look up lyrics online", "Asks LRCLIB (lrclib.net) by artist, title, album and length when the file has no lyrics. Nothing else is sent. Answers are kept on disk, so each track is asked about once."),
        slider("lyricsOffset", "Timing", "Positive shows lines later, negative earlier.", -2, 2, 0.05, fmtOffset)),
      plate("This track",
        kv("Status", "y-status"),
        kv("Found in", "y-src", "mono"),
        kv("Timing", "y-sync"),
        kv("Lines", "y-lines"),
        kv("Now singing", "y-now"),
        kv("Looked in", "y-searched")))
  );

  const keys = [
    ["Space", "Play or pause"],
    ["← →", "Seek 5 seconds"],
    ["Shift ← →", "Previous or next track"],
    ["↑ ↓", "Volume"],
    ["M", "Mute"],
    ["L", "Library"],
    ["Y", "Lyrics"],
    ["T", "Theme"],
    ["S", "System"],
    ["F", "Full screen"],
    ["Esc", "Close panels"],
  ];
  if (!mobile) section("keys", "Shortcuts", null, plate(null, el("div", { class: "keys" }, ...keys.flatMap(([k, d]) => [el("span", {}, ...k.split(" ").map((x) => el("kbd", { text: x }))), el("span", { text: d })]))));

  // Highlight the section in view.
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        for (const s of sections) {
          const on = s.s === e.target;
          s.b.classList.toggle("active", on);
          // The phone's sections are a row that scrolls sideways.
          if (on && mobile) nav.scrollTo({ left: s.b.offsetLeft - 24, behavior: "smooth" });
        }
      }
    },
    { root: body, rootMargin: "-10% 0px -70% 0px" }
  );
  sections.forEach((s) => io.observe(s.s));

  // ------------------------------------------------------------ data
  function setDiagnostics(d) {
    diag = d;
    if (!open || !d) {
      updateHints();
      return;
    }
    const s = d.source;
    const o = d.output;
    const e = d.engine;
    const l = d.loudness;
    const a = d.analysis;

    // path
    set("n-file-big", s ? s.container || "–" : "–");
    set("n-file-s1", s ? fmtBytes(s.file_size) : "No file");
    set("n-file-s2", s ? `${Math.round(s.bitrate_kbps)} kbps average` : "");
    set("n-dec-big", s ? (s.bits_per_sample ? `${s.bits_per_sample} / ${fmtRate(s.sample_rate).replace(" kHz", "")}` : fmtRate(s.sample_rate)) : "–");
    set("n-dec-s1", s ? s.codec_long : "");
    set("n-dec-s2", s ? `${channelsName(s.channels)}, 32-bit float` : "");
    const fillPct = e.ring_capacity_frames ? (e.ring_fill_frames / e.ring_capacity_frames) * 100 : 0;
    set("n-buf-big", o ? `${fillPct.toFixed(0)}%` : "–");
    set("n-buf-s1", o ? `${(e.ring_fill_frames / (o?.sample_rate || 1)).toFixed(2)} s of ${e.ring_seconds} s` : "");
    set("n-buf-s2", o ? `${fmtInt(e.underruns)} underruns` : "");
    set("n-out-big", o ? (o.tier === "exclusive" ? "Exclusive" : "Shared") : "–");
    set("n-out-s1", o ? `${o.resampled_from ? `Resampled to ${fmtRate(o.sample_rate)}` : fmtRate(o.sample_rate)}, ${channelsName(o.channels)}` : "");
    set("n-out-s2", o ? `${d.volume < 1 ? `Volume ${Math.round(d.volume * 100)}%` : "Unity gain"}` : "");
    set("n-dev-big", o ? o.device : "–");
    set("n-dev-s1", o ? o.host : "");
    set("n-dev-s2", o ? `${e.callback_frames} frame buffer, ${e.callback_ms.toFixed(1)} ms` : "");
    const nodes = body.querySelectorAll(".path-node");
    nodes[3]?.classList.toggle("warn", d.verdict === "altered");
    nodes[3]?.classList.toggle("shared", d.verdict === "shared");
    const verdict = verdictOf(d);
    set("verdict-led", "", verdict.led);
    set("verdict-title", verdict.title);
    const notes = document.getElementById("verdict-notes");
    const html = d.path_notes.join("\n");
    if (notes.dataset.v !== html) {
      notes.dataset.v = html;
      notes.replaceChildren(...d.path_notes.map((n) => el("li", { text: n })));
    }

    // loudness
    set("l-i", `${fmtDb(l.integrated_lufs)} LUFS`);
    set("l-lra", `${l.loudness_range_lu.toFixed(1)} LU`);
    set("l-mm", `${fmtDb(l.max_momentary_lufs)} LUFS`);
    set("l-ms", `${fmtDb(l.max_short_term_lufs)} LUFS`);
    set("l-plr", Number.isFinite(l.plr_db) ? `${l.plr_db.toFixed(1)} dB` : "–");
    set("l-meas", fmtTime(l.measured_secs));
    // The engine sends −∞ dB as null (JSON has no infinity).
    const over = (x) => Number.isFinite(x) && x > -0.1;
    set("l-pl", `${fmtDb(l.sample_peak_dbfs[0])} dBFS`, over(l.sample_peak_dbfs[0]) ? "bad" : "");
    set("l-pr", `${fmtDb(l.sample_peak_dbfs[1])} dBFS`, over(l.sample_peak_dbfs[1]) ? "bad" : "");
    set("l-clip", fmtInt(l.clipped_samples), l.clipped_samples > 0 ? "bad" : "ok");
    const g = (target) => (Number.isFinite(l.integrated_lufs) ? `${(target - l.integrated_lufs >= 0 ? "+" : "")}${(target - l.integrated_lufs).toFixed(1)} dB` : "–");
    set("l-g14", g(-14));
    set("l-g23", g(-23));
    set("r-i", fmtDb(l.integrated_lufs));
    set("r-lra", l.loudness_range_lu.toFixed(1));

    // source
    set("s-cont", s?.container);
    set("s-codec", s ? `${s.codec_long} (${s.codec})` : null);
    set("s-rate", s ? fmtRate(s.sample_rate) : null);
    set("s-bits", s ? (s.bits_per_sample ? `${s.bits_per_sample}-bit` : "Not declared (lossy)") : null);
    set("s-ch", s ? channelsName(s.channels) : null);
    set("s-br", s ? `${Math.round(s.bitrate_kbps)} kbps` : null);
    set("s-name", s?.file_name);
    set("s-size", s ? fmtBytes(s.file_size) : null);
    set("s-dur", s ? fmtTime(s.duration_secs) : null);
    set("s-frames", s ? fmtInt(s.total_frames) : null);
    set("s-path", s?.path);
    vals.get("s-path").title = s?.path ?? "";

    // output
    set("o-host", o?.host);
    set("o-dev", o?.device);
    set("o-tier", o?.tier_detail, o ? (o.tier === "exclusive" ? "ok" : "warn") : "");
    set("o-rate", o ? (o.resampled_from ? `${fmtRate(o.sample_rate)}, resampled from ${fmtRate(o.resampled_from)}` : fmtRate(o.sample_rate)) : null, o?.resampled_from ? "warn" : "");
    set("o-ch", o ? channelsName(o.channels) : null);
    set("o-fmt", o?.sample_format);
    set("o-buf", o ? `${e.callback_frames} frames, ${e.callback_ms.toFixed(2)} ms` : null);
    set("o-vol", `${Math.round(d.volume * 100)}%`, d.volume < 1 ? "warn" : "");
    exclusiveInput.disabled = !d.exclusive_supported;
    exclusiveSwitch.classList.toggle("disabled", !d.exclusive_supported);
    set(
      "o-excl",
      !d.exclusive_supported
        ? "Not available on this platform yet"
        : o?.tier === "exclusive"
          ? `On: ${o.device} belongs to this app`
          : d.exclusive_problem
            ? `Couldn't take the card: ${d.exclusive_problem}`
            : d.exclusive_requested
              ? "On: takes effect when a track plays"
              : "Off: the system mixer shares the card",
      o?.tier === "exclusive" ? "ok" : d.exclusive_problem ? "warn" : ""
    );
    renderDevices(o?.device);

    // engine
    set("e-state", d.error ? `${d.state}: ${d.error}` : d.state, d.state === "error" ? "bad" : "");
    set("e-pos", fmtTime(audio.position));
    set("e-frames", o ? `frame ${fmtInt(e.frames_rendered)} at ${fmtRate(o.sample_rate)}` : null);
    set("e-cb", fmtInt(e.callbacks));
    set("e-under", fmtInt(e.underruns), e.underruns ? "warn" : "ok");
    set("e-tick", `${e.tick_ms} ms`);
    set("e-ring", `${fmtInt(e.ring_fill_frames)} frames, ${fillPct.toFixed(0)}%`);
    set("e-cap", `${fmtInt(e.ring_capacity_frames)} frames, ${e.ring_seconds} s`);
    set("e-dec", fmtInt(e.decoded_frames));
    set("e-rtf", e.decode_realtime_factor ? `${e.decode_realtime_factor.toFixed(0)}× real time` : null);
    set("e-fin", e.decode_finished ? "Yes" : "No");
    set("e-err", fmtInt(e.decode_errors), e.decode_errors ? "bad" : "");
    set("e-next", { gapless: "Gapless, sample-accurate", reopen: "Device reopen (format changes)", none: "Nothing queued" }[e.next_mode]);
    set("e-nextp", e.next_path ? e.next_path.split(/[\\/]/).pop() : null);
    set("e-hand", fmtInt(e.gapless_handoffs));

    // analysis (static parts)
    set("a-fft", `${a.fft_size} points`);
    set("a-hop", `${a.hop_size} samples, ${a.hop_ms.toFixed(1)} ms`);
    set("a-win", a.window);
    set("a-bands", `${a.spectrum_bands}, log-spaced 30 Hz–16 kHz`);
    set("a-onsets", `${a.onset_bands}, each judged against its own history`);
    set("a-floor", `${a.spectrum_floor_db} dBFS`);
    set("a-lead", `${a.analysis_lead_secs.toFixed(1)} s`);
    updateHints();
  }

  function updateHints() {
    const d = diag;
    const o = d?.output;
    set("hint-path", o ? verdictOf(d).short : "");
    set("hint-levels", Number.isFinite(audio.shortTermLufs) ? `${audio.shortTermLufs.toFixed(1)} LUFS` : "");
    set("hint-source", d?.source ? `${d.source.container} ${fmtRate(d.source.sample_rate)}` : "");
    set("hint-output", o ? fmtRate(o.sample_rate) : "");
    set("hint-engine", d ? d.state : "");
    set("hint-renderer", renderer.stats.fps ? `${renderer.stats.fps.toFixed(0)} fps` : "");
    syncFrameRateLabels();
    set("hint-analysis", audio.tempoBpm ? `${audio.tempoBpm.toFixed(0)} BPM` : "");
    set("hint-visuals", { dot: "Dot", chrome: "Chrome" }[prefs.theme] ?? PALETTES[prefs.palette]?.name ?? "");
    set("hint-lyrics", !prefs.lyrics ? "Off" : lyrics.status === "ready" ? (lyrics.doc.synced ? "Timed" : "Plain") : lyrics.status === "loading" ? "Looking" : "");
    set("hint-keys", "");
  }

  function liveText() {
    const st = renderer.stats;
    const masked = maskedGl(st.gpu);
    const sys = platform?.gpus?.[0];
    const gpu = sys ? sys.name : masked ? null : cleanAngle(st.gpu);
    set("g-gpu", gpu ?? "Not reported");
    set("g-drv", sys ? `${sys.driver || "unknown"}${platform.gpus.length > 1 ? `, ${platform.gpus.length} GPUs (showing the primary)` : ""}` : null);
    set("g-webgl", masked ? "Hidden by WebKit" : st.gpu);
    set("g-wv", platform?.webview);
    set("g-res", `${st.width} × ${st.height}`);
    set("g-fmt", st.sceneFormat || (st.ok ? "" : "WebGL2 unavailable"));
    const auto = prefs.renderScale === "auto";
    set("g-dpr", `${Math.round(st.scale * 100)}%${auto ? " (automatic)" : ""} of ${(Math.min(window.devicePixelRatio || 1, 2)).toFixed(2)}× pixels`);
    // The monitor's own rate (from GTK) against the rate the page gets
    // animation frames at; a gap means something paces the webview.
    const report = platform?.display;
    const monitorHz = report?.refresh_hz ? Math.round(report.refresh_hz) : 0;
    const paced = monitorHz && audio.displayHz && audio.displayHz < monitorHz * 0.9;
    set(
      "g-hz",
      monitorHz ? `${monitorHz} Hz${paced ? `, page animates at ${audio.displayHz}` : ""}` : audio.displayHz ? `${audio.displayHz} Hz` : "Measuring…",
      paced ? "warn" : ""
    );
    set("g-server", report ? `${{ x11: "X11", wayland: "Wayland" }[report.backend] ?? "Other"}${report.connector ? `, output ${report.connector}` : ""}` : null);
    set("g-target", st.targetFps ? `${Math.round(st.targetFps)} fps` : null);
    set("g-fps", `${st.fps.toFixed(0)} fps`, st.targetFps && st.fps < st.targetFps * 0.9 ? "warn" : "ok");
    const capped = platform?.frame_pacing === "capped" || paced;
    set("g-pacing", !platform ? null : capped ? "Held below the display" : "Follows the display", capped ? "warn" : "ok");
    syncPacingNotes(report?.findings ?? []);
    set("g-ms", `${st.frameMs.toFixed(2)} ms`);
    set("g-draws", st.drawCalls);
    set("g-sprites", fmtInt(st.sprites));
    set("g-motes", fmtInt(st.motes ?? 0));
    set("g-dots", st.dots == null ? null : fmtInt(st.dots));
    set("g-waves", fmtInt(st.waves ?? 0));
    set("g-lyrics", fmtInt(st.lyricQuads ?? 0));
    set("g-bars", st.bars);
    set("g-ipc", `${audio.ipcMs.toFixed(2)} ms`);
    set("g-ipchz", `${audio.ipcHz.toFixed(0)} Hz`);
    const mem = performance.memory;
    set("g-heap", mem ? `${fmtBytes(mem.usedJSHeapSize)} of ${fmtBytes(mem.jsHeapSizeLimit)}` : "Not reported by this webview");

    set("a-bass", `${(audio.rawBands[0] * 100).toFixed(0)}%`);
    set("a-mid", `${(audio.rawBands[1] * 100).toFixed(0)}%`);
    set("a-treble", `${(audio.rawBands[2] * 100).toFixed(0)}%`);
    set("a-tempo", audio.tempoBpm ? `${audio.tempoBpm.toFixed(1)} BPM` : "Listening…");
    set("a-temper", `${(audio.temperament * 100).toFixed(0)}% ${audio.temperament < 0.35 ? "calm" : audio.temperament < 0.65 ? "lively" : "intense"}`);
    set("a-big", audio.bigHit > 0.05 ? `Firing, ${(audio.bigHit * 100).toFixed(0)}%` : "Quiet");
    const ref = Math.max(...audio.spectrumDb);
    set("a-ref", Number.isFinite(ref) && ref > -84 ? `${ref.toFixed(1)} dBFS loudest band` : "–");

    set("r-m", fmtDb(audio.momentaryLufs));
    set("r-s", fmtDb(audio.shortTermLufs));
    set("r-pl", fmtDb(linToDb(hold[0].v)));
    set("r-pr", fmtDb(linToDb(hold[1].v)));
    const crest = linToDb(Math.max(audio.peak[0], audio.peak[1])) - linToDb(Math.max(audio.rms[0], audio.rms[1]));
    set("r-crest", Number.isFinite(crest) ? crest.toFixed(1) : "–");
    set("r-corr", audio.correlation.toFixed(2));
    lyricText();
    updateHints();
  }

  const SOURCE_NAMES = { file: "Lyrics file", tags: "Tags", lrclib: "LRCLIB" };
  function lyricText() {
    const doc = lyrics.doc;
    const status = {
      idle: prefs.lyrics ? "Waiting for a track" : "Off",
      loading: "Looking…",
      ready: doc?.instrumental ? "Instrumental" : "Showing",
      none: "Nothing found",
      error: lyrics.error || "Lookup failed",
    }[lyrics.status];
    set("y-status", status, lyrics.status === "error" ? "warn" : lyrics.status === "ready" ? "ok" : "");
    const origin = doc?.source === "file" ? doc.origin.split(/[\\/]/).pop() : doc?.origin;
    set("y-src", doc ? `${SOURCE_NAMES[doc.source] ?? doc.source}${origin ? `, ${origin}` : ""}` : null);
    vals.get("y-src").title = doc?.source === "file" ? doc.origin : "";
    const worded = doc?.lines.some((l) => l.words?.length);
    set("y-sync", doc ? (doc.synced ? (worded ? "Timed per word" : "Timed per line") : "Not timed, scrolls with the track") : null);
    const sung = doc?.lines.filter((l) => l.text).length ?? 0;
    set("y-lines", doc ? fmtInt(sung) : null);
    const i = doc ? lineAt(doc, lyricTime(audio.position)) : -1;
    set("y-now", i >= 0 && doc.lines[i].text ? `${i + 1}: ${doc.lines[i].text}` : doc?.synced ? "Between lines" : null);
    set("y-searched", lyrics.searched.length ? lyrics.searched.join(", ") : null);
  }

  // Band plates wear the palette's live colors.
  let bandCss = "";
  function syncBandColors(pal) {
    const [low, mid, high] = byBand(pal).map((c) => toCss(c));
    const key = low + mid + high;
    if (key === bandCss) return;
    bandCss = key;
    sheet.style.setProperty("--band-low", low);
    sheet.style.setProperty("--band-mid", mid);
    sheet.style.setProperty("--band-high", high);
  }

  function syncPacingNotes(findings) {
    const list = document.getElementById("pacing-notes");
    const key = findings.map((f) => f.code).join(",");
    if (list.dataset.v === key) return;
    list.dataset.v = key;
    list.replaceChildren(...findings.map((f) => el("li", { class: f.limits ? "limits" : "", text: f.text })));
    document.getElementById("pacing-box").hidden = !findings.length;
  }

  // ------------------------------------------------------------ meters
  const hold = [{ v: 0, t: 0 }, { v: 0, t: 0 }];
  const history = []; // short-term LUFS, one sample per 250 ms
  let histTimer = 0;

  function fit(c) {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(c.clientWidth * dpr);
    const h = Math.round(c.clientHeight * dpr);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const g = c.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return [g, c.clientWidth, c.clientHeight];
  }

  // Meter scale with more resolution near full scale (where it matters).
  const dbY = (db, top, h, min = -60) => top + h * Math.pow(Math.max(min, Math.min(0, db)) / min, 0.62);

  function drawLevels(pal, dt) {
    const [g, w, h] = fit(levelCv);
    g.clearRect(0, 0, w, h);
    const top = 14;
    const mh = h - 34;
    g.font = "10px Archivo, sans-serif";
    g.textAlign = "right";
    for (const db of [0, -3, -6, -10, -15, -20, -30, -40, -60]) {
      const y = dbY(db, top, mh);
      g.fillStyle = "rgba(255,255,255,.06)";
      g.fillRect(36, y, w - 50, 1);
      g.fillStyle = "#6d737d";
      g.fillText(String(db), 30, y + 3);
    }
    const now = performance.now();
    const barW = (w - 72) / 2;
    ["L", "R"].forEach((name, i) => {
      const x = 44 + i * (barW + 12);
      const pk = audio.peak[i];
      if (pk >= hold[i].v || now - hold[i].t > 1500) {
        if (pk >= hold[i].v) hold[i].t = now;
        hold[i].v = pk >= hold[i].v ? pk : Math.max(pk, hold[i].v * Math.pow(10, (-20 * dt) / 20));
      }
      const yR = dbY(linToDb(audio.rms[i]), top, mh);
      const yP = dbY(linToDb(pk), top, mh);
      const yH = dbY(linToDb(hold[i].v), top, mh);
      g.fillStyle = "#0b0c0e";
      g.fillRect(x, top, barW, mh);
      const grad = g.createLinearGradient(0, top + mh, 0, top);
      grad.addColorStop(0, toCss(pal[1], 0.9));
      grad.addColorStop(0.75, toCss(pal[0], 0.95));
      grad.addColorStop(0.93, "rgba(241,180,76,.95)");
      grad.addColorStop(1, "rgba(255,107,91,1)");
      g.fillStyle = grad;
      g.globalAlpha = 0.35;
      g.fillRect(x, yP, barW, top + mh - yP);
      g.globalAlpha = 1;
      g.fillRect(x, yR, barW, top + mh - yR);
      g.fillStyle = hold[i].v >= 0.989 ? "#ff6b5b" : "#e7eaee";
      g.fillRect(x, yH - 1, barW, 2);
      g.fillStyle = "#a4aab3";
      g.textAlign = "center";
      g.fillText(name, x + barW / 2, h - 6);
      g.textAlign = "right";
    });
  }

  function drawSpectrum(pal) {
    const [g, w, h] = fit(specCv);
    g.clearRect(0, 0, w, h);
    const left = 8;
    const top = 10;
    const sw = w - left - 34;
    const sh = h - 34;
    g.font = "10px Archivo, sans-serif";
    for (let db = 0; db >= -84; db -= 12) {
      const y = top + sh * (db / -84);
      g.fillStyle = "rgba(255,255,255,.05)";
      g.fillRect(left, y, sw, 1);
      g.fillStyle = "#6d737d";
      g.textAlign = "left";
      g.fillText(String(db), left + sw + 6, y + 3);
    }
    const fx = (hz) => left + (sw * Math.log(hz / 30)) / Math.log(16000 / 30);
    g.textAlign = "center";
    for (const [hz, label] of [[50, "50"], [100, "100"], [200, "200"], [500, "500"], [1000, "1k"], [2000, "2k"], [5000, "5k"], [10000, "10k"]]) {
      const x = fx(hz);
      g.fillStyle = "rgba(255,255,255,.05)";
      g.fillRect(x, top, 1, sh);
      g.fillStyle = "#6d737d";
      g.fillText(label, x, h - 8);
    }
    const n = audio.spectrumDb.length;
    const bw = sw / n;
    const grad = g.createLinearGradient(left, 0, left + sw, 0);
    grad.addColorStop(0, toCss(pal[0]));
    grad.addColorStop(1, toCss(pal[1]));
    g.fillStyle = grad;
    for (let i = 0; i < n; i++) {
      const db = audio.spectrumDb[i];
      const y = top + sh * Math.min(1, db / -84);
      g.fillRect(left + i * bw + 0.5, y, Math.max(1, bw - 1.5), top + sh - y);
    }
  }

  function drawCorrelation(pal) {
    const [g, w, h] = fit(corrCv);
    g.clearRect(0, 0, w, h);
    g.fillStyle = "#0b0c0e";
    g.fillRect(0, 8, w, h - 16);
    g.fillStyle = "rgba(255,255,255,.12)";
    g.fillRect(w / 2, 4, 1, h - 8);
    const x = ((audio.correlation + 1) / 2) * w;
    g.fillStyle = audio.correlation < 0 ? "#ff6b5b" : toCss(pal[0]);
    g.fillRect(Math.min(x, w / 2), 11, Math.abs(x - w / 2), h - 22);
    g.fillStyle = "#e7eaee";
    g.fillRect(x - 1, 6, 2, h - 12);
  }

  function drawHistory(pal, dt) {
    histTimer += dt;
    if (histTimer > 0.25) {
      histTimer = 0;
      history.push(audio.playing ? audio.shortTermLufs : NaN);
      if (history.length > 240) history.shift();
    }
    const [g, w, h] = fit(histCv);
    g.clearRect(0, 0, w, h);
    const y = (l) => 8 + (h - 16) * (Math.max(-40, Math.min(0, l)) / -40);
    g.font = "10px Archivo, sans-serif";
    g.textAlign = "left";
    for (const [l, label] of [[-14, "−14 streaming"], [-23, "−23 broadcast"]]) {
      g.fillStyle = "rgba(255,255,255,.08)";
      g.fillRect(0, y(l), w, 1);
      g.fillStyle = "#6d737d";
      g.fillText(label, 6, y(l) - 4);
    }
    g.strokeStyle = toCss(pal[0]);
    g.lineWidth = 1.6;
    g.beginPath();
    let pen = false;
    history.forEach((l, i) => {
      const x = (i / 239) * w;
      if (!Number.isFinite(l)) {
        pen = false;
        return;
      }
      if (pen) g.lineTo(x, y(l));
      else g.moveTo(x, y(l));
      pen = true;
    });
    g.stroke();
  }

  // ------------------------------------------------------------ outputs
  function deviceKind(name) {
    if (name === "pipewire" || name === "pulse") return "Sound server";
    if (name === "default") return "ALSA default";
    if (name.startsWith("hw:") || name.startsWith("plughw:")) return "Exclusive";
    return "";
  }

  function renderDevices(inUse) {
    const choice = prefs.outputDevice ?? null;
    const key = [devices.join("|"), inUse ?? "", choice ?? "", scanning].join("#");
    if (deviceList.dataset.v === key) return;
    deviceList.dataset.v = key;
    const row = (name, label, kind) => {
      const checked = name === choice;
      const b = el(
        "button",
        { class: "device", role: "radio", "aria-checked": String(checked), title: name ?? "Automatic" },
        el("span", { class: "device-dot" }),
        el("span", { class: "device-name", text: label }),
        el("span", { class: "tag", text: name != null && name === inUse ? `${kind ? kind + ", " : ""}in use` : kind })
      );
      b.addEventListener("click", () => chooseDevice(name));
      return b;
    };
    const auto = row(null, "Automatic", choice == null && inUse ? `${inUse}, in use` : "");
    const rows = devices.map((n) => row(n, n, deviceKind(n)));
    const note = scanning ? el("p", { class: "tag", text: "Looking for outputs…" }) : !devices.length ? el("p", { class: "tag", text: "No outputs reported" }) : null;
    deviceList.replaceChildren(auto, ...rows, note ?? "");
  }

  function chooseDevice(name) {
    if ((prefs.outputDevice ?? null) === name) return;
    prefs.outputDevice = name;
    invoke("set_output_device", { name }).catch(() => {});
    renderDevices(diag?.output?.device);
  }

  // ------------------------------------------------------------ lifecycle
  let scanning = false;
  let scannedAt = 0;
  async function refreshDevices(force = false) {
    // Listing ALSA outputs opens each one; don't do it on every open.
    if (scanning || (!force && devices.length && performance.now() - scannedAt < 30000)) return;
    scanning = true;
    renderDevices(diag?.output?.device);
    try {
      devices = await invoke("list_audio_devices");
    } catch {
      devices = [];
    }
    scanning = false;
    scannedAt = performance.now();
    renderDevices(diag?.output?.device);
  }

  function setOpen(next) {
    open = next;
    sheet.classList.toggle("open", open);
    sheet.setAttribute("aria-hidden", String(!open));
    if (open) {
      refreshDevices();
      setDiagnostics(diag);
      liveText();
    }
  }

  function frame(dt) {
    if (!open) return;
    const pal = resolvePalette(prefs.palette, audio.temperament);
    syncBandColors(pal);
    drawLevels(pal, dt);
    drawSpectrum(pal);
    drawCorrelation(pal);
    drawHistory(pal, dt);
    textTimer += dt;
    if (textTimer > 0.12) {
      textTimer = 0;
      liveText();
    }
  }

  function show(sectionId) {
    setOpen(true);
    if (sectionId) requestAnimationFrame(() => document.getElementById(`sec-${sectionId}`)?.scrollIntoView({ block: "start" }));
  }

  return {
    frame,
    setDiagnostics,
    show,
    close: () => setOpen(false),
    toggle: () => setOpen(!open),
    get open() {
      return open;
    },
  };
}
