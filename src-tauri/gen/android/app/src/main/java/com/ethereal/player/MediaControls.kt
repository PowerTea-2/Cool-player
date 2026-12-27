package com.ethereal.player

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.drawable.Icon
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.content.ContextCompat

/**
 * Everything outside the window that shows or steers playback: the lock
 * screen and notification, headset and Bluetooth buttons, and the manners
 * expected of a player (stop for a call, stop when headphones come out).
 * Main thread only.
 */
class MediaControls(private val context: Context) {
  private val main = Handler(Looper.getMainLooper())
  private val audio = context.getSystemService(AudioManager::class.java)
  private val notifications = context.getSystemService(NotificationManager::class.java)
  private val wake = context.getSystemService(PowerManager::class.java)
    .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "EtherealPlayer:playback")
    .apply { setReferenceCounted(false) }

  private var title = ""
  private var artist = ""
  private var cover: Bitmap? = null
  private var playing = false
  private var hasFocus = false
  /** Paused for something passing, like a call; carries on after it. */
  private var resumeAfter = false
  private var listening = false

  private val session = MediaSession(context, "EtherealPlayer").apply {
    setCallback(
      object : MediaSession.Callback() {
        override fun onPlay() = Engine.command(Engine.PLAY, 0.0)
        override fun onPause() = Engine.command(Engine.PAUSE, 0.0)
        override fun onStop() = Engine.command(Engine.PAUSE, 0.0)
        override fun onSkipToNext() = Engine.command(Engine.NEXT, 0.0)
        override fun onSkipToPrevious() = Engine.command(Engine.PREVIOUS, 0.0)
        override fun onSeekTo(pos: Long) = Engine.command(Engine.SEEK, pos / 1000.0)
      },
      main,
    )
  }

  private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
    .setAudioAttributes(
      AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build(),
    )
    .setOnAudioFocusChangeListener({ change ->
      when (change) {
        AudioManager.AUDIOFOCUS_GAIN -> {
          hasFocus = true
          if (resumeAfter) Engine.command(Engine.PLAY, 0.0)
          resumeAfter = false
        }
        AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
          resumeAfter = playing
          Engine.command(Engine.PAUSE, 0.0)
        }
        AudioManager.AUDIOFOCUS_LOSS -> {
          hasFocus = false
          resumeAfter = false
          Engine.command(Engine.PAUSE, 0.0)
        }
        // For a passing notification sound the system lowers the music itself.
      }
    }, main)
    .build()

  private val headphonesOut = object : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) = Engine.command(Engine.PAUSE, 0.0)
  }

  /** Paused this long, the notification can go and the system may reclaim the app. */
  private val retire = Runnable { close() }

  init {
    notifications.createNotificationChannel(
      NotificationChannel(CHANNEL, context.getString(R.string.playback_channel), NotificationManager.IMPORTANCE_LOW).apply {
        setShowBadge(false)
      },
    )
  }

  fun track(title: String, artist: String, album: String, durationSecs: Double, cover: Bitmap?) {
    this.title = title
    this.artist = artist
    this.cover = cover
    session.setMetadata(
      MediaMetadata.Builder()
        .putString(MediaMetadata.METADATA_KEY_TITLE, title)
        .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
        .putString(MediaMetadata.METADATA_KEY_ALBUM, album)
        .putLong(MediaMetadata.METADATA_KEY_DURATION, (durationSecs * 1000).toLong())
        .putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, cover)
        .build(),
    )
  }

  fun playback(playing: Boolean, positionSecs: Double) {
    this.playing = playing
    session.setPlaybackState(
      PlaybackState.Builder()
        .setActions(
          PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_STOP or
            PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS or PlaybackState.ACTION_SEEK_TO,
        )
        // From here the system moves the position on by itself.
        .setState(if (playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED, (positionSecs * 1000).toLong(), if (playing) 1f else 0f)
        .build(),
    )
    main.removeCallbacks(retire)
    if (playing) begin() else rest()
  }

  private fun begin() {
    resumeAfter = false
    if (!hasFocus) hasFocus = audio.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    if (!hasFocus) {
      // A call has the phone.
      Engine.command(Engine.PAUSE, 0.0)
      return
    }
    session.isActive = true
    @Suppress("WakelockTimeout") // released on pause, however long the music is
    wake.acquire()
    if (!listening) {
      ContextCompat.registerReceiver(
        context, headphonesOut, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), ContextCompat.RECEIVER_NOT_EXPORTED,
      )
      listening = true
    }
    try {
      ContextCompat.startForegroundService(context, Intent(context, PlaybackService::class.java))
    } catch (e: IllegalStateException) {
      // Started from the background with no button press behind it. The
      // music plays; the system may just not let it for long.
      Log.w("EtherealPlayer", "no foreground service: $e")
    }
  }

  private fun rest() {
    if (wake.isHeld) wake.release()
    if (listening) {
      context.unregisterReceiver(headphonesOut)
      listening = false
    }
    if (PlaybackService.running) notifications.notify(NOTIFICATION, notification())
    main.postDelayed(retire, RETIRE_AFTER_MS)
  }

  /** Lets go of everything; the next play takes it up again. */
  fun close() {
    main.removeCallbacks(retire)
    resumeAfter = false
    if (hasFocus) audio.abandonAudioFocusRequest(focus)
    hasFocus = false
    session.isActive = false
    context.stopService(Intent(context, PlaybackService::class.java))
  }

  fun notification(): Notification {
    val open = PendingIntent.getActivity(
      context, 0, Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE,
    )
    return Notification.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.ic_notification)
      .setLargeIcon(cover)
      .setContentTitle(title)
      .setContentText(artist)
      .setContentIntent(open)
      .setShowWhen(false)
      .setOngoing(playing)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .setCategory(Notification.CATEGORY_TRANSPORT)
      .addAction(action(R.drawable.ic_previous, R.string.previous, Engine.PREVIOUS))
      .addAction(if (playing) action(R.drawable.ic_pause, R.string.pause, Engine.PAUSE) else action(R.drawable.ic_play, R.string.play, Engine.PLAY))
      .addAction(action(R.drawable.ic_next, R.string.next, Engine.NEXT))
      .setStyle(Notification.MediaStyle().setMediaSession(session.sessionToken).setShowActionsInCompactView(0, 1, 2))
      .build()
  }

  private fun action(icon: Int, label: Int, code: Int): Notification.Action {
    val press = PendingIntent.getService(
      context, code + 1, Intent(context, PlaybackService::class.java).setAction(PlaybackService.PRESS).putExtra(PlaybackService.CODE, code),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    return Notification.Action.Builder(Icon.createWithResource(context, icon), context.getString(label), press).build()
  }

  companion object {
    const val NOTIFICATION = 1
    private const val CHANNEL = "playback"
    private const val RETIRE_AFTER_MS = 10 * 60 * 1000L
  }
}
