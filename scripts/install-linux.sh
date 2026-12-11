#!/usr/bin/env bash
# Builds Ethereal Player and installs it for the current user, so it shows
# up in the desktop's app menu like any other app.
#
#   scripts/install-linux.sh              build and install (or update)
#   scripts/install-linux.sh --uninstall  remove it again
#
# Installs under ~/.local. Set PREFIX to install elsewhere, e.g.
# `sudo PREFIX=/usr/local scripts/install-linux.sh` for every user.
set -euo pipefail

app=ethereal-player
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
prefix="${PREFIX:-$HOME/.local}"
bin="$prefix/bin/$app"
apps="$prefix/share/applications"
icons="$prefix/share/icons/hicolor"

refresh() {
  if command -v update-desktop-database >/dev/null; then update-desktop-database -q "$apps" || true; fi
  # Only refresh an icon cache that exists: a new one would go stale the
  # next time another app drops an icon here without updating it.
  if [[ -f "$icons/icon-theme.cache" ]] && command -v gtk-update-icon-cache >/dev/null; then
    gtk-update-icon-cache -q -t "$icons" || true
  fi
}

if [[ "${1:-}" == "--uninstall" ]]; then
  rm -f "$bin" "$apps/$app.desktop"
  for size in 32 128 256 512; do rm -f "$icons/${size}x${size}/apps/$app.png"; done
  refresh
  echo "Removed Ethereal Player from $prefix. Your settings stay in ~/.local/share/com.ethereal.player."
  exit 0
fi

for tool in cargo npm; do
  if ! command -v "$tool" >/dev/null; then
    echo "$tool is missing. Install the prerequisites in docs/linux.md first." >&2
    exit 1
  fi
done

cd "$root"
if [[ ! -x node_modules/.bin/tauri ]]; then npm install --no-audit --no-fund; fi
# A release build of the app alone: the pages are built into the binary,
# so it runs from anywhere and needs no packaging step.
npx tauri build --no-bundle

install -Dm755 "src-tauri/target/release/$app" "$bin"
install -Dm644 src-tauri/icons/32x32.png "$icons/32x32/apps/$app.png"
install -Dm644 src-tauri/icons/128x128.png "$icons/128x128/apps/$app.png"
install -Dm644 src-tauri/icons/128x128@2x.png "$icons/256x256/apps/$app.png"
install -Dm644 src-tauri/icons/icon.png "$icons/512x512/apps/$app.png"

# The file is named after the executable: on Wayland the window's app id
# is the executable's name, and that is how the desktop matches the
# window to this entry (its icon in the dock and the task switcher).
mkdir -p "$apps"
cat > "$apps/$app.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Ethereal Player
GenericName=Music Player
Comment=Play your music library with a visualizer that follows it
Exec=$bin
Icon=$app
Terminal=false
Categories=AudioVideo;Audio;Player;
Keywords=music;audio;player;flac;lyrics;visualizer;
StartupWMClass=$app
EOF
refresh

echo "Installed. Find Ethereal Player in your app menu, or run $bin."
case ":$PATH:" in
  *":$prefix/bin:"*) ;;
  *) echo "($prefix/bin isn't on your PATH, so the bare '$app' command won't be found; the menu entry works either way.)" ;;
esac
