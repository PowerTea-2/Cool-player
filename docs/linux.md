# Linux

There's no prebuilt Linux package yet: the app is built on your machine,
against your own WebKitGTK and audio libraries, and installed for your
user like any other app.

## Prerequisites

Rust, Node.js, and the WebKitGTK 4.1 and ALSA development packages.

**Debian/Ubuntu**

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

```bash
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev \
  libdbus-1-dev pkg-config libasound2-dev nodejs npm
```

**Fedora**: `webkit2gtk4.1-devel openssl-devel libappindicator-gtk3-devel
librsvg2-devel dbus-devel alsa-lib-devel`.

**Arch**: `webkit2gtk-4.1 base-devel openssl librsvg alsa-lib`.

**Void**: `libwebkit2gtk41-devel gtk+3-devel libsoup3-devel librsvg-devel
alsa-lib-devel openssl-devel pkg-config base-devel`. The older
`webkit2gtk-devel` package is the 4.0 API, which Tauri 2 can't use.

**Gentoo**: `net-libs/webkit-gtk:4.1`, `media-libs/alsa-lib`,
`dev-lang/rust` (or rustup) and `net-libs/nodejs`.

To confirm the webview libraries are found before building:

```bash
pkg-config --modversion javascriptcoregtk-4.1 webkit2gtk-4.1
```

If this prints "not found", the build fails at `javascriptcore-rs-sys`.
Install the 4.1 development package for your distro and run it again.

## Install as an app

```bash
git clone https://github.com/PowerTea-2/ethereal-player.git
```

```bash
cd ethereal-player && scripts/install-linux.sh
```

It makes a release build (a few minutes the first time) and installs:

- the app to `~/.local/bin/ethereal-player`,
- its menu entry to `~/.local/share/applications/ethereal-player.desktop`,
- its icon to `~/.local/share/icons/hicolor/`.

To update, run `git pull`, then the script again; your settings and
library stay. `scripts/install-linux.sh --uninstall` removes it. For
every user, run `sudo PREFIX=/usr/local scripts/install-linux.sh`.

Started from the menu, the app has no terminal, so it writes its
`[audio]` and `[ui]` lines to
`~/.local/state/ethereal-player/ethereal-player.log`, fresh on each
start. If something goes wrong, that file says what.

## No sound

The meters move but nothing is heard: the engine is playing into an
output you aren't listening to. ALSA's `default` device is card 0
unless a sound server's ALSA plugin redirects it, and card 0 is often
HDMI.

1. Press S, open **Output** and pick the device under **Play through**:
   - `pipewire` or `pulse`: follows the system's chosen output.
   - `default:CARD=…`: one card, shared with other apps through ALSA.
   - `hw:`: one card, opened directly. The app asks the sound server to
     give the card up first, the same way Exclusive mode does.

   The choice is saved and the track reopens there at the same position.
2. **Automatic** picks `pipewire`, then `pulse`, then `default`. If
   neither sound-server device is listed, install its ALSA plugin:
   - Gentoo: `media-plugins/alsa-plugins` with `USE="pulseaudio"`. It
     works with PipeWire's Pulse server too.
   - Debian/Ubuntu, Arch, Fedora: `pipewire-alsa`.
3. Check from a terminal:

   ```bash
   aplay -L | grep -E "^(pipewire|pulse|default|hw:)"
   ```

   `wpctl status` (PipeWire) shows which sink is the default.

The `Found no matching channel map` lines are libasound probing
surround layouts while listing devices. They are harmless.

## Exclusive mode

Shared output goes through the sound server's mixer. The samples reach
it untouched, so a lossless file shows "Lossless, shared output", but
the mixer can still resample or mix in other apps before the card.

**Exclusive mode** (System → Output) hands the card to the app alone:

1. The app asks PipeWire or PulseAudio to release the card over D-Bus
   (the `org.freedesktop.ReserveDevice1` protocol, the same one JACK
   uses). That is the card of the output picked under System → Output
   (`default:CARD=…`, `sysdefault:CARD=…` or `front:CARD=…`), or the
   default output's card when none is picked.
2. It closes its own shared stream: a `dmix` route on the same card
   holds the card too. Then it opens the card's `hw:` device at the
   file's own rate and word length, retrying for about a second while
   the card comes free.
3. Other apps on that card go silent until you turn it off or quit.
   The card goes back to the sound server automatically.

The verdict then turns to "Bit-perfect". If the sound server refuses,
playback stays shared and System → Output → Exclusive status says why.
The engine mixes in 32-bit float, so a 24-bit file is bit-perfect and a
32-bit integer file is rounded to 24.

## Frame rate

WebKitGTK can hold animation at 60 fps on a faster display for three
reasons, and the app deals with each:

1. **A 60 fps preference.** WebKitGTK 2.42 and newer prefer 60 fps by
   default. The app turns that off at startup.
2. **No vblank source.** WebKit times frames from the kernel's DRM vblank
   events on the GPU driving your monitor, and falls back to a fixed
   60 Hz timer when it can't use them. It finds that GPU by matching
   GTK's name for the monitor (`DisplayPort-0` on X11 with AMD) against
   the kernel's (`DP-1`). Where the names differ, the app answers GTK's
   question with no name, so WebKit matches the monitor by its size
   instead. WebKit also needs to open `/dev/dri/cardN`: your user must
   be in the `video` group. On NVIDIA's driver, enable
   `nvidia-drm.modeset=1`.
3. **X11 without frame timings.** On X11, GTK 3 paints at the window
   manager's reported refresh only when the window manager sends frame
   timings (`_NET_WM_FRAME_TIMINGS`); otherwise it paints at 60 Hz. A
   Wayland session lifts this, as does GNOME's window manager on X11.

Beyond those, the app replays WebKitGTK's own search for the vblank
(the monitor's connector, its CRTC, one vblank wait) and checks whether
WebKitGTK is actually reading it. A page held at a steady 62 to 63 fps
is WebKitGTK's fallback timer; the most common reason is a WebKitGTK
built without libdrm, which the app detects from the library itself.

System → Renderer shows the display's refresh, the display server and
output, and, when the page animates below the display, a **Why not the
display's rate** box with what was found on your system and what to do.
The same findings are logged as `[ui] display:` and `[ui] frame pacing:`
lines, the pacing ones five seconds after startup, once the page is
animating.

## Files

| What | Where |
| --- | --- |
| Settings | `~/.local/share/com.ethereal.player` |
| Lyrics cache | `~/.cache/ethereal-player/lyrics` |
| Imports under way | `~/.cache/ethereal-player/import` (emptied as each ends) |
| Log | `~/.local/state/ethereal-player/ethereal-player.log` |
