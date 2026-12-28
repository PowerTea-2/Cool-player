// Lyrics, drawn inside the visualizer's scene so they take its light: the
// lows' pressure waves refract them, bloom catches the sung words, and a
// finished line sheds sparks into the highs' layer.
//
// Lines are rasterized on demand into slots of a single-channel glyph
// atlas (mipmapped: lines out of focus sample a blurrier level). Each
// line is one quad with its own springs for position, scale, brightness
// and focus, so a line change ripples down the column with a short
// stagger instead of the whole column jumping at once.

import { lyrics, lyricTime, lineAt, charProgress, gapAt } from "../lyrics.js";
import { isPhone } from "../phone.js";
import { audio } from "../audioState.js";
import { prefs } from "../prefs.js";

const MAX_ROWS = 4;
const SLOTS = 18;
const PAD = 48; // raster px around a line, so blurred mips don't reach the next slot
const RASTERS_PER_FRAME = 3;
const MIN_GAP_DOTS = 4.5;

function spring(s, target, k, c, dt) {
  const steps = Math.ceil(dt / 0.006);
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    s.v += ((target - s.x) * k - s.v * c) * h;
    s.x += s.v * h;
  }
}
const ease = (x, target, rate, dt) => x + (target - x) * (1 - Math.exp(-rate * dt));

export function createLyricsLayer(gl, { prog, vao, emitSpark }) {
  const raster = document.createElement("canvas");
  const rctx = raster.getContext("2d", { willReadFrequently: true });
  const live = document.getElementById("lyrics-live");
  const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const atlas = gl.createTexture();

  let fontReady = false;
  const FAMILY = `Archivo, "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif`;
  document.fonts?.load(`700 32px Archivo`).then(() => (fontReady = true), () => (fontReady = true));
  if (!document.fonts) fontReady = true;

  // Layout: rebuilt when the column, font size or text changes.
  let key = "";
  let fs = 0; // font size, CSS px
  let lh = 0; // row height, CSS px
  let rdpr = 1; // raster px per CSS px
  let slotW = 0;
  let slotH = 0;
  let cols = 1;
  let slotCount = 0;
  let lines = []; // [{ time, text, words }]
  let meta = []; // per line: { rows, scale, h, y } (CSS px, at scale 1)
  let synced = false;
  let docVersion = -1;
  const items = new Map(); // line index (or "status") -> item
  let slots = [];
  let current = -2;
  let statusText = "";
  const layerAlpha = { x: 0 };
  let lastLive = "";

  const fontAt = (px) => `700 ${px}px ${FAMILY}`;

  function setFont(px) {
    rctx.font = fontAt(px);
    if ("fontStretch" in rctx) rctx.fontStretch = "semi-expanded";
    if ("letterSpacing" in rctx) rctx.letterSpacing = `${(-0.01 * px).toFixed(2)}px`;
  }

  function wrap(text, maxW) {
    const rows = [];
    const tokens = text.match(/\S+\s*/g) || [];
    let cur = "";
    let curStart = 0;
    let pos = 0;
    const width = (s) => rctx.measureText(s.trimEnd()).width;
    for (const tok of tokens) {
      if (cur && width(cur + tok) > maxW) {
        rows.push({ start: curStart, text: cur });
        curStart = pos;
        cur = tok;
      } else {
        cur += tok;
      }
      // A single word wider than the column (or unspaced scripts) breaks by character.
      while (cur.length > 1 && width(cur) > maxW) {
        let k = cur.length - 1;
        while (k > 1 && width(cur.slice(0, k)) > maxW) k--;
        rows.push({ start: curStart, text: cur.slice(0, k) });
        curStart += k;
        cur = cur.slice(k);
      }
      pos += tok.length;
    }
    if (cur) rows.push({ start: curStart, text: cur });
    return rows;
  }

  function relayout(L) {
    const side = L.align === "left";
    fs = side ? Math.max(22, Math.min(44, L.w * 0.064, L.h * 0.075)) : isPhone ? Math.max(24, Math.min(40, L.w * 0.076)) : Math.max(19, Math.min(32, L.w * 0.05));
    fs = Math.round(fs);
    lh = Math.round(fs * 1.22);
    rdpr = Math.min(2, window.devicePixelRatio || 1);
    slotW = Math.ceil(L.w * rdpr) + PAD * 2;
    slotH = Math.ceil(MAX_ROWS * lh * rdpr) + PAD * 2;
    raster.width = slotW;
    raster.height = slotH;
    const side4096 = Math.min(maxTex, 4096);
    cols = Math.max(1, Math.floor(side4096 / slotW));
    const rows = Math.min(Math.ceil(SLOTS / cols), Math.floor(maxTex / slotH));
    slotCount = Math.max(1, Math.min(SLOTS, rows * cols));
    gl.bindTexture(gl.TEXTURE_2D, atlas);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, cols * slotW, Math.ceil(slotCount / cols) * slotH, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.generateMipmap(gl.TEXTURE_2D);
    slots = Array.from({ length: slotCount }, () => ({ owner: null, used: 0 }));
    items.clear();
    remeasure(L);
  }

  function remeasure(L) {
    meta = [];
    let y = 0;
    const gap = lh * 0.42;
    for (let i = 0; i < lines.length; i++) {
      const text = lines[i].text;
      if (!text) {
        // Pauses take room only when long enough to show the dots.
        const end = lines[i + 1]?.time ?? Infinity;
        const show = synced && end - lines[i].time >= MIN_GAP_DOTS;
        meta.push({ rows: 0, scale: 1, h: show ? lh : 0, y, dots: show });
        y += show ? lh + gap : 0;
        continue;
      }
      let scale = 1;
      setFont(fs);
      let rows = wrap(text, L.w).length;
      while (rows > MAX_ROWS && scale > 0.5) {
        scale *= Math.sqrt(MAX_ROWS / rows) * 0.98;
        setFont(fs * scale);
        rows = wrap(text, L.w).length;
      }
      rows = Math.min(rows, MAX_ROWS);
      const h = rows * lh * scale;
      meta.push({ rows, scale, h, y, dots: false });
      y += h + gap;
    }
  }

  function slotRect(s) {
    const sx = (s % cols) * slotW;
    const sy = Math.floor(s / cols) * slotH;
    return { sx, sy };
  }

  function acquireSlot(owner, now) {
    let best = -1;
    for (let s = 0; s < slots.length; s++) {
      if (slots[s].owner === null) {
        best = s;
        break;
      }
      if (slots[s].used < now - 0.05 && (best < 0 || slots[s].used < slots[best].used)) best = s;
    }
    if (best < 0) return -1;
    const prev = slots[best].owner;
    if (prev !== null) {
      const it = items.get(prev);
      if (it) it.slot = -1;
    }
    slots[best].owner = owner;
    slots[best].used = now;
    return best;
  }

  /** Draws one line into a slot; records row geometry and glyph points. */
  function rasterize(it, text, scale, L) {
    const px = fs * scale * rdpr;
    const rowH = lh * scale * rdpr;
    setFont(fs * scale);
    const rowsCss = wrap(text, L.w).slice(0, MAX_ROWS);
    setFont(px);
    const m = rctx.measureText("Hg");
    const asc = m.fontBoundingBoxAscent ?? px * 0.8;
    const desc = m.fontBoundingBoxDescent ?? px * 0.22;
    rctx.fillStyle = "#000";
    rctx.fillRect(0, 0, slotW, slotH);
    rctx.fillStyle = "#fff";
    rctx.textBaseline = "alphabetic";
    const textW = slotW - PAD * 2;
    const rows = rowsCss.map((r, i) => {
      const shown = r.text.trimEnd();
      const w = rctx.measureText(shown).width;
      const ox = PAD + (L.align === "left" ? 0 : (textW - w) / 2);
      const base = PAD + i * rowH + (rowH - (asc + desc)) / 2 + asc;
      rctx.fillText(shown, ox, base);
      const xs = new Float32Array(r.text.length + 1);
      for (let k = 1; k <= r.text.length; k++) xs[k] = rctx.measureText(r.text.slice(0, k)).width;
      return { c0: r.start, c1: r.start + r.text.length, ox, xs };
    });
    const { sx, sy } = slotRect(it.slot);
    gl.bindTexture(gl.TEXTURE_2D, atlas);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, sx, sy, gl.RED, gl.UNSIGNED_BYTE, raster);
    // Points on the glyphs, for the sparks a line sheds when it ends.
    const usedH = Math.min(slotH, Math.ceil(PAD * 2 + rows.length * rowH));
    const img = rctx.getImageData(0, 0, slotW, usedH).data;
    const pts = [];
    for (let tries = 0; tries < 900 && pts.length < 180; tries++) {
      const x = (Math.random() * slotW) | 0;
      const y = (Math.random() * usedH) | 0;
      if (img[(y * slotW + x) * 4] > 150) pts.push(x, y);
    }
    it.rows = rows;
    it.rowH = rowH;
    it.edge = px * 0.45;
    it.pts = new Float32Array(pts);
    it.ready = true;
  }

  function itemFor(id) {
    let it = items.get(id);
    if (!it) {
      it = { id, slot: -1, ready: false, rows: [], y: { x: NaN, v: 0 }, s: { x: 0.9, v: 0 }, a: { x: 0 }, lod: { x: 2 }, target: 0, pending: null, applyAt: 0, seen: 0 };
      items.set(id, it);
    }
    return it;
  }

  function wipeFor(it, prog) {
    const out = [1e5, 1e5, 1e5, 1e5];
    it.rows.forEach((r, i) => {
      if (prog >= r.c1) out[i] = 1e5;
      else if (prog <= r.c0) out[i] = -1e5;
      else {
        const k = prog - r.c0;
        const i0 = Math.min(r.xs.length - 2, Math.floor(k));
        out[i] = r.ox + r.xs[i0] + (r.xs[i0 + 1] - r.xs[i0]) * (k - i0);
      }
    });
    return out;
  }

  function shed(it, place, cdpr) {
    if (!it.pts?.length || !prefs.sparks) return;
    const n = Math.min(80, it.pts.length / 2);
    for (let k = 0; k < n; k++) {
      const j = ((Math.random() * it.pts.length) / 2) | 0;
      const x = place.x + it.pts[j * 2] * place.k * place.s;
      const y = place.y + it.pts[j * 2 + 1] * place.k * place.s;
      emitSpark(x, y, (Math.random() - 0.5) * 60 * cdpr, -(30 + Math.random() * 110) * cdpr, 0.6 + Math.random() * 0.9, (1.2 + Math.random() * 1.4) * cdpr, 1.6 + Math.random() * 0.4, 0.8);
    }
  }

  /** Where line `id` sits on the canvas this frame (canvas px). */
  function placement(it, L, cdpr) {
    const k = cdpr / rdpr; // raster px -> canvas px
    const s = it.s.x;
    const top = (L.y + it.y.x) * cdpr;
    // Scale about the text's left edge (left-aligned) or the column center.
    const ox = L.align === "left" ? L.x * cdpr : (L.x + L.w / 2) * cdpr;
    const anchorX = L.align === "left" ? PAD * k : (slotW / 2) * k;
    const x = ox - anchorX * s;
    const y = top - PAD * k * s;
    return { x, y, w: slotW * k * s, h: slotH * k * s, k, s };
  }

  let hitBoxes = [];

  function frame(dt, now, L, mix, W, H, cdpr, pal, gains) {
    hitBoxes = [];
    const on = prefs.lyrics && L && mix > 0.001;
    layerAlpha.x = ease(layerAlpha.x, on ? 1 : 0, 6, dt);
    if (!L || layerAlpha.x < 0.004 || !fontReady) return 0;

    // Rebuild on new lyrics or a different column.
    if (docVersion !== lyrics.version) {
      docVersion = lyrics.version;
      const doc = lyrics.status === "ready" ? lyrics.doc : null;
      synced = Boolean(doc?.synced);
      lines = doc ? doc.lines.slice() : [];
      if (synced && lines.length && lines[0].time >= MIN_GAP_DOTS) lines.unshift({ time: 0, text: "", words: [] });
      statusText = !prefs.lyrics
        ? ""
        : lyrics.status === "loading"
          ? "Finding lyrics…"
          : lyrics.status === "none"
            ? "No lyrics for this track"
            : lyrics.status === "error"
              ? "Couldn't look up lyrics"
              : lyrics.status === "idle"
                ? "Lyrics show here while a track plays"
                : doc?.instrumental && !lines.length
                  ? "Instrumental"
                  : "";
      key = "";
      current = -2;
    }
    const nextKey = `${L.w.toFixed(0)}|${L.h.toFixed(0)}|${L.align}|${window.devicePixelRatio}`;
    if (nextKey !== key) {
      key = nextKey;
      relayout(L);
    }

    const t = lyricTime(audio.position);
    const doc = { synced, lines };
    let c;
    if (synced) {
      c = Math.max(0, lineAt(doc, t));
      // Skip collapsed pauses: keep the last sung line in focus.
      while (c > 0 && !lines[c].text && !meta[c]?.dots) c--;
    } else {
      c = -1;
    }

    // Line change: stagger the column, let the old line shed sparks.
    if (c !== current) {
      const prev = current;
      current = c;
      if (prev >= 0 && c === prev + 1 && lines[prev]?.text) {
        const it = items.get(prev);
        if (it?.ready && Number.isFinite(it.y.x)) shed(it, placement(it, L, cdpr), cdpr);
      }
      const text = lines[c]?.text || "";
      if (live && text !== lastLive) live.textContent = lastLive = text;
    }

    const side = L.align === "left";
    const anchor = L.h * (side ? 0.34 : 0.14);
    let scrollTo;
    if (synced) {
      scrollTo = meta[c] ? meta[c].y + meta[c].h / 2 - anchor : 0;
    } else {
      const total = meta.length ? meta[meta.length - 1].y + meta[meta.length - 1].h : 0;
      const p = audio.duration > 0 ? Math.min(1, audio.position / audio.duration) : 0;
      scrollTo = p * Math.max(0, total - L.h * 0.55) - L.h * 0.08;
    }

    // Program state shared by every quad.
    gl.useProgram(prog.p);
    gl.uniform2f(prog.u.uRes, W, H);
    gl.uniform3fv(prog.u.uPal, pal);
    gl.uniform1f(prog.u.uMid, audio.bands[1] * gains.mid);
    gl.uniform1f(prog.u.uHigh, Math.min(1.2, (audio.bands[2] * 0.6 + audio.hitPulse[2]) * gains.high));
    gl.uniform1f(prog.u.uGlintSeed, Math.floor(now * 12) % 977);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, atlas);
    gl.uniform1i(prog.u.uAtlas, 0);
    gl.uniform2f(prog.u.uSize, slotW, slotH);
    gl.bindVertexArray(vao);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    let rastered = 0;
    let draws = 0;
    const fadeTop = lh * 0.6;
    const fadeBottom = lh * 1.6;
    const drawLine = (id, text, scale, opts) => {
      const it = itemFor(id);
      it.seen = now;
      if (it.slot < 0 || !it.ready) {
        if (rastered >= RASTERS_PER_FRAME) return;
        it.slot = acquireSlot(id, now);
        if (it.slot < 0) return;
        it.ready = false;
        rasterize(it, text, scale, L);
        rastered++;
      }
      slots[it.slot].used = now;
      const pl = placement(it, L, cdpr);
      const { sx, sy } = slotRect(it.slot);
      const aw = cols * slotW;
      const ah = Math.ceil(slotCount / cols) * slotH;
      const yTop = it.y.x;
      const fade = Math.min(1, Math.max(0, (yTop + fadeTop) / (fadeTop * 2))) * Math.min(1, Math.max(0, (L.h - (yTop + opts.h)) / fadeBottom + 0.4));
      const alpha = it.a.x * fade * layerAlpha.x * mix;
      if (alpha < 0.004) return;
      gl.uniform1f(prog.u.uMode, 0);
      gl.uniform4f(prog.u.uDst, pl.x, pl.y, pl.w, pl.h);
      gl.uniform4f(prog.u.uSrc, sx / aw, sy / ah, (sx + slotW) / aw, (sy + slotH) / ah);
      gl.uniform1f(prog.u.uLod, it.lod.x);
      gl.uniform1f(prog.u.uAlpha, alpha);
      gl.uniform1f(prog.u.uCurrent, opts.current ? 1 : 0);
      gl.uniform1f(prog.u.uPast, opts.past ? 1 : 0);
      gl.uniform1f(prog.u.uRowH, it.rowH);
      gl.uniform1f(prog.u.uRowTop, PAD);
      gl.uniform1f(prog.u.uEdge, it.edge);
      gl.uniform1f(prog.u.uFlash, opts.current ? audio.hitPulse[0] * gains.low : 0);
      const w = opts.wipe || [-1e5, -1e5, -1e5, -1e5];
      gl.uniform4f(prog.u.uWipe, w[0], w[1], w[2], w[3]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      draws++;
      if (opts.click != null) hitBoxes.push({ x0: L.x, y0: L.y + yTop, x1: L.x + L.w, y1: L.y + yTop + opts.h * it.s.x, time: opts.click });
    };

    const drawDots = (it, h, progress) => {
      const alpha = it.a.x * layerAlpha.x * mix;
      if (alpha < 0.004) return;
      const size = lh * 2.6;
      const x = L.align === "left" ? L.x : L.x + L.w / 2 - size / 2;
      gl.uniform1f(prog.u.uMode, 1);
      gl.uniform4f(prog.u.uDst, x * cdpr, (L.y + it.y.x) * cdpr, size * cdpr, h * cdpr);
      gl.uniform2f(prog.u.uSize, size, h);
      gl.uniform1f(prog.u.uAlpha, alpha);
      gl.uniform1f(prog.u.uDots, progress);
      gl.uniform1f(prog.u.uDotBeat, Math.min(1, Math.max(0.6 * audio.beatPulse, 0.35 * audio.swell) + 0.8 * audio.hitPulse[0] * gains.low));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.uniform2f(prog.u.uSize, slotW, slotH);
      draws++;
    };

    if (statusText) {
      // A quiet note in place of lyrics: looking, none found, instrumental.
      const id = "status:" + statusText;
      const it = itemFor(id);
      it.y.x = anchor - lh * 0.4;
      it.s.x = 1;
      it.lod.x = 0;
      it.a.x = ease(it.a.x, 0.45, 5, dt);
      drawLine(id, statusText, 0.78, { h: lh * 0.78 });
    }

    // Lines near the viewport, in order of distance from the sung line so
    // the nearest get atlas slots and rasterization first.
    const order = [];
    for (let i = 0; i < lines.length; i++) {
      const m = meta[i];
      if (!m || m.h <= 0) continue;
      const y = m.y - scrollTo;
      if (y > L.h + lh * 2 || y + m.h < -lh * 3) {
        const it = items.get(i);
        if (it) it.y.x = NaN;
        continue;
      }
      order.push(i);
    }
    const focus = synced ? c : 0;
    order.sort((a, b) => Math.abs(a - focus) - Math.abs(b - focus));
    // During an interlude the next line comes into focus as the gap runs out.
    const interlude = synced && meta[c]?.dots ? gapAt({ synced, lines }, c, t) : null;
    const lead = interlude ? Math.max(0, Math.min(1, (t - interlude.start) / (interlude.end - interlude.start))) ** 2 : 0;

    for (const i of order) {
      const m = meta[i];
      const it = itemFor(i);
      const dist = synced ? i - c : 0;
      const target = m.y - scrollTo;
      if (!Number.isFinite(it.y.x)) {
        it.y.x = target + (dist >= 0 ? lh * 0.6 : -lh * 0.6);
        it.y.v = 0;
        it.target = target;
      }
      // Each line follows the scroll a beat after the one above it.
      if (target !== it.pending) {
        it.pending = target;
        it.applyAt = now + Math.min(0.32, Math.abs(dist) * 0.045);
      }
      if (now >= it.applyAt) it.target = it.pending;
      spring(it.y, it.target, 150, 21, dt);

      const isCur = synced && dist === 0;
      const sTarget = isCur ? 1 : synced ? 0.9 : 0.94;
      if (isCur && audio.hitEvents[0] > 0) it.s.v += audio.hitEvents[0] * 0.3 * gains.low;
      spring(it.s, sTarget, 220, 22, dt);
      const next = dist === 1 && interlude ? lead : 0;
      const aTarget = !synced
        ? 0.8
        : isCur
          ? 1
          : dist > 0
            ? Math.max(0.16, 0.6 - 0.11 * (dist - 1)) + 0.3 * next
            : Math.max(0.1, 0.36 - 0.08 * (-dist - 1));
      it.a.x = ease(it.a.x, aTarget, isCur ? 9 : 5, dt);
      const lodTarget = isCur || !synced ? 0 : Math.min(2.6, 0.85 + 0.42 * (Math.abs(dist) - 1)) * (1 - next);
      it.lod.x = ease(it.lod.x, lodTarget, 6, dt);

      if (m.dots) {
        const gap = gapAt({ synced, lines }, i, t);
        const progress = gap ? (t - gap.start) / (gap.end - gap.start) : dist < 0 ? 1 : 0;
        if (isCur || dist > 0) drawDots(it, m.h, Math.max(0, Math.min(1, progress)));
        continue;
      }
      let wipe = null;
      if (isCur && it.ready) wipe = wipeFor(it, charProgress({ lines }, i, t));
      drawLine(i, lines[i].text, m.scale, { h: m.h, current: isCur, past: synced && dist < 0, wipe, click: synced ? lines[i].time : null });
    }

    if (rastered) {
      gl.bindTexture(gl.TEXTURE_2D, atlas);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    // Forget lines that scrolled away so their slots can be reused.
    for (const [id, it] of items) if (now - it.seen > 2 && it.slot < 0) items.delete(id);
    return draws;
  }

  /** Line start time under a CSS-px point, for click-to-seek. */
  function hitTest(x, y) {
    for (const b of hitBoxes) if (x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1) return b.time;
    return null;
  }

  return { frame, hitTest, get fontSize() { return fs; } };
}
