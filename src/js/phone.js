// Whether this is the phone app, and what the phone tells the page.
//
// The phone is a touch screen held in the hand: the layout, the defaults
// and the pace of drawing differ (layout.js, prefs.js, audioState.js,
// phone.css), the engine and the stage don't. `?phone` in a browser shows
// the phone's interface without one.

const T = window.__TAURI__;
const host = window.PhoneHost; // MainActivity.kt

export const isPhone = T?.core ? /Android/i.test(navigator.userAgent) : new URLSearchParams(location.search).has("phone");

/** Room the system's bars and the camera take from each edge, CSS px. */
export const insets = { top: 0, right: 0, bottom: 0, left: 0 };

function setInsets(text) {
  const [top, right, bottom, left] = String(text).split(",").map((n) => Number(n) || 0);
  Object.assign(insets, { top, right, bottom, left });
  for (const [side, px] of Object.entries(insets)) document.documentElement.style.setProperty(`--safe-${side}`, `${px}px`);
}

if (isPhone) {
  document.documentElement.dataset.phone = "";
  setInsets(host?.insets() ?? new URLSearchParams(location.search).get("phone"));
  window.phoneInsets = setInsets;
}

export function keepScreenOn(on) {
  host?.keepScreenOn(Boolean(on));
}
