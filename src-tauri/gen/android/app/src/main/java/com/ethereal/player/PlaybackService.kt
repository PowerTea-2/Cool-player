package com.ethereal.player

import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder

/**
 * Tells the system that music is playing, so it leaves the app running with
 * the window closed or the screen off. The playing itself is the engine's.
 */
class PlaybackService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // Only a system restart after the app was killed gets here unstarted.
    if (!Engine.ready) {
      stopSelf()
      return START_NOT_STICKY
    }
    val notification = Engine.controls.notification()
    if (Build.VERSION.SDK_INT >= 29) {
      startForeground(MediaControls.NOTIFICATION, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
    } else {
      startForeground(MediaControls.NOTIFICATION, notification)
    }
    running = true
    if (intent?.action == PRESS) Engine.command(intent.getIntExtra(CODE, Engine.PAUSE), 0.0)
    return START_NOT_STICKY
  }

  /** Swiped away from the recent apps: the user is done with it. */
  override fun onTaskRemoved(rootIntent: Intent?) {
    Engine.command(Engine.PAUSE, 0.0)
    Engine.controls.close()
  }

  override fun onDestroy() {
    running = false
  }

  companion object {
    const val PRESS = "com.ethereal.player.PRESS"
    const val CODE = "code"

    var running = false
      private set
  }
}
