// System sheet: every engine metric, live meters, and the visual controls.
// DOM is built once; updates only touch text nodes whose value changed.

import { audio } from "../audioState.js";
import { isPhone } from "../phone.js";
import { prefs, onPrefChange, resetVisualPrefs } from "../prefs.js";
import { PALETTES, PALETTE_ORDER, TUBES, themeColors, toCss } from "../palette.js";
import { invoke } from "../bridge.js";
import { lyrics, lyricTime, lineAt } from "../lyrics.js";
import { el, fmtTime, fmtRate, fmtBytes, fmtDb, fmtInt, bitsName, channelsName, linToDb } from "./format.js";
import { createMeters } from "./meters.js";
import { createGlider, createReveal, createRoller, reducedMotion, replay } from "./motion.js";

// Where a figure comes from. Each row can carry one, shown as a small mark
// with this text on hover.
const PROVENANCE = {
  measured: "Measured by this player from the decoded audio or its own running",
  calculated: "Calculated from other figures shown here",
  reported: "Reported by the file, the system or a driver; not checked independently",
  estimated: "Estimated: a best guess, not a measurement",
};

/**
 * How faithful the path is, in words. Bit-perfect needs the card to
 * itself; a lossless file through the system mixer is still lossless up
 * to the mixer, and nothing here can see what happens after that, which is
 * worth saying rather than lumping it in with paths the engine itself
 * altered.
 */
export function verdictOf(d) {
  const lossless = Boolean(d?.source?.lossless);
  switch (d?.verdict) {
    case "bit_perfect":
      return { led: "ok", title: lossless ? "Bit-perfect" : "Lossy file, decoded and delivered unaltered", short: lossless ? "Bit-perfect" : "Unaltered" };
    case "unverified":
      return { led: "lossless", title: "Exclusive, but ALSA may convert", short: "Unverified" };
    case "shared":
      return lossless
        ? { led: "lossless", title: "Lossless up to the system mixer", short: "Lossless to mixer" }
        : { led: "lossless", title: "Lossy file, unaltered up to the system mixer", short: "Shared" };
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
  const rollers = new Map();
  const reveal = createReveal(body);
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
    const roll = rollers.get(key);
    if (roll) {
      roll(t);
      return;
    }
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
  const kv = (label, key, extra = "", from = null) =>
    el("div", { class: "kv" },
      el("span", { class: "kv-label" }, el("span", { text: label }), from ? el("i", { class: `prov ${from}`, "data-tip": PROVENANCE[from] }, el("span", { class: "visually-hidden", text: `(${from})` })) : null),
      v(key, `kv-value ${extra}`.trim()));
  const plate = (title, ...rows) => el("div", { class: "plate" }, title ? el("h4", { text: title }) : null, ...rows);
  const wide = (node) => (node.classList.add("wide"), node);
  const readout = (label, key, unit, tip) => {
    const n = v(key, "num");
    rollers.set(key, createRoller(n));
    return el("div", { class: "readout", "data-tip": tip }, el("div", { class: "r-label", text: label }), el("div", { class: "r-value" }, n, unit ? el("span", { class: "unit", text: unit }) : null));
  };

  const sections = [];
  function section(id, title, lede, ...content) {
    const s = el("section", { class: "sec", id: `sec-${id}` }, el("h3", { text: title }), lede ? el("p", { class: "lede", text: lede }) : null, ...content);
    for (const n of s.querySelectorAll(".plate, .path-node, .verdict, .readout, .meters, .pacing-notes, h3")) reveal(n);
    const hint = v(`hint-${id}`, "nav-hint");
    const b = el("button", { class: "nav-item", "data-sec": id }, el("span", { text: title }), hint);
    b.style.setProperty("--i", String(sections.length));
    b.addEventListener("click", () => s.scrollIntoView({ block: "start", behavior: reducedMotion() ? "auto" : "smooth" }));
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
  const legend = () =>
    el("p", { class: "prov-legend" }, ...Object.entries(PROVENANCE).map(([k, text]) => el("span", { "data-tip": text }, el("i", { class: `prov ${k}`, "aria-hidden": "true" }), k)));

  section(
    "path",
    "Signal path",
    "Every stage this player can see between the file and the output. The path is bit-perfect only when nothing on the way resamples, mixes, scales or shortens the samples. What a sound server, Bluetooth link or DAC does after that is out of its sight.",
    el("div", { class: "path" }, pathNode("File", "n-file"), pathNode("Decoder", "n-dec"), pathNode("Buffer", "n-buf"), pathNode("Output", "n-out"), pathNode("Device", "n-dev")),
    el("div", { class: "verdict" }, v("verdict-led", "led"), el("div", {}, el("strong", {}, v("verdict-title", "verdict-title")), el("ul", { id: "verdict-notes" }))),
    legend()
  );

  const levelCv = canvas(236);
  const specCv = canvas(236);
  const corrCv = canvas(30);
  const histCv = canvas(150);
  const beatCv = canvas(170);
  const meters = createMeters({ levels: levelCv, spectrum: specCv, correlation: corrCv, history: histCv, rhythm: beatCv });
  section(
    "levels",
    "Levels and loudness",
    "Measured on the decoded signal, before volume and before any rate conversion: sample peak and plain RMS (a full-scale sine reads −3.0 dBFS), EBU R128 loudness over what has actually played, and the live spectrum. With more than two channels, the first two are measured.",
    el("div", { class: "meters" }, levelCv, specCv),
    el("div", { class: "meter-readouts" },
      readout("Momentary", "r-m", "LUFS", "K-weighted loudness of the last 400 ms"),
      readout("Short-term", "r-s", "LUFS", "K-weighted loudness of the last 3 seconds"),
      readout("Integrated", "r-i", "LUFS", "Gated loudness of everything played so far (BS.1770)"),
      readout("Loudness range", "r-lra", "LU", "Spread of the short-term loudness (EBU Tech 3342). Not the dynamic range of the format, nor a DR score"),
      readout("Sample peak left", "r-pl", "dBFS", "Highest sample of the last 1.5 seconds"),
      readout("Sample peak right", "r-pr", "dBFS", "Highest sample of the last 1.5 seconds"),
      readout("Crest factor", "r-crest", "dB", "Sample peak over RMS, within one analysis step"),
      readout("Correlation", "r-corr", "", "+1 both channels alike, 0 unrelated, −1 opposite")
    ),
    el("div", { class: "grid two" },
      plate("Stereo correlation", corrCv, el("p", { class: "lede", style: "font-size:12px;margin-top:8px", text: "+1 means both channels carry the same signal, 0 that they are unrelated. Staying below 0, parts of the mix cancel when summed to mono." })),
      plate("Short-term loudness, last 60 seconds", histCv)
    ),
    el("div", { class: "grid two" },
      plate("Track loudness",
        kv("Integrated", "l-i", "", "measured"),
        kv("Loudness range", "l-lra", "", "measured"),
        kv("Max momentary", "l-mm", "", "measured"),
        kv("Max short-term", "l-ms", "", "measured"),
        kv("Peak to loudness ratio", "l-plr", "", "calculated"),
        kv("Heard so far", "l-meas", "", "measured")),
      plate("Peaks",
        kv("Sample peak, left and right", "l-sp", "", "measured"),
        kv("True peak, left and right", "l-tp", "", "measured"),
        kv("Headroom to 0 dBTP", "l-head", "", "calculated"),
        kv("Samples at full scale", "l-clip", "", "measured"),
        kv("Gain to −14 LUFS", "l-g14", "", "calculated"),
        kv("Gain to −23 LUFS", "l-g23", "", "calculated"))
    )
  );

  section(
    "source",
    "Source",
    "What the file holds and what the decoder makes of it. A higher sample rate extends the range of frequencies a file can carry, and more bits lower its noise floor; neither says how well it was recorded.",
    el("div", { class: "grid two" },
      plate("Format",
        kv("Container", "s-cont", "", "reported"),
        kv("Codec", "s-codec", "", "reported"),
        kv("Compression", "s-kind", "", "reported"),
        kv("Sample rate", "s-rate", "", "reported"),
        kv("Bit depth", "s-bits", "", "reported"),
        kv("Channels", "s-ch", "", "reported"),
        kv("Average bitrate", "s-br", "", "reported")),
      plate("Decoded",
        kv("Decoder output", "s-dec", "", "measured"),
        kv("As uncompressed PCM", "s-pcm", "", "calculated"),
        kv("Size against PCM", "s-ratio", "", "calculated"),
        kv("Highest frequency it can hold", "s-nyq", "", "calculated"),
        kv("Dynamic range of its word length", "s-dr", "", "calculated")),
      wide(plate("File",
        kv("Name", "s-name"),
        kv("Size", "s-size"),
        kv("Duration", "s-dur"),
        kv("Frames", "s-frames"),
        kv("Location", "s-path", "mono"))))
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
    isPhone
      ? "The stream the engine opened. Android mixes every app's sound and sends it to the speaker, headphones or Bluetooth itself; change which in the phone's volume panel. Where the output runs at another sample rate than the file, Android converts it, and doesn't say so. Bluetooth headphones get the sound encoded once more, usually lossily."
      : "The stream the engine opened, and every output the audio host can see. Bluetooth headphones get the sound encoded once more after the mixer, usually lossily, and the system doesn't tell this player with which codec. No sound? Pick the output your speakers or DAC are on. Automatic follows the system's sound server (PipeWire or PulseAudio) when there is one. hw: devices bypass every mixer.",
    isPhone ? null : plate(null, exclusiveSwitch, kv("Exclusive status", "o-excl")),
    el("div", { class: "grid two" },
      plate("Stream",
        kv("Audio host", "o-host", "", "reported"),
        kv("Device", "o-dev", "", "reported"),
        kv("Mode", "o-tier"),
        kv("Sample rate", "o-rate"),
        kv("Channels", "o-ch"),
        kv("Sample format", "o-fmt"),
        kv("Rate conversion", "o-src"),
        kv("Dither", "o-dither"),
        kv("Asked for per callback", "o-buf", "", "measured"),
        kv("Volume", "o-vol"),
        kv("Sound cards running now", "o-hw", "", "reported")),
      isPhone ? null : plate("Play through", deviceList, el("div", { class: "device-foot" }, deviceRefresh)))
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
        kv("Decode and analysis speed", "e-rtf", "", "measured"),
        kv("Decode finished", "e-fin"),
        kv("Damaged packets", "e-err", "", "measured")),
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
        kv("Analysed ahead", "a-lead"),
        kv("Beat judged ahead", "a-beatlead")),
      plate("What the visuals hear",
        kv("Lows", "a-bass"),
        kv("Mids", "a-mid"),
        kv("Highs", "a-treble"),
        kv("Change in the sound", "a-change"),
        kv("Temperament", "a-temper", "", "estimated"),
        kv("Standout hit", "a-big"),
        kv("Spectrum reference", "a-ref"))),
    plate("Rhythm, last 8 seconds",
      beatCv,
      el("p", { class: "lede", style: "font-size:12px;margin:8px 0 14px", text: "A dot is an onset, a line a beat, a ring a hit strong enough to shake the camera. The area below is how sure the engine is of the beat, gray while it isn't following one. Without a beat, nothing on stage moves in time." }),
      el("div", { class: "grid two flat" },
        el("div", {},
          kv("Beat", "a-lock"),
          kv("Tempo", "a-tempo", "", "estimated"),
          kv("Confidence", "a-sure", "", "estimated")),
        el("div", {},
          kv("Phase", "a-phase"),
          kv("Last beat", "a-last"),
          kv("Onsets, lows to highs", "a-hits"))))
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
      candle: "Brass and lamplight, the piano's own",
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
  if (isPhone) {
    const auto = el("button", { role: "radio", "data-v": "0", text: "Auto" });
    auto.addEventListener("click", () => (prefs.frameDivisor = 0));
    frameRateControl.querySelector(".segmented").prepend(auto);
    auto.setAttribute("aria-checked", String(!prefs.frameDivisor));
    frameRateControl.querySelector(".c-help").textContent = "Auto aims for 60 a second, which keeps the phone cool. Match the display for the smoothest motion.";
  }
  let labelledHz = -1;
  function syncFrameRateLabels() {
    if (audio.displayHz === labelledHz) return;
    labelledHz = audio.displayHz;
    frameRateControl.querySelectorAll(".segmented button").forEach((b) => {
      const d = Number(b.dataset.v);
      if (!d) return;
      b.textContent = labelledHz ? `${Math.round(labelledHz / d)} fps` : d === 1 ? "Display" : `1/${d}`;
    });
  }

  const resetBtn = el("button", { class: "ghost-btn", text: "Reset visuals to defaults" });
  resetBtn.addEventListener("click", resetVisualPrefs);

  // Theme cards: each previews its look in miniature.
  function themes() {
    const wrap = el("div", { class: "themes", role: "radiogroup", "aria-label": "Theme" });
    const cards = [
      ["lacquer", "Lacquer", "A grand piano floating round the cover, its keys going down and coming up with the music."],
      ["dot", "Dot", "A white LED matrix with one red, refreshed row by row."],
      ["chrome", "Chrome", "Liquid silver in a black studio, swelling, dripping and running together."],
      ["ton618", "TON 618", "A black hole, slow and enormous, its burning disk bent round it by gravity."],
      ["phosphor", "Phosphor", "A laboratory oscilloscope: one beam draws the stereo signal, and the cover, on glass that goes on glowing."],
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
  // Controls that only some themes have (keys, space-separated); CSS hides
  // them in the others.
  const only = (theme, node) => {
    node.dataset.for = theme;
    return node;
  };

  const sceneDetail = (help) => segmented("sceneDetail", "Scene detail", help, [[0.5, "Half"], [0.75, "Three quarters"], [1, "Full"]]);
  const pct = (x) => `${Math.round(x * 100)}%`;
  // A band's plate, headed by a dot in that band's live palette color.
  const bandPlate = (band, title, ...rows) =>
    el("div", { class: "plate band", "data-band": band }, el("h4", {}, el("span", { class: "band-dot", "aria-hidden": "true" }), el("span", { text: title })), ...rows);

  section(
    "visuals",
    "Visuals",
    null,
    el("p", { class: "lede", text: `Each part of the spectrum lights its own plane: lows the far panel and the ring around the cover, mids the equalizer, highs the lace and the sparkle nearest to you. The themes share one stage; what it's made of, how it moves and how it takes the music are their own.${isPhone ? "" : " Press T to switch."}` }),
    plate("Theme", themes()),
    only("lacquer", plate("Light", swatches())),
    only("chrome", plate("Studio",
      slider("chromeKey", "Softboxes", "How bright the lamps are that the metal mirrors.", 0.4, 1.6, 0.05, pct),
      slider("chromeFlow", "Flow", "How far the metal swells and wanders on its own.", 0, 2, 0.05, pct),
      toggle("chromeWall", "Metal pool", "A sheet of dark metal standing behind the stage; kicks roll swells across it."),
      toggle("chromeGlints", "Glints", "Short crosses of light off the hottest reflections; the highs light them."),
      sceneDetail("Resolution of the metal and how often it mirrors itself. Lower it on a small graphics chip."))),
    only("ton618", plate("Black hole",
      slider("tonLens", "Lensing", "How hard the hole bends the light passing it.", 0, 1.5, 0.05, pct),
      slider("tonTilt", "Disk tilt", "How far the disk leans toward you.", 2, 20, 1, (x) => `${Math.round(x)}°`),
      slider("tonBeaming", "Beaming", "How much brighter the side turning toward you is.", 0, 1, 0.05, pct),
      toggle("tonStars", "Stars", "The sky behind it, bent on its way past."),
      sceneDetail("Resolution of the disk and how finely light is followed through it. Lower it on a small graphics chip."))),
    only("phosphor", plate("Instrument",
      segmented("phosphorTube", "Tube", "What the coating glows.", Object.entries(TUBES).map(([key, t]) => [key, t.name])),
      slider("phosphorPersist", "Persistence", "How long a trace goes on glowing.", 0.05, 1.5, 0.05, (x) => `${x.toFixed(2)} s`),
      slider("phosphorScan", "Scanlines", null, 0, 1, 0.05, pct),
      toggle("phosphorFigures", "Stereo figures", "Left against right on the far tube, one figure each for lows, mids and highs."),
      toggle("phosphorSweep", "Triggered sweeps", "Each hit sends a bright beam across the screens."),
      toggle("phosphorGrid", "Graticule", "Grids and scales."),
      toggle("phosphorColor", "Cover in color", "Shows the cover in its own colors instead of the tube's."))),
    el("div", { class: "grid three" },
      bandPlate("low", "Lows",
        slider("lowGain", "Response", "Kick and bass, 30–150 Hz.", 0, 2, 0.05, pct),
        toggle("dotRing", "Bass ring", "Around the cover, reaching outward as the low bands grow."),
        toggle("dotRipples", "Kick ripples", "Each kick rolls a ring outward behind the stage."),
        toggle("dotEcho", "Spectrum echo", "The last two seconds of the spectrum roll outward behind the stage, lows at the bottom, highs at the top."),
        toggle("dotClock", "Clock", "Time into the track, at the back. The colon blinks with the kicks and the beat.")),
      bandPlate("mid", "Mids",
        slider("midGain", "Response", "Voices and instruments, 150 Hz–2.5 kHz.", 0, 2, 0.05, pct),
        toggle("dotEq", "Equalizer", "Either side of the cover, mirrored."),
        toggle("cameraPunch", "Camera punch", "Kicks and hits move the camera, as much as suits the theme: most in Dot, hardly at all in Lacquer.")),
      bandPlate("high", "Highs",
        slider("highGain", "Response", "Cymbals and air, 2.5–16 kHz.", 0, 2, 0.05, pct),
        toggle("dotSparkle", "Near sparkle", "Out-of-focus lights in front of everything; hi-hats light them."),
        toggle("dotLace", "Lace", "A fine ring outside the others whose thread is the top of the spectrum."),
        toggle("sparks", "Particles", "Burst off the ring on big hits and off each finished lyric line."))),
    el("div", { class: "grid two" },
      plate("Response",
        slider("intensity", "Intensity", "Scales every effect at once.", 0, 1.5, 0.05, pct),
        frameRateControl,
        segmented("renderScale", "Render resolution", "Automatic lowers resolution just enough to hold the frame rate, and raises it again when there's headroom.", [["auto", "Auto"], [0.5, "50%"], [0.75, "75%"], [1, "100%"]])),
      plate("Surface and motion",
        toggle("parallax", "Pointer parallax", "The scene turns to follow the pointer, and drifts on its own when the pointer rests."),
        slider("parallaxDepth", "Parallax depth", "How far it turns.", 0, 2, 0.05, pct),
        slider("dotRelief", "Relief", "How far each layer rises toward you as it lights.", 0, 2, 0.05, pct),
        toggle("edgeWaves", "Edge waves", "A line round the window's edge with waves always running along it. Kicks swell them, voices and instruments ripple them, hi-hats make them shimmer."),
        slider("edgeStrength", "Edge wave strength", "How high they rise and how plainly the line is drawn.", 0, 2, 0.05, pct),
        isPhone ? null : toggle("touch", "Play with the pointer", "Move over the stage, click it or draw on it, and the theme answers in its own way. The ring round the cover always turns the track."),
        only("dot", toggle("dotColumns", "Light columns", "Raised dots trail beads back to their panel, so height shows from any angle.")),
        toggle("dotTrails", "Afterglow", "Bright parts leave a fading trace that drifts outward."),
        toggle("dotAir", "Atmosphere", "Light hangs in the air and streams past the stage."),
        toggle("bloom", "Bloom"),
        only("chrome ton618", toggle("aberration", "Ripple lens", "Each kick's ripple bends the picture as it passes.")),
        only("lacquer", toggle("backdrop", "Cover backdrop", "The cover's colors, faint in the polish of the open lid.")))),
    el("div", { class: "grid two" },
      plate("Interface",
        toggle("autoHideChrome", "Hide controls while listening", isPhone ? "Controls fade after a few seconds without input." : "Left alone, the controls draw in to a small pill, then melt away. Any movement brings them back."),
        isPhone ? toggle("keepAwake", "Keep the screen on", "While music plays and the player is showing.") : null,
        toggle("showFps", "Frame rate overlay")),
      plate("Defaults", el("p", { class: "lede", style: "margin:0 0 12px", text: "Restores palette, intensity, band response and every layer. Theme, volume, library and lyrics settings stay as they are." }), resetBtn))
  );

  const fmtOffset = (x) => (Math.abs(x) < 0.001 ? "As tagged" : `${x > 0 ? "+" : "−"}${Math.abs(x).toFixed(2)} s`);
  section(
    "lyrics",
    "Lyrics",
    `Lines come from a .lrc file beside the track, then the file's own tags, then an online lookup. Timed lyrics light up as they're sung; ${isPhone ? "tap" : "click"} a line to jump to it.`,
    el("div", { class: "grid two" },
      plate("Reader",
        toggle("lyrics", "Show lyrics", isPhone ? "Also beside the play button." : "Also on the title bar, or press Y."),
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
    ["D", "Discover"],
    ["Y", "Lyrics"],
    ["T", "Theme"],
    ["S", "System"],
    ["F", "Full screen"],
    ["Esc", "Close panels"],
  ];
  if (!isPhone) section("keys", "Shortcuts", null, plate(null, el("div", { class: "keys" }, ...keys.flatMap(([k, d]) => [el("span", {}, ...k.split(" ").map((x) => el("kbd", { text: x, "data-k": x }))), el("span", { text: d })]))));

  // One marker slides between the entries of the nav and of each choice.
  const placeNav = createGlider(nav, ".nav-item.active");
  const gliders = [...body.querySelectorAll(".segmented")].map((g) => createGlider(g, '[aria-checked="true"]'));
  onPrefChange(() => requestAnimationFrame(() => gliders.forEach((place) => place())));

  // Pressing a key lights its cap in the shortcut list.
  const KEYCAPS = { " ": "Space", ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", Escape: "Esc" };
  const caps = [...body.querySelectorAll("kbd[data-k]")];
  const onKey = (e) => {
    if (!open && e.type === "keydown") return;
    const name = KEYCAPS[e.key] ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key);
    for (const c of caps) if (c.dataset.k === name) c.classList.toggle("down", e.type === "keydown");
  };
  window.addEventListener("keydown", onKey);
  window.addEventListener("keyup", onKey);

  // Highlight the section in view.
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        for (const s of sections) {
          s.b.classList.toggle("active", s.s === e.target);
          if (s.s === e.target) s.b.setAttribute("aria-current", "true");
          else s.b.removeAttribute("aria-current");
        }
        placeNav();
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
    const declaredRate = s ? s.declared_sample_rate ?? s.sample_rate : 0;
    const bitrate = s ? `${s.bitrate_estimated ? "about " : ""}${Math.round(s.bitrate_kbps)} kbps` : "";
    set("n-file-s1", s ? [bitsName(s) || "Lossy", fmtRate(declaredRate)].join(", ") : "No file");
    set("n-file-s2", s ? `${fmtBytes(s.file_size)}, ${bitrate}` : "");
    set("n-dec-big", s ? fmtRate(s.sample_rate) : "–");
    set("n-dec-s1", s ? `32-bit float, ${channelsName(s.channels)}` : "");
    set("n-dec-s2", s ? s.codec_long : "");
    const fillPct = e.ring_capacity_frames ? (e.ring_fill_frames / e.ring_capacity_frames) * 100 : 0;
    set("n-buf-big", o ? `${fillPct.toFixed(0)}%` : "–");
    set("n-buf-s1", o ? `${(e.ring_fill_frames / (o?.sample_rate || 1)).toFixed(2)} s of ${e.ring_seconds} s` : "");
    set("n-buf-s2", o ? `${fmtInt(e.underruns)} ${e.underruns === 1 ? "underrun" : "underruns"}` : "");
    set("n-out-big", o ? (o.tier === "exclusive" ? "Exclusive" : "Shared") : "–");
    set("n-out-s1", o ? `${o.resampled_from ? `Resampled to ${fmtRate(o.sample_rate)}` : fmtRate(o.sample_rate)}, ${o.sample_format}` : "");
    set("n-out-s2", o ? `${channelsName(o.channels)}, ${d.volume < 1 ? `volume ${Math.round(d.volume * 100)}%` : "unity gain"}` : "");
    set("n-dev-big", o ? o.device : "–");
    set("n-dev-s1", o ? o.host : "");
    set("n-dev-s2", o ? `${e.callback_frames} frames at a time` : "");
    const nodes = body.querySelectorAll(".path-node");
    nodes[3]?.classList.toggle("warn", d.verdict === "altered");
    nodes[3]?.classList.toggle("shared", d.verdict === "shared" || d.verdict === "unverified");
    const verdict = verdictOf(d);
    vals.get("verdict-led").className = `led ${verdict.led}`;
    if (vals.get("verdict-title").textContent !== verdict.title) replay(body.querySelector(".verdict"), "changed");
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
    const pair = (p) => p.map((x) => fmtDb(x)).join(" / ");
    const truePeak = Math.max(...l.true_peak_dbtp.map((x) => (Number.isFinite(x) ? x : -Infinity)));
    set("l-sp", `${pair(l.sample_peak_dbfs)} dBFS`);
    set("l-tp", `${pair(l.true_peak_dbtp)} dBTP`, truePeak > 0 ? "warn" : "");
    set("l-head", Number.isFinite(truePeak) ? `${(-truePeak).toFixed(1)} dB` : null, truePeak > 0 ? "warn" : "");
    // Reaching full scale isn't proof of clipping, so it's a caution.
    set("l-clip", fmtInt(l.clipped_samples), l.clipped_samples > 0 ? "warn" : "ok");
    const g = (target) => (Number.isFinite(l.integrated_lufs) ? `${(target - l.integrated_lufs >= 0 ? "+" : "")}${(target - l.integrated_lufs).toFixed(1)} dB` : "–");
    set("l-g14", g(-14));
    set("l-g23", g(-23));
    set("r-i", fmtDb(l.integrated_lufs));
    set("r-lra", l.loudness_range_lu.toFixed(1));

    // source
    set("s-cont", s?.container);
    set("s-codec", s ? `${s.codec_long} (${s.codec})` : null);
    set("s-kind", s ? (!s.lossless ? "Lossy: some of the original is discarded" : s.codec.startsWith("pcm") ? "None: uncompressed PCM" : "Lossless: unpacks to the original samples") : null);
    set("s-rate", s ? fmtRate(declaredRate) : null);
    set("s-bits", s ? bitsName(s) || (s.lossless ? "Not declared" : "None: lossy codecs don't have one") : null);
    set("s-ch", s ? channelsName(s.channels) : null);
    set("s-br", s ? `${bitrate}${s.bitrate_estimated ? ", from the file's size" : ""}` : null);
    set("s-dec", s ? `32-bit float, ${fmtRate(s.sample_rate)}${s.declared_sample_rate ? ` (file declares ${fmtRate(declaredRate)}; HE-AAC's upper band isn't decoded)` : ""}` : null, s?.declared_sample_rate ? "warn" : "");
    // For a lossy file the comparison is with 16-bit PCM, the usual source.
    const pcmBits = s?.bits_per_sample ?? 16;
    const pcmKbps = s ? (declaredRate * s.channels * pcmBits) / 1000 : 0;
    set("s-pcm", s ? `${fmtInt(pcmKbps)} kbps${s.bits_per_sample ? "" : " at 16-bit"}` : null);
    set("s-ratio", s && s.bitrate_kbps ? `${((s.bitrate_kbps / pcmKbps) * 100).toFixed(0)}%` : null);
    set("s-nyq", s ? `${fmtRate(s.sample_rate / 2)} (half the sample rate)` : null);
    set("s-dr", !s?.bits_per_sample ? (s ? "Doesn't apply to lossy codecs" : null) : s.float ? "Floating point: far beyond any converter" : `${(6.0206 * s.bits_per_sample + 1.761).toFixed(0)} dB in theory`);
    set("s-name", s?.file_name);
    set("s-size", s ? fmtBytes(s.file_size) : null);
    set("s-dur", s ? fmtTime(s.duration_secs) : null);
    set("s-frames", s ? fmtInt(s.total_frames) : null);
    set("s-path", s?.path);
    vals.get("s-path").title = s?.path ?? "";

    // output
    set("o-host", o?.host);
    set("o-dev", o?.device);
    set("o-tier", o?.tier_detail, o?.tier === "exclusive" ? "ok" : "");
    set("o-rate", o ? (o.resampled_from ? `${fmtRate(o.sample_rate)}, resampled from ${fmtRate(o.resampled_from)}` : fmtRate(o.sample_rate)) : null, o?.resampled_from ? "warn" : "");
    set("o-ch", o ? channelsName(o.channels) : null);
    set("o-fmt", o?.sample_format);
    set("o-src", !o ? null : d.resampler ? `${fmtRate(o.resampled_from)} to ${fmtRate(o.sample_rate)}, ${d.resampler}` : "None in this player", d.resampler ? "warn" : "");
    set("o-dither", !o ? null : d.truncated ? "None: extra bits are truncated" : "None needed: no bits are dropped here", d.truncated ? "warn" : "");
    set("o-hw", d.hardware.length ? d.hardware.map((h) => `${h.card}: ${h.format.replace(/_[LB]E$/, "")}, ${fmtRate(h.rate)}, ${channelsName(h.channels)}`).join("; ") : platform && platform.os !== "linux" ? "Not reported on this system" : "None reported");
    set("o-buf", o ? `${e.callback_frames} frames, ${e.callback_ms.toFixed(2)} ms` : null);
    set("o-vol", d.volume === 1 ? "100%, samples unscaled" : d.volume ? `${Math.round(d.volume * 100)}%, ${linToDb(d.volume).toFixed(1).replace("-", "−")} dB in software` : "Muted", d.volume < 1 ? "warn" : "");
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
    set("a-beatlead", `${a.beat_lead_secs.toFixed(1)} s`);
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
    set("hint-visuals", { dot: "Dot", chrome: "Chrome", ton618: "TON 618", phosphor: "Phosphor" }[prefs.theme] ?? PALETTES[prefs.palette]?.name ?? "");
    set("hint-lyrics", !prefs.lyrics ? "Off" : lyrics.status === "ready" ? (lyrics.doc.synced ? "Timed" : "Plain") : lyrics.status === "loading" ? "Looking" : "");
    // An empty hint takes no room.
    for (const s of sections) vals.get(`hint-${s.id}`).hidden = vals.get(`hint-${s.id}`).textContent === "–";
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
    set("g-dpr", `${Math.round(st.scale * 100)}%${auto ? " (automatic)" : ""}${st.level ? `, ${st.level} of 3 costly layers resting` : ""} of ${(Math.min(window.devicePixelRatio || 1, st.maxDpr ?? 2)).toFixed(2)}× pixels`);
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
    set("a-change", `${(audio.change * 100).toFixed(0)}%`);
    set("a-lock", !audio.playing ? null : audio.beatLocked ? "Following" : "None found", audio.beatLocked ? "ok" : "");
    set("a-tempo", audio.beatLocked ? `${audio.tempoBpm.toFixed(1)} BPM` : null);
    set("a-sure", audio.playing ? `${(audio.beatConfidence * 100).toFixed(0)}%` : null);
    set("a-phase", audio.beatLocked ? audio.beatPhase.toFixed(2) : null);
    const { beat } = meters;
    set("a-last", audio.beatLocked && beat.count ? `${(beat.strength * 100).toFixed(0)}%, ${beat.ago.toFixed(1)} s ago` : null);
    set("a-hits", Array.from(audio.onsetPulse, (o) => Math.round(o * 9)).join(" "));
    set("a-temper", `${(audio.temperament * 100).toFixed(0)}% ${audio.temperament < 0.35 ? "calm" : audio.temperament < 0.65 ? "lively" : "intense"}`);
    set("a-big", audio.bigHit > 0.05 ? `${(audio.bigHit * 100).toFixed(0)}%` : "None");
    const ref = Math.max(...audio.spectrumDb);
    set("a-ref", Number.isFinite(ref) && ref > -84 ? `${ref.toFixed(1)} dBFS loudest band` : "–");

    set("r-m", fmtDb(audio.momentaryLufs));
    set("r-s", fmtDb(audio.shortTermLufs));
    set("r-pl", fmtDb(linToDb(meters.hold[0].v)));
    set("r-pr", fmtDb(linToDb(meters.hold[1].v)));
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

  // ------------------------------------------------------------ outputs
  function deviceKind(name) {
    if (name === "pipewire" || name === "pulse") return "Sound server";
    if (name === "default") return "ALSA default";
    if (name.startsWith("plughw:")) return "Exclusive, ALSA converts";
    if (name.startsWith("hw:")) return "Exclusive";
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
    document.body.classList.toggle("system-open", open);
    sheet.setAttribute("aria-hidden", String(!open));
    if (open) {
      placeNav();
      gliders.forEach((place) => place());
      refreshDevices();
      setDiagnostics(diag);
      liveText();
    }
  }

  function frame(dt) {
    if (!open) return;
    const pal = themeColors(prefs.theme, prefs.palette, audio.temperament);
    syncBandColors(pal);
    meters.frame(pal, dt);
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
