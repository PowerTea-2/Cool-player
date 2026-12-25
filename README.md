<div align="center">

# Ethereal Player

A music player for your own library: bit-perfect playback, synced lyrics,
and visuals that react to each part of the mix.

[![Latest release](https://img.shields.io/github/v/release/PowerTea-2/Cool-player?label=download&color=6b4bd8)](../../releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-555)](LICENSE)
![Windows, Linux and iPhone](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20iPhone-555)

</div>

![Ethereal Player playing an album in the Lacquer theme](docs/images/lacquer.jpg)

## Features

- **Your files, gapless**: FLAC, MP3, AAC and WAV from any folder, with
  an album wheel to browse them and sample-accurate joins between tracks.
- **The whole signal path, in the open**: press S to see the source
  format, the output that was negotiated, the buffer, underruns, EBU R128
  loudness, and a verdict: bit-perfect, lossless through the system
  mixer, or not, with the reason.
- **Exclusive output on Linux**: takes the sound card from PipeWire or
  PulseAudio for bit-perfect playback and hands it back afterwards.
- **Visuals that read the mix**: lows, mids and highs each drive their
  own layers, in three themes. Lacquer is glossy black chrome in color;
  Dot is a monochrome LED matrix whose lit dots rise toward you in 3D;
  Chrome is raymarched liquid metal, Y2K, where everything mirrors
  everything else.
- **Synced lyrics**: from a `.lrc` beside the track, the file's tags, or
  [LRCLIB](https://lrclib.net), lit word by word as they're sung.
- **Light on resources**: Rust and Tauri rather than Electron, and the
  visuals adjust their resolution to hold your display's refresh rate.

![The Dot theme: the cover as a halftone relief between two dot-matrix equalizers](docs/images/dot.jpg)

![The Chrome theme: the cover in a ferrofluid bezel, globules on orbit rings over a mirror floor](docs/images/chrome.jpg)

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
git clone https://github.com/PowerTea-2/Cool-player.git
```

```bash
cd Cool-player && scripts/install-linux.sh
```

To update, `git pull` and run the script again. The
[Linux guide](docs/linux.md) covers sound devices, exclusive mode and
high refresh rates.

### iPhone

iOS 16.4 or later, in the Dot theme. It isn't on the App Store: each
build makes an unsigned `.ipa` that you sign with your own Apple ID and
install from a computer. The [iPhone guide](docs/ios.md) has the steps.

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
| Y | Lyrics |
| T | Theme (Lacquer, Dot or Chrome) |
| S | System |
| F | Fullscreen |
| Esc | Close panels |

## Documentation

- [Windows guide](docs/windows.md): install, sound, troubleshooting,
  building from source.
- [Linux guide](docs/linux.md): install, sound devices, exclusive mode,
  frame rate.
- [iPhone guide](docs/ios.md): install, adding music, what differs from
  the desktop.
- [Visuals](docs/visuals.md): what each layer of each theme shows, and
  the motion settings.
- [Lyrics](docs/lyrics.md): where lines come from and how timing works.
- [Audio engine](docs/engine.md): the signal path, the verdict, known
  gaps.
- [Development](docs/development.md): running from source, the browser
  preview, tests, project layout, publishing a release.

## License

[MIT](LICENSE). The bundled Archivo font is under the
[SIL Open Font License](src/fonts/OFL-Archivo.txt).
