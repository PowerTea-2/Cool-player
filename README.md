<div align="center">

# Ethereal Player

A music player for your own library: bit-perfect playback where the
system allows it, synced lyrics, and visuals that react to each part of the mix.

[![Latest release](https://img.shields.io/github/v/release/PowerTea-2/ethereal-player?label=download&color=6b4bd8)](../../releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-555)](LICENSE)
![Windows, Linux and Android](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20Android-555)

</div>

![The Lacquer theme: the cover floating between two keyboards and inside a ring of piano keys](docs/images/lacquer.jpg)

## Features

- **Your files, gapless**: FLAC, ALAC, WAV, AAC, MP3 and Ogg Vorbis from
  any folder, with an album wheel to browse them and sample-accurate joins between tracks.
- **The whole signal path, in the open**: press S to see the source
  format, the output that was negotiated, the buffer, underruns, EBU R128
  loudness and true peak, and a verdict: bit-perfect, lossless up to the
  system mixer, or not, with the reason. Every figure is marked as
  measured, calculated, reported or estimated.
- **Exclusive output on Linux**: takes the sound card from PipeWire or
  PulseAudio for bit-perfect playback and hands it back afterwards.
- **Visuals that read the mix**: lows, mids and highs each drive their
  own layers in depth around the cover, in five themes that each move
  in their own way: Lacquer, a grand piano whose keys the music plays; Dot, a
  monochrome LED matrix; Chrome, liquid silver; TON 618, a black hole with
  its burning disk; and Phosphor, an oscilloscope whose beam draws the stereo
  signal. They keep time with the beat where there is one, and move with the
  swell of the music where there isn't.
- **One living body of controls**: the dock grows into the library, Discover
  and settings, flows from one to the next, and draws in to a small pill while
  you listen. Drag the ring round the cover to spin the track like a record.
- **Synced lyrics**: from a `.lrc` beside the track, the file's tags, or
  [LRCLIB](https://lrclib.net), lit word by word as they're sung.
- **Discover**: search music catalogues and YouTube for songs, albums and
  artists and get the link, or import a link you already have into your
  library. Import and the YouTube search work through
  [yt-dlp](https://github.com/yt-dlp/yt-dlp) (optional, desktop only). The two are separate: searching never downloads anything.
- **Light on resources**: Rust and Tauri rather than Electron, and the
  visuals adjust their resolution to hold your display's refresh rate.

![The Dot theme: the cover as a halftone relief between two dot-matrix equalizers](docs/images/dot.jpg)

![The Chrome theme: the cover in a poured silver bezel between two rows of polished pins](docs/images/chrome.jpg)

![The TON 618 theme: the cover before a black hole, its glowing disk bent round it](docs/images/ton618.jpg)

![The Phosphor theme: an oscilloscope whose beam draws the stereo waveform and the cover in green](docs/images/phosphor.jpg)

## Install

### Windows 10 and 11

Download `Ethereal.Player_<version>_x64-setup.exe` from the
[latest release](../../releases/latest) and run it. The installers
aren't code-signed yet, so SmartScreen may ask: choose **More info**,
then **Run anyway**. The [Windows guide](docs/windows.md) covers sound
settings and troubleshooting.

### Linux

Build it on your machine and add it to your app menu. Install the
[prerequisites](docs/linux.md#prerequisites) first, then:

```bash
git clone https://github.com/PowerTea-2/ethereal-player.git
```

```bash
cd ethereal-player && scripts/install-linux.sh
```

To update, `git pull` and run the script again. The
[Linux guide](docs/linux.md) covers sound devices, exclusive mode and
high refresh rates.

### Android 8.1 and later

1. On your phone, open the [latest release](../../releases/latest) and
   download `Ethereal.Player_<version>.apk`.
2. Open the downloaded file. If Android asks, allow your browser or file
   manager to install unknown apps, then go back and choose **Install**.
3. Open the app, go to the library and choose **Allow access** to list the
   music on your phone.

> [!WARNING]
> Android will probably warn that this app is unknown or not trusted. It
> isn't in an app store, so Google hasn't reviewed it, and it's an early
> version that has had little testing on real phones. If Play Protect stops
> it, look under **More details** for **Install anyway**; some phones and
> countries add steps or don't allow it. Only install an APK downloaded from
> this repository's releases page, and turn "install unknown apps" off again
> afterwards.
>
> To check that an APK is the real one, run `apksigner verify --print-certs`
> on it. The certificate's SHA-256 should be
> `0ccde0c18df360da444a250da6eed799ad2ad18cfd17c7e50abb62a50ec36f0d`.

To update, install the newer APK over the old one; your settings stay. The
[Android guide](docs/android.md) covers playback, battery use and building
it yourself.

### macOS

Not packaged yet; it builds from source. See
[Development](docs/development.md).

## Keys

| Key | Action |
| --- | --- |
| Space | Play or pause |
| ← / → | Seek 5 s |
| Shift + ← / → | Previous or next track |
| ↑ / ↓ | Volume |
| M | Mute |
| L | Library |
| D | Discover |
| Y | Lyrics |
| T | Theme (Lacquer, Dot, Chrome, TON 618 or Phosphor) |
| S | System |
| F | Fullscreen |
| Esc | Close panels |

## Documentation

- [Windows guide](docs/windows.md): install, sound, troubleshooting,
  building from source.
- [Linux guide](docs/linux.md): install, sound devices, exclusive mode,
  frame rate.
- [Android guide](docs/android.md): using it, building, signing, app stores.
- [Privacy](docs/privacy.md): what leaves your device (lyric lookups if on, and
  what you do in Discover).
- [Visuals](docs/visuals.md): what each layer of each theme shows, and
  the motion settings.
- [Lyrics](docs/lyrics.md): where lines come from and how timing works.
- [Discover](docs/discover.md): searching, importing, setting up yt-dlp and
  FFmpeg.
- [Audio engine](docs/engine.md): the signal path, the verdict, known
  gaps.
- [Development](docs/development.md): running from source, the browser
  preview, tests, project layout, publishing a release.

## License

[MIT](LICENSE). The bundled Archivo font is under the
[SIL Open Font License](src/fonts/OFL-Archivo.txt).
