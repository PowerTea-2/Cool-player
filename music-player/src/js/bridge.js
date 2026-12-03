// Single seam between the UI and the Rust engine.
//
// Inside Tauri this forwards to the runtime-injected window.__TAURI__
// global (no bundler in this project, so bare "@tauri-apps/..." imports
// can't resolve). Opened in a plain browser, it falls back to a synthetic
// engine (mock.js) so the interface can be designed and checked without a
// Rust build.

const T = window.__TAURI__;

export const isTauri = Boolean(T && T.core);

let mock = null;
async function getMock() {
  if (!mock) mock = await import("./mock.js");
  return mock;
}

export async function invoke(cmd, args) {
  if (isTauri) return T.core.invoke(cmd, args);
  return (await getMock()).invoke(cmd, args);
}

export async function listen(event, handler) {
  if (isTauri) return T.event.listen(event, handler);
  return (await getMock()).listen(event, handler);
}

/** Window controls for the frameless window. No-ops in a browser. */
export const windowControls = {
  minimize() {
    if (isTauri) T.window.getCurrentWindow().minimize();
  },
  toggleMaximize() {
    if (isTauri) T.window.getCurrentWindow().toggleMaximize();
  },
  close() {
    if (isTauri) T.window.getCurrentWindow().close();
    else window.close();
  },
  async toggleFullscreen() {
    if (isTauri) {
      const w = T.window.getCurrentWindow();
      await w.setFullscreen(!(await w.isFullscreen()));
    } else if (document.fullscreenElement) {
      document.exitFullscreen();
    } else {
      document.documentElement.requestFullscreen?.();
    }
  },
};
