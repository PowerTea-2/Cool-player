// Import: brings the audio at a link the user has into the library. The user
// pastes the link, inspects it, settles on a format, and starts it; nothing
// is downloaded before that last step.

import { invoke, listen } from "../../bridge.js";
import { isPhone } from "../../phone.js";
import { el, fmtTime, fmtRate, fmtBytes, channelsName } from "../format.js";
import { createGlider, grow, shrink } from "../motion.js";

const CODECS = { mp3: "MP3", aac: "AAC", opus: "Opus", vorbis: "Vorbis", flac: "FLAC", alac: "ALAC", "ac-3": "AC-3", "ec-3": "E-AC-3" };
const codecName = (c) => (!c ? null : CODECS[c] ?? (c.startsWith("pcm") ? "PCM" : c.toUpperCase()));
const QUALITIES = [
  ["best", "Best", "LAME's best variable bitrate."],
  ["kbps320", "320 kbps", "Constant 320 kbps: the largest file, rarely better than Best."],
  ["kbps192", "192 kbps", "Constant 192 kbps: a smaller file."],
];
const STAGES = { waiting: "Waiting", downloading: "Downloading", converting: "Converting", adding: "Adding to the library", duplicate: "Already in your library", cancelled: "Cancelled" };
const OVER = ["done", "duplicate", "failed", "cancelled"];
const said = (err) => err?.message ?? String(err);

export function createImport(room, { toast, onImported, onProgress, folder }) {
  if (isPhone) {
    room.append(el("div", { class: "empty" }, el("div", { class: "empty-disc", "aria-hidden": "true" }), el("strong", { text: "Import needs a computer" }), el("p", { text: "It works through yt-dlp, a separate program that Android doesn't let apps run. Import on Windows or Linux, then copy the files to this phone." })));
    return { focus() {} };
  }

  // ------------------------------------------------------------- the link
  const input = el("input", { type: "text", inputmode: "url", placeholder: "Paste a link", autocomplete: "off", spellcheck: "false", "aria-label": "Link to import", "aria-describedby": "import-note" });
  const paste = el("button", { class: "ghost-btn small", text: "Paste" });
  const inspect = el("button", { class: "ghost-btn solid", text: "Inspect" });
  const note = el("p", { class: "import-note", id: "import-note", role: "status" });
  const setup = el("div", { class: "import-setup" });
  const card = el("div", { class: "import-card" });
  const queue = el("div", { class: "import-queue" });
  const foot = el("p", { class: "import-foot" });
  room.append(
    el("div", { class: "import-link" }, el("label", { class: "search" }, input, paste), inspect),
    note,
    el("div", { class: "discover-scroll" }, setup, card, queue, foot)
  );

  let tools = null;
  let looking = 0; // counts inspections; 0 while none is under way
  let turns = 0;

  function tell(text = "", bad = false) {
    note.textContent = text;
    note.classList.toggle("bad", bad);
    input.setAttribute("aria-invalid", String(bad));
  }
  function check(url) {
    if (!url) return "Paste a link first.";
    if (/\s/.test(url)) return "That isn't one single link.";
    try {
      return /^https?:$/.test(new URL(url).protocol) ? "" : "Only links that start with https:// or http:// can be imported.";
    } catch {
      return "That isn't a complete link. It should start with https://";
    }
  }
  function sync() {
    inspect.textContent = looking ? "Stop" : "Inspect";
    inspect.disabled = !looking && !tools?.ytdlp;
  }

  input.addEventListener("input", () => {
    const url = input.value.trim();
    tell(url && url.length > 8 ? check(url) : "", Boolean(url) && url.length > 8 && Boolean(check(url)));
  });
  input.addEventListener("keydown", (e) => e.key === "Enter" && !looking && look());
  paste.addEventListener("click", async (e) => {
    e.preventDefault();
    try {
      input.value = (await invoke("paste_text")).trim();
      const wrong = check(input.value);
      tell(wrong, Boolean(wrong));
    } catch {
      tell("The clipboard has no text in it.", true);
    }
    input.focus();
  });
  inspect.addEventListener("click", () => {
    if (!looking) return look();
    looking = 0;
    invoke("import_stop_inspecting").catch(() => {});
    card.replaceChildren();
    tell();
    sync();
  });

  async function look() {
    const url = input.value.trim();
    const wrong = check(url);
    if (wrong) return tell(wrong, true);
    if (!tools?.ytdlp) return;
    const mine = (looking = ++turns);
    tell("Asking what this link offers. Nothing is downloaded yet.");
    card.replaceChildren(el("div", { class: "skeleton", "aria-hidden": "true" }, ...[0, 1, 2].map((i) => el("div", { class: `skeleton-row${i ? "" : " head"}`, style: `--i:${i}` }, el("i"), el("b"), el("em")))));
    sync();
    try {
      const found = await invoke("import_inspect", { url });
      if (mine !== looking) return;
      tell();
      offer(found);
    } catch (err) {
      if (mine !== looking) return;
      tell();
      card.replaceChildren(problem(err, err?.retry === false ? null : look));
    }
    looking = 0;
    sync();
  }

  function problem(err, again) {
    return el("div", { class: "plate import-problem", role: "alert" },
      el("p", { text: said(err) }),
      err?.detail ? el("p", { class: "import-detail", text: err.detail }) : null,
      again ? el("button", { class: "ghost-btn small", text: "Try again", onclick: () => again() }) : null);
  }

  // ------------------------------------------------- what the link offers
  function segmented(label, options, onPick) {
    const group = el("div", { class: "segmented", role: "radiogroup", "aria-label": label });
    const pick = (value) => {
      for (const b of group.querySelectorAll("button")) b.setAttribute("aria-checked", String(b.dataset.v === value));
      glide();
      onPick(value);
    };
    for (const [value, text, off] of options) {
      group.append(el("button", { role: "radio", "data-v": value, "aria-checked": "false", disabled: Boolean(off), title: off || null, text, onclick: () => pick(value) }));
    }
    const glide = createGlider(group, 'button[aria-checked="true"]');
    return { group, pick };
  }

  /** The properties a format has, and only those its page states. */
  function describe(f) {
    const parts = [
      f.lossless === true ? "Lossless" : f.lossless === false ? "Lossy" : null,
      f.bitrate_kbps && `${Math.round(f.bitrate_kbps)} kbps`,
      f.sample_rate && fmtRate(f.sample_rate),
      f.channels && channelsName(f.channels),
      f.size && `${f.size_estimated ? "about " : ""}${fmtBytes(f.size)}`,
      f.language,
      f.note,
    ].filter(Boolean);
    return parts.join(", ") || "The page says nothing more about it";
  }

  /** What saving `f` as `target` does to the sound. */
  function consequence(f, target) {
    const name = codecName(f.codec);
    if (target === "original") {
      if (!name) return "Kept as the file is, if the player can play it.";
      const needs = f.targets.find((t) => t.target === target).needs_ffmpeg;
      return `Stays ${name}, not encoded again.${needs ? " FFmpeg moves it into a file the library can read." : ""}`;
    }
    if (target === "mp3") {
      if (f.lossless === true) return "MP3 is lossy: this discards part of the original.";
      if (f.lossless === false) return `Encodes the ${name} again. Both are lossy, so a little more is lost.`;
      return "MP3 is lossy: this discards part of what the source has.";
    }
    if (f.codec?.startsWith("pcm_f")) return "Stores the samples as whole numbers of up to 24 bits, without lossy compression.";
    if (f.lossless === true) return "Lossless: the same samples in a smaller file than PCM.";
    return `Keeps the sound as it decodes, in a much larger file. What ${f.lossless === false ? `${name} left out` : "a lossy source left out"} doesn't come back.`;
  }

  function offer(found) {
    const page = { title: found.title, artist: found.artist ?? found.uploader ?? "", album: found.album ?? "" };
    const box = (key, label, help) => {
      const i = el("input", { type: "text", value: page[key], autocomplete: "off", spellcheck: "false" });
      return { key, i, node: el("label", { class: "import-field" }, el("span", { text: label }), i, help ? el("small", { text: help }) : null) };
    };
    const fields = [box("title", "Title"), box("artist", "Artist", !found.artist && found.uploader ? "The page names no artist. This is who uploaded it." : ""), box("album", "Album")];

    const cover = el("span", { class: "hit-art large", "aria-hidden": "true" });
    if (found.artwork) {
      const img = el("img", { src: found.artwork, alt: "", referrerpolicy: "no-referrer" });
      img.addEventListener("error", () => img.remove());
      cover.append(img);
    }
    const facts = [found.site, found.uploader && found.uploader !== page.artist ? `by ${found.uploader}` : null, found.duration_secs && fmtTime(found.duration_secs), found.license && `License: ${found.license}`].filter(Boolean).join(" · ");

    let format = null;
    let target = null;
    let quality = "best";
    const list = el("div", { class: "device-list", role: "radiogroup", "aria-label": "Source formats" });
    const saveAs = el("div", { class: "import-save" });
    for (const f of found.formats) {
      const name = [codecName(f.codec) ?? "Codec not stated", f.container === "webm" ? "WebM" : f.container.toUpperCase()];
      list.append(el("button", { class: "device", role: "radio", "aria-checked": "false", onclick: (e) => choose(f, e.currentTarget) },
        el("span", { class: "device-dot", "aria-hidden": "true" }),
        el("span", { class: "import-format" },
          el("span", { text: name[0] === name[1] ? name[0] : name.join(" in ") }),
          el("small", { text: describe(f) + (f.in_video ? ". May come with a video, which is then left out" : "") }))));
    }

    function choose(f, node) {
      format = f;
      for (const n of list.children) n.setAttribute("aria-checked", String(n === node));
      const off = (t) => (!t.needs_ffmpeg ? "" : !tools.ffmpeg ? "Needs FFmpeg" : t.target === "mp3" && !tools.ffmpeg.mp3 ? "This copy of FFmpeg can't make MP3" : "");
      const names = { original: "Original", mp3: "MP3", flac: "FLAC" };
      const help = el("p", { class: "import-help" });
      const more = el("div");
      const mp3 = segmented("MP3 quality", QUALITIES.map(([id, name]) => [id, name]), (v) => {
        quality = v;
        qualityHelp.textContent = QUALITIES.find((q) => q[0] === v)[2];
      });
      const qualityHelp = el("p", { class: "import-help" });
      const kinds = segmented("Save as", f.targets.map((t) => [t.target, names[t.target], off(t)]), (v) => {
        target = v;
        help.textContent = consequence(f, v);
        more.replaceChildren(...(v === "mp3" ? [mp3.group, qualityHelp] : []));
        if (v === "mp3") mp3.pick(quality);
      });
      const usable = f.targets.filter((t) => !off(t));
      saveAs.replaceChildren(el("h4", { text: "Save as" }), kinds.group, help, more);
      target = null;
      if (usable.length) kinds.pick(usable[0].target);
      else help.textContent = "The player can't play this format as it is, and converting it needs FFmpeg.";
      start.disabled = !target;
    }

    const start = el("button", { class: "ghost-btn solid", text: "Import to library" });
    start.addEventListener("click", async () => {
      const to = folder();
      if (!to) return tell("Choose a library folder first: imports are saved there.", true);
      // What the user typed counts over the file's own tags; what the page
      // said only fills in what the file doesn't say.
      const typed = {};
      const stated = { ...page, year: found.year };
      for (const { key, i } of fields) {
        const v = i.value.trim();
        if (v === page[key].trim()) continue;
        if (v) typed[key] = v;
        else stated[key] = null;
      }
      start.disabled = true;
      try {
        const job = await invoke("import_start", {
          request: { url: found.url, format_id: format.id, codec: format.codec, target, quality, page: stated, typed, duration_secs: found.duration_secs, folder: to },
        });
        card.replaceChildren();
        input.value = "";
        show(job);
        input.focus();
      } catch (err) {
        tell(said(err), true);
        start.disabled = false;
      }
    });

    card.replaceChildren(
      el("div", { class: "plate" },
        el("div", { class: "import-what" }, cover, el("div", { class: "import-fields" }, ...fields.map((f) => f.node))),
        el("p", { class: "import-facts", text: facts }),
        el("h4", { text: "Source format" }), list, saveAs,
        el("p", { class: "import-help import-to", text: folder() ? `Goes to ${folder()}` : "No library folder is chosen yet." }),
        el("div", { class: "import-go" }, el("p", { text: "Import only what you have the right to download. That a link works doesn't mean its owner allows it." }), start))
    );
    // The best one that can stay as it is, before one that must be encoded again.
    const asIs = found.formats.findIndex((f) => f.targets.some((t) => t.target === "original" && (!t.needs_ffmpeg || tools.ffmpeg)));
    const first = Math.max(0, asIs);
    choose(found.formats[first], list.children[first]);
  }

  // ------------------------------------------------------------- the queue
  const rows = new Map(); // id -> { node, job, update }

  function show(job) {
    const known = rows.get(job.id);
    // The answer to "start" can arrive after the first news of the job.
    if (known && job.stage === "waiting" && known.job.stage !== "waiting" && !OVER.includes(known.job.stage)) return;
    if (known) return known.update(job);
    const title = el("div", { class: "track-name" });
    const status = el("div", { class: "track-by" });
    const bar = el("i");
    const rail = el("div", { class: "import-rail", role: "progressbar", "aria-label": "Progress", "aria-valuemin": "0", "aria-valuemax": "100" }, bar);
    const actions = el("div", { class: "import-actions" });
    const node = el("div", { class: "import-job" }, el("div", { class: "import-job-text" }, title, status, rail), actions);
    const entry = { node, job: null, update };
    rows.set(job.id, entry);
    queue.prepend(node);
    grow(node);

    const act = (cmd, args = {}) => () => invoke(cmd, { id: job.id, ...args }).catch((err) => toast(said(err)));
    const button = (text, onclick) => el("button", { class: "ghost-btn small", text, onclick });
    function update(j) {
      const before = entry.job;
      entry.job = j;
      title.textContent = [j.artist, j.title].filter(Boolean).join(" – ");
      status.textContent = statusOf(j);
      status.title = j.problem?.detail ?? j.made?.path ?? j.twin ?? "";
      node.dataset.stage = j.stage;
      rail.hidden = OVER.includes(j.stage);
      rail.classList.toggle("busy", j.progress == null && j.stage !== "waiting");
      bar.style.transform = `scaleX(${(j.progress ?? 0).toFixed(3)})`;
      if (j.progress == null) rail.removeAttribute("aria-valuenow");
      else rail.setAttribute("aria-valuenow", String(Math.round(j.progress * 100)));
      const running = [...rows.values()].map((r) => r.job).filter((r) => r && !OVER.includes(r.stage));
      onProgress?.(running.length ? running.reduce((sum, r) => sum + (r.progress ?? 0), 0) / running.length : null);
      if (before?.stage === j.stage) return;
      const forget = button(j.stage === "done" ? "Clear" : "Dismiss", () => {
        act("import_forget")();
        rows.delete(j.id);
        shrink(node);
      });
      const buttons = !OVER.includes(j.stage)
        ? [button("Cancel", act("import_cancel"))]
        : j.stage === "duplicate"
          ? [button("Import anyway", act("import_retry", { anyway: true })), forget]
          : j.stage === "cancelled" || (j.stage === "failed" && j.problem?.retry)
            ? [button("Try again", act("import_retry", { anyway: false })), forget]
            : [forget];
      actions.replaceChildren(...buttons);
      if (j.stage === "done" && before) {
        toast(`Added ${j.title}`);
        onImported();
      }
    }
    update(job);
  }

  function statusOf(j) {
    if (j.stage === "failed") return j.problem?.message ?? "Failed";
    if (j.stage === "duplicate") return `${STAGES.duplicate}: ${j.twin.split(/[\\/]/).pop()}`;
    if (j.stage === "done") {
      // Read from the finished file, not from what was asked for.
      const m = j.made;
      return [
        `${m.converted ? "Converted to " : ""}${codecName(m.codec)}`,
        `${m.bitrate_estimated ? "about " : ""}${Math.round(m.bitrate_kbps)} kbps`,
        fmtRate(m.sample_rate),
        m.bits_per_sample && `${m.bits_per_sample}-bit`,
        channelsName(m.channels),
        fmtBytes(m.size),
      ].filter(Boolean).join(", ");
    }
    const parts = [STAGES[j.stage]];
    if (j.progress != null) parts.push(`${Math.round(j.progress * 100)}%`);
    if (j.stage === "downloading" && j.done_bytes) parts.push(j.total_bytes ? `${fmtBytes(j.done_bytes)} of ${fmtBytes(j.total_bytes)}` : fmtBytes(j.done_bytes));
    if (j.speed) parts.push(`${fmtBytes(j.speed)}/s`);
    return parts.join(", ");
  }

  // ------------------------------------------------------------- the tools
  function need(name, what, command) {
    const copy = el("button", { class: "ghost-btn small", text: "Copy", "aria-label": `Copy the command for ${name}` });
    copy.addEventListener("click", () => invoke("copy_text", { text: command }).then(() => toast("Command copied"), (err) => toast(`Couldn't copy: ${err}`)));
    return el("div", { class: "import-need" }, el("strong", { text: name }), el("p", { text: what }), el("div", { class: "import-command" }, el("code", { text: command }), copy));
  }
  async function findTools() {
    foot.textContent = "Looking for yt-dlp and FFmpeg…";
    try {
      tools = await invoke("import_tools");
    } catch (err) {
      foot.textContent = `Couldn't look for yt-dlp and FFmpeg: ${err}`;
      return;
    }
    const { ytdlp, ffmpeg } = tools;
    const needs = [];
    if (!ytdlp) needs.push(need("yt-dlp isn't installed", "Import works through it. It's a free program that doesn't come with the player. Install it by running this in a terminal:", tools.install_ytdlp));
    else if (ytdlp.old) needs.push(need(`yt-dlp is ${Math.round(ytdlp.age_days / 30)} months old`, "Sites change often, and an old version stops working with them. Update it with:", ytdlp.update));
    if (!ffmpeg) needs.push(need("FFmpeg isn't installed", "Without it, only formats the player can play as they are can be imported. For the others, and for MP3 or FLAC, install it with:", tools.install_ffmpeg));
    else if (!ffmpeg.mp3) needs.push(need("This FFmpeg can't make MP3", "It was built without LAME. The other formats work. A full build has it:", tools.install_ffmpeg));
    setup.replaceChildren(...(needs.length ? [el("div", { class: "plate" }, ...needs, el("button", { class: "ghost-btn small", text: "Check again", onclick: findTools }))] : []));
    foot.textContent = [ytdlp && `yt-dlp ${ytdlp.version}`, ffmpeg && `FFmpeg ${ffmpeg.version}`].filter(Boolean).join(", ");
    sync();
  }

  sync();
  listen("import-job", ({ payload }) => show(payload));
  invoke("import_jobs").then((jobs) => jobs.forEach(show), () => {});
  findTools();
  return { focus: () => input.focus() };
}
