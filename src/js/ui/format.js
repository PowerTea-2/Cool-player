export function fmtTime(s) {
  if (!Number.isFinite(s) || s < 0) return "0:00";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

export function fmtRate(hz) {
  if (!hz) return "–";
  return `${shortRate(hz)} kHz`;
}

export function shortRate(hz) {
  if (!hz) return "";
  return String(Number((hz / 1000).toFixed(3))); // 44.1, 22.05, 11.025
}

/** Word length as the file stores it; empty for lossy codecs, which have none. */
export function bitsName(source) {
  if (!source?.bits_per_sample) return "";
  return `${source.bits_per_sample}-bit${source.float ? " float" : ""}`;
}

/** Decimal units, so a size and a bitrate (kbps, always decimal) agree. */
export function fmtBytes(n) {
  if (!n) return "–";
  const u = ["B", "kB", "MB", "GB"];
  let i = 0;
  while (n >= 1000 && i < u.length - 1) {
    n /= 1000;
    i++;
  }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}

export function fmtDb(v, digits = 1) {
  return Number.isFinite(v) ? v.toFixed(digits).replace("-", "−") : "−∞";
}

export const linToDb = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity);

export function fmtInt(n) {
  return Number.isFinite(n) ? Math.round(n).toLocaleString("en-US") : "–";
}

export function channelsName(n) {
  return n === 1 ? "Mono" : n === 2 ? "Stereo" : n ? `${n} channels` : "–";
}

export function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c != null) e.append(c);
  return e;
}
