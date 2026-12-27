# Discover

Press D, or the compass in the title bar. Discover holds two tools that do
different jobs and don't depend on each other:

| | Search | Import |
| --- | --- | --- |
| Does | Finds music and gives you its link | Brings the audio at a link into your library |
| Needs | An internet connection; yt-dlp for YouTube only | yt-dlp, and FFmpeg for some formats |
| Works on | Windows, Linux, Android | Windows, Linux |

A search result never goes to Import by itself, and Import never searches.

## Search

Type a song, artist or album and choose **Songs**, **Albums** or
**Artists**. The sources are asked at the same time, and each answers on
its own, so one that is slow or down doesn't hold up the others:

- **YouTube** (Windows and Linux): videos, playlists and channels, uploaded by
  anyone. It's listed through [yt-dlp](#set-up-yt-dlp-and-ffmpeg), which here
  only reads the results and downloads nothing. Without yt-dlp, the other
  sources work as usual.
- **Apple Music** and **Deezer**: catalogues of releases delivered by labels
  and distributors.
- **Internet Archive**: concerts, netlabels and old records uploaded by its
  community.
- **MusicBrainz**: a community database of recordings, with details and
  links but nothing to listen to.

Click a result to see everything the source says about it, then **Open** it in
your browser, **Copy link**, or **Copy artist and title**. Nothing is
downloaded and no file is made.

Labels such as *Live*, *Remix* or *Cover* are bright when the source states
them, and dim when they're only read from the title. Anything a source
doesn't say is left out.

On YouTube, the name under a title is the uploader, who needn't be the artist.
*Official audio* in bright means that YouTube got the track from its label or
distributor.

Answers are kept for half an hour, so the same search isn't sent twice.

## Import

> [!IMPORTANT]
> Import only what you have the right to download: your own uploads, works
> whose license allows it, or with the owner's permission. That a link works
> doesn't mean its owner allows it. The player doesn't sign in for you and
> doesn't get round copy protection, paywalls or country limits.

1. Paste a link (**Paste** takes it from the clipboard) and choose
   **Inspect**. yt-dlp reads the page and lists the audio it offers. Nothing
   is downloaded yet.
2. Check the title, artist and album, and correct them if you like.
3. Choose a source format and what to save it as, then **Import to
   library**.

The file goes into the folder the library shows, named "Artist - Title", and
appears in the list. A file already there is never replaced: if the name is
taken, the new one gets a number. If the library seems to have the track
already (same title, artist and length), you're asked before it's added
again.

Imports wait in line and run one at a time. Each can be cancelled, and
retried if it fails. A download that fails, stops short or can't be played
leaves nothing in the library.

### What to save it as

- **Original** keeps the sound as the site has it. It's offered for what the
  player can play: MP3, AAC, ALAC, FLAC, Vorbis and PCM. Opus isn't among
  them.
- **MP3** encodes the sound again. MP3 is always lossy: from a lossy source a
  little more is lost, and no setting brings anything back.
- **FLAC** keeps exactly what the source decodes to. From a lossless source
  that is the original; from a lossy one it's a larger file that sounds the
  same as the source.

Before the import, you see what the page states about each format; what it
doesn't state is left out. Afterwards, the codec, sample rate and bitrate
shown are read from the finished file. The bit depth appears only for
lossless files, because lossy ones have none. A FLAC made from a lossy source
often says 24-bit: that is how the decoded sound is stored, not a sign of
better quality.

### Set up yt-dlp and FFmpeg

Neither comes with the player. It looks for each of them when you open
Import, and says which is missing. After installing, choose **Check again**;
if it still isn't found, restart the player.

Windows:

```powershell
winget install yt-dlp.yt-dlp
```

```powershell
winget install Gyan.FFmpeg
```

Linux (Debian and Ubuntu; other distributions have the same packages):

```bash
sudo apt install pipx ffmpeg
```

```bash
pipx install "yt-dlp[default]"
```

A distribution's own yt-dlp package is often too old to work.

FFmpeg is needed for MP3, FLAC, and sources that send their audio inside
another kind of file. Without it, formats the player can play as they are
still import.

### When it doesn't work

- **"Updating it may help"**: sites change often, and yt-dlp has to follow.
  After two months the player suggests an update, with the command for the
  way yours was installed. It never updates yt-dlp itself.
- **YouTube fails or offers few formats**: yt-dlp needs a JavaScript runtime
  for it, such as [Deno](https://deno.com). See
  [yt-dlp's guide](https://github.com/yt-dlp/yt-dlp/wiki/EJS).
- **The link is a list**: open it and copy the link of one track.
- **Your yt-dlp settings have no effect**: the player leaves them out on
  purpose, since they can run commands or save files elsewhere.

Hold the pointer over a failed import to see yt-dlp's own message. It's also
in the player's log.
