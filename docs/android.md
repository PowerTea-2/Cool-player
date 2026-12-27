# Android

The same player, engine and visuals, laid out for a phone. It needs
Android 8.1 or later and nothing from Google Play Services, so it also runs
on Huawei phones and other phones without them.

## Install

Download the `.apk` from the [latest release](../../../releases/latest) on
your phone and open it; the [README](../README.md#android-81-and-later) has
the steps. The `.aab` beside it is for app stores and can't be installed.

If Android says the app conflicts with one already there, the installed copy
was signed with another key, such as a test build. Uninstall that one first.

## Using it

- The first time, open the library and choose **Allow access**. The player
  lists the music Android already knows about; files you've just copied over
  can take Android a moment to notice, then **Refresh** finds them.
- Swipe across the stage for the next or previous track. Drag on it to turn
  it. With lyrics showing, tap a line to jump to it.
- Music carries on with the screen off or another app open. The notification,
  lock screen, headset buttons and Bluetooth controls all work. It pauses for
  calls and when headphones come out, and swiping the app away stops it.
- The phone's volume keys set the volume; the player leaves the samples
  alone. Pick the speaker, headphones or Bluetooth in Android's volume panel.
- Android always mixes, so there's no exclusive mode and the verdict is at
  best "Lossless to mixer".
- Discover → Search works as on a computer. Import doesn't: it needs yt-dlp,
  a separate program that Android gives apps no way to run.
- Lyrics come from the file's tags or LRCLIB. A `.lrc` beside the track isn't
  visible to the app: the permission to read music covers audio files only.

## Smoothness and battery

- Drawing aims for 60 frames a second, on 120 Hz screens too; System →
  Visuals can match the display instead. With nothing playing it halves.
- **Auto** resolution starts lower than on a computer, climbs while the phone
  keeps up, and remembers where it settled, for each theme. If the lowest
  isn't enough, it leaves out the light shafts, then the afterglow and ripple
  lens, then the light columns, and last draws 30 frames a second. System →
  Renderer says when it has.
- Android draws the buttons on the same GPU as the visuals. So the visuals
  never queue more than two frames, and after a slow one they leave the GPU
  some time: however slow the phone, taps get through (`js/gl/fences.js`).
- All five themes run on a phone. A theme's shaders are built in the
  background, with the last theme still up; the first time can take a few
  seconds.
- Nothing is drawn while a panel covers the stage or the app is out of sight.
- Playback uses AAudio's power-saving stream with a deep buffer, decodes in
  bursts, and stops the stream when paused. The buffer's delay is measured
  and taken off the playhead, so visuals and lyrics stay with the sound.

## Build it

You need the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/),
JDK 17 or later, and an Android SDK with these packages:

```bash
sdkmanager "platform-tools" "platforms;android-37.0" "build-tools;37.0.0" "ndk;28.2.13676358"
```

Set `ANDROID_HOME` to the SDK and `NDK_HOME` to `$ANDROID_HOME/ndk/28.2.13676358`,
then add the Rust targets:

```bash
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
```

To run on a phone connected by USB, with debugging allowed on it:

```bash
npm ci && npm run tauri android dev
```

To make an APK to install by hand:

```bash
npm run tauri android build -- --apk --debug --target aarch64
```

A debug build is slower than the one people install. Judge smoothness on a
release build (leave out `--debug`; it needs a key, see below).

The log is `adb logcat -s EtherealPlayer`. To see the phone's interface in a
desktop browser, serve `src/` as in [Development](development.md) and open it
with `?phone` after the address.

The Android project is in `src-tauri/gen/android`. It's edited by hand
(`Engine.kt`, `MediaControls.kt`, `PlaybackService.kt`, `MainActivity.kt`, the
manifest), so don't run `tauri android init` over it.

## Sign it

Every store needs the app signed with your key. Make one once, keep it out of
the repository, and back it up: outside Google Play, losing it means you can
never update the app again.

```bash
keytool -genkeypair -v -keystore ~/ethereal-upload.jks -alias upload -keyalg RSA -keysize 4096 -validity 10000
```

For builds on your computer, put this in `src-tauri/gen/android/keystore.properties`
(git ignores it):

```properties
keystore=/home/you/ethereal-upload.jks
keystore_password=...
key_alias=upload
key_password=...
```

For builds on GitHub, add these repository secrets under Settings → Secrets
and variables → Actions:

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | the output of `base64 -w0 ~/ethereal-upload.jks` |
| `ANDROID_KEYSTORE_PASSWORD` | the keystore's password |
| `ANDROID_KEY_ALIAS` | `upload` |
| `ANDROID_KEY_PASSWORD` | the key's password |

The Release workflow then attaches a signed `.aab` and `.apk` to the draft
release. Without the secrets it still builds them, unsigned, as a check.

To make both yourself:

```bash
npm run tauri android build -- --aab --apk --target aarch64 armv7 x86_64
```

## Publish it

You need an account with each store; none of this can be done without one.
The version comes from `tauri.conf.json`, and every upload needs a higher one.
Stores change their rules, so check each console as you go.

| Store | Reaches | Account | Upload |
| --- | --- | --- | --- |
| [Google Play](https://play.google.com/console) | Most Android phones | One-off fee, identity check | `.aab` |
| [Galaxy Store](https://seller.samsungapps.com) | Samsung | Free | `.apk` or `.aab` |
| [AppGallery](https://developer.huawei.com/consumer/en/appgallery) | Huawei, Honor | Free, identity check | `.apk` or `.aab` |
| [GetApps](https://global.developer.mi.com) | Xiaomi, Redmi, Poco | Free | `.apk` |
| [OPPO App Market](https://developers.oppomobile.com) | OPPO, OnePlus, realme | Free | `.apk` |
| [Amazon Appstore](https://developer.amazon.com/apps-and-games) | Fire tablets | Free | `.apk` |

The listing's texts and pictures are in `fastlane/metadata/android/en-US`, in
the layout `fastlane supply` uploads. The screenshots there come from the
browser preview with made-up albums; replace them with ones from a phone
before publishing.

What the forms ask, and the answers for this app:

- **Privacy policy**: the address of [privacy.md](privacy.md) on GitHub.
- **Data safety**: the developer collects nothing. With online lyrics on (the
  default), a track's title, artist, album and length go to LRCLIB over HTTPS
  to find its lyrics. Declare that as other user-generated content or app
  activity shared for app functionality, optional, and not tied to a person.
  What the user types into Discover → Search goes to the services listed in
  the privacy policy: declare it as in-app search history, on the same terms.
- **Foreground service** (Google Play): type `mediaPlayback`, for music that
  continues with the app closed. Play asks for a short video of it: start a
  track, go to the home screen, and show the notification.
- **Permissions**: `READ_MEDIA_AUDIO` to list and play the phone's music. No
  photos, videos, contacts, microphone or location.
- **Ads, purchases, accounts**: none. **Audience**: 13 and over is simplest,
  since lyrics come from an open database.
- **Closed test** (Google Play): new personal accounts must first run one with
  at least 12 testers for 14 days.
