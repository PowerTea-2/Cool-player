package com.ethereal.player

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import androidx.annotation.Keep
import androidx.core.content.ContextCompat
import java.io.ByteArrayOutputStream
import java.lang.ref.WeakReference
import org.json.JSONArray
import org.json.JSONObject

/**
 * The seam between the Rust engine (`android.rs`) and the system. Rust calls
 * the [Keep] methods from its own threads, whether or not the window exists.
 */
@SuppressLint("StaticFieldLeak") // only ever the application context
object Engine {
  // Codes match android.rs's `command`.
  const val PLAY = 0
  const val PAUSE = 1
  const val NEXT = 2
  const val PREVIOUS = 3
  const val SEEK = 4

  val PERMISSION =
    if (Build.VERSION.SDK_INT >= 33) Manifest.permission.READ_MEDIA_AUDIO else Manifest.permission.READ_EXTERNAL_STORAGE

  /** What the engine can play; the rest of the index is left out. */
  private val PLAYABLE = setOf("flac", "mp3", "m4a", "wav", "ogg", "aac")

  private val main = Handler(Looper.getMainLooper())
  private lateinit var context: Context
  var ready = false
    private set
  var activity = WeakReference<MainActivity>(null)
  lateinit var controls: MediaControls
    private set

  init {
    System.loadLibrary("ethereal_player_lib")
  }

  private external fun attach(cache: String)
  external fun accessResult(granted: Boolean)
  external fun command(code: Int, value: Double)

  /** On the main thread, before the web view and the Rust app start. */
  fun start(app: Context) {
    if (ready) return
    ready = true
    context = app
    controls = MediaControls(app)
    attach(app.cacheDir.path)
  }

  // ------------------------------------------------------------ from Rust

  @Keep fun hasAccess() = ContextCompat.checkSelfPermission(context, PERMISSION) == PackageManager.PERMISSION_GRANTED

  @Keep
  fun requestAccess() {
    main.post { activity.get()?.askAccess() ?: accessResult(false) }
  }

  /** The system's index of music, as JSON in the shape of `scan::Track`. */
  @Keep
  @Suppress("DEPRECATION") // DATA: the engine opens files by path, which the permission allows
  fun musicLibrary(): String {
    val where =
      if (Build.VERSION.SDK_INT >= 29) MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL)
      else MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
    val columns = arrayOf(
      MediaStore.Audio.Media.DATA,
      MediaStore.Audio.Media.TITLE,
      MediaStore.Audio.Media.ARTIST,
      MediaStore.Audio.Media.ALBUM,
      MediaStore.Audio.Media.DURATION,
    )
    val list = JSONArray()
    context.contentResolver.query(where, columns, "${MediaStore.Audio.Media.IS_MUSIC} != 0", null, null)?.use { c ->
      while (c.moveToNext()) {
        val path = c.getString(0) ?: continue
        if (path.substringAfterLast('.').lowercase() !in PLAYABLE) continue
        list.put(
          JSONObject()
            .put("path", path)
            .put("title", c.getString(1) ?: path.substringAfterLast('/').substringBeforeLast('.'))
            .put("artist", known(c.getString(2)) ?: "Unknown Artist")
            .put("album", known(c.getString(3)) ?: "Unknown Album")
            .put("duration_secs", c.getLong(4) / 1000.0)
            // The index doesn't say; asking for a cover that isn't there
            // costs one read.
            .put("has_art", true),
        )
      }
    }
    return list.toString()
  }

  private fun known(name: String?) = name?.takeIf { it.isNotBlank() && it != MediaStore.UNKNOWN_STRING }

  /** A picture at about [size] pixels on its short side, as a JPEG. */
  @Keep
  fun shrink(image: ByteArray, size: Int): ByteArray? {
    val small = bitmap(image, size) ?: return null
    return ByteArrayOutputStream().also { small.compress(Bitmap.CompressFormat.JPEG, 88, it) }.toByteArray()
  }

  private fun bitmap(image: ByteArray, size: Int): Bitmap? {
    val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(image, 0, image.size, o)
    val short = minOf(o.outWidth, o.outHeight)
    if (short <= 0) return null
    // Halved while decoding, so a huge cover never exists in memory whole.
    o.inJustDecodeBounds = false
    o.inSampleSize = 1
    while (short / (o.inSampleSize * 2) >= size) o.inSampleSize *= 2
    val rough = BitmapFactory.decodeByteArray(image, 0, image.size, o) ?: return null
    val scale = size.toFloat() / minOf(rough.width, rough.height)
    if (scale >= 1f) return rough
    return Bitmap.createScaledBitmap(rough, maxOf(1, (rough.width * scale).toInt()), maxOf(1, (rough.height * scale).toInt()), true)
  }

  @Keep
  fun track(title: String, artist: String, album: String, durationSecs: Double, art: ByteArray?) {
    val cover = art?.let { bitmap(it, 512) }
    main.post { controls.track(title, artist, album, durationSecs, cover) }
  }

  @Keep
  fun playback(playing: Boolean, positionSecs: Double) {
    main.post { controls.playback(playing, positionSecs) }
  }
}
