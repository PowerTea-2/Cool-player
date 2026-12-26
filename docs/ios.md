# iPhone

The iPhone app has the same audio engine as the desktop and one theme,
Dot, laid out for a phone. It needs iOS 16.4 or later.

## Install

The app isn't on the App Store, and Apple only lets an iPhone run apps
that are signed. So you download an unsigned `.ipa` and sign it with your
own Apple ID, which is free:

1. Get `Ethereal-Player-unsigned.ipa` from the
   [latest release](../../../releases/latest). If it isn't there, open
   the newest successful run of the
   [iOS workflow](../../../actions/workflows/ios.yml) while signed in to
   GitHub, download **Ethereal-Player-iOS** under Artifacts and unzip it.
2. Install a signing tool on your computer:
   [iloader](https://github.com/nab138/iloader) on Linux, Windows or
   macOS (on Linux it needs `usbmuxd`, from your package manager), or
   [Sideloadly](https://sideloadly.io) or [AltStore](https://altstore.io)
   on Windows and macOS.
3. Connect the iPhone by cable, open the `.ipa` in the tool, and sign in
   with your Apple ID.
4. On the iPhone, turn on Settings → Privacy & Security → Developer
   Mode, and restart when asked.
5. Open Settings → General → VPN & Device Management, choose your Apple
   ID and trust it.

With a free Apple ID the signature lasts 7 days; after that the app won't
open until you sign it again. Your music and settings stay. AltStore can
renew it over Wi-Fi. A paid Apple Developer membership makes it a year.

## Add music

- In the app: open the library (the books, top right), tap **Add music**
  and pick files from iCloud Drive or the phone. They are copied into the
  app, sorted by album.
- In the Files app: copy albums to **On My iPhone → Ethereal**. A folder
  is an album. `.lrc` files beside the tracks are used for lyrics.
- From a computer: the same folder is under File Sharing in Finder, or in
  the Apple Devices app or iTunes on Windows.

Songs from Apple Music or other streaming apps can't be opened: they are
copy-protected. Deleting the app deletes the music inside it.

## What differs from the desktop

- Music keeps playing with the phone locked. The lock screen, Control
  Center and headset buttons work, and a call or unplugged headphones
  pause it.
- iOS picks the output and the volume, so there is no device list, volume
  slider or exclusive mode. iOS mixes at the hardware's rate, usually
  48 kHz; when a file's rate differs, System shows "Resampled".
- The controls fade while music plays; touch anywhere to bring them back.
  System → Visuals has switches for that and for keeping the screen on.

## Build it yourself

This needs a Mac with Xcode, [Rust](https://rustup.rs),
[Node.js](https://nodejs.org) and CocoaPods.

```bash
npm install && rustup target add aarch64-apple-ios aarch64-apple-ios-sim
```

```bash
npx tauri ios init && npx tauri icon src-tauri/icons/icon.png --ios-color "#000000"
```

```bash
npx tauri ios dev
```

`ios init` writes the Xcode project to `src-tauri/gen/apple`, which isn't
committed: everything the app changes in it comes from
`src-tauri/tauri.ios.conf.json` and `src-tauri/Info.ios.plist`. To run on
a real phone, open the project with `npx tauri ios dev --open` and choose
your team under Signing & Capabilities.

Without a Mac, push a branch: the iOS workflow builds the `.ipa` and
plays two test tracks in the simulator. Its log shows the app's own log,
and the run keeps a screenshot.
