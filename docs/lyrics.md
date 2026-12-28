# Lyrics

Press Y, or use the button in the dock. The cover slides left and
the lines appear on the right (on narrow windows, under a smaller
cover). Click a line to jump to it.

Lyrics are looked for in this order:

1. `Song.lrc` beside `Song.flac` (any case).
2. The file's own tags (`LYRICS`, `UNSYNCEDLYRICS`, `SYNCEDLYRICS`, ID3
   USLT). A timed copy wins over a plain one.
3. [LRCLIB](https://lrclib.net), if **Look up lyrics online** is on
   (System → Lyrics; on by default). The request carries the artist,
   title, album and length, and nothing else. Answers, including "not
   found", are cached in your cache folder under
   `ethereal-player/lyrics` (on Linux, `~/.cache/ethereal-player/lyrics`).
   Misses are asked again after a week.

System → Lyrics says where the current lines came from.

Timed lyrics (LRC, including enhanced LRC with per-word times) light up as
they are sung. Plain lyrics scroll with the track. Long instrumental gaps
show dots that swell with the music and pulse on its beat. If the lines
run early or late, move **Timing** in System → Lyrics.

There's no editor: to fix a wrong match from LRCLIB, put a `.lrc` file
beside the track.
