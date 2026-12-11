# Windows

## Install

1. Open the [latest release](../../../releases/latest) and download
   `Ethereal.Player_<version>_x64-setup.exe`. It needs 64-bit Windows 10
   or 11.
2. Run it. It installs for your user only, needs no administrator
   rights, and fetches Microsoft's WebView2 runtime if it is missing.
   The `.msi` on the same page is the same app as a per-machine
   package; it asks for administrator rights.
3. The installers aren't code-signed yet, so SmartScreen may stop the
   first run: choose **More info**, then **Run anyway**.

To update, run the newer installer over the old one; settings are kept.
To remove it: Settings → Apps → Installed apps → Ethereal Player →
Uninstall.

## First run

- The library scans your Music folder (`C:\Users\<you>\Music`). To use
  another one, press L and choose **Choose folder**.
- It plays FLAC, MP3, AAC (`.m4a`) and WAV.
- Press S for System: the signal path, levels, output and renderer.
  T switches theme, Y shows lyrics, F goes fullscreen. All keys are
  listed in the [README](../README.md#keys).

## Sound

- Output goes through Windows' audio mixer (shared mode). Exclusive mode
  isn't available on Windows yet, so its switch is greyed out.
- **Automatic** uses the Windows default device. To pick another,
  press S, open **Output**, and choose it under **Play through**.
- Windows mixes at the device's own sample rate. When a file's rate
  differs, the app converts it and System → Signal path says
  "Resampled". To play 44.1 kHz files untouched, set the device to
  44.1 kHz: Control Panel → Sound → your device → Properties → Advanced
  → Default Format.

## Troubleshooting

- **Blank window**: install the WebView2 Evergreen runtime from
  [Microsoft](https://developer.microsoft.com/microsoft-edge/webview2/),
  then start the app again.
- **No sound but the meters move**: the app is playing to a device you
  aren't listening to. Pick yours under System → Output → Play through.
- **Settings to defaults**: quit the app and delete
  `%LOCALAPPDATA%\com.ethereal.player`. Fetched lyrics are cached in
  `%LOCALAPPDATA%\ethereal-player\lyrics`.
- **Anything else**: the app logs what it did, which device it opened,
  and any crash, to `%LOCALAPPDATA%\ethereal-player\ethereal-player.log`.
  It starts fresh on each run.

## Build from source

In PowerShell:

1. Install Git, Rust and Node.js:

   ```powershell
   winget install Git.Git Rustlang.Rustup OpenJS.NodeJS.LTS
   ```

2. Install the [Visual Studio C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)
   with the **Desktop development with C++** workload. Rust needs its
   linker and the Windows SDK.
3. Open a new PowerShell window so the new tools are on the path, then:

   ```powershell
   git clone https://github.com/PowerTea-2/ethereal-player.git
   cd ethereal-player
   npm install
   npm run dev
   ```

   The first build takes a few minutes. The terminal shows the engine's
   `[audio]` lines, which say which device and mode were opened.
4. To build the installers: `npm run build`. They land in
   `src-tauri\target\release\bundle\nsis` and `...\bundle\msi`.

If PowerShell says running scripts is disabled when you type `npm`,
run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once, or use
`npm.cmd` in place of `npm`.
