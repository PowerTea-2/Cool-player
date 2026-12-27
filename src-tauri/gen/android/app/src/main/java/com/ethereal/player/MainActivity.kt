package com.ethereal.player

import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.content.Intent
import android.provider.Settings
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.lang.ref.WeakReference

/** The window: the web interface, edge to edge, and the permission dialog. */
class MainActivity : TauriActivity() {
  private var web: WebView? = null

  /** Top, right, bottom, left, in CSS pixels. */
  @Volatile private var insets = "0,0,0,0"

  private val access = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
    // Turned down for good, the system answers without showing anything;
    // the app's settings page is then the only way left.
    val settled = !granted && !shouldShowRequestPermissionRationale(Engine.PERMISSION)
    val before = getPreferences(MODE_PRIVATE)
    if (settled && before.getBoolean(TURNED_DOWN, false)) {
      startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
    }
    before.edit().putBoolean(TURNED_DOWN, !granted).apply()
    Engine.accessResult(granted)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    Engine.start(applicationContext)
    Engine.activity = WeakReference(this)
    // Light bar icons in every theme: the stage is always dark.
    enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
    super.onCreate(savedInstanceState)
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        // The page closes what it has open, or says it had nothing to.
        // Leaving keeps the app alive, so coming back is instant.
        val page = web ?: return leave()
        page.evaluateJavascript("Boolean(window.phoneBack?.())") { if (it != "true") leave() }
      }
    })
  }

  private fun leave() {
    moveTaskToBack(true)
  }

  fun askAccess() = access.launch(Engine.PERMISSION)

  override fun onWebViewCreate(webView: WebView) {
    web = webView
    webView.setBackgroundColor(Color.rgb(5, 5, 6))
    webView.overScrollMode = WebView.OVER_SCROLL_NEVER
    webView.addJavascriptInterface(Page(), "PhoneHost")
    ViewCompat.setOnApplyWindowInsetsListener(webView) { v, all ->
      val i = all.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val keyboard = all.getInsets(WindowInsetsCompat.Type.ime()).bottom
      val d = v.resources.displayMetrics.density
      insets = listOf(i.top, i.right, maxOf(i.bottom, keyboard), i.left).joinToString(",") { (it / d).toString() }
      webView.evaluateJavascript("window.phoneInsets?.('$insets')", null)
      all
    }
  }

  /** What the page can ask of the window. Called on a thread of its own. */
  private inner class Page {
    @JavascriptInterface fun insets(): String = insets

    @JavascriptInterface
    fun keepScreenOn(on: Boolean) = runOnUiThread {
      val flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
      if (on) window.addFlags(flag) else window.clearFlags(flag)
    }
  }

  private companion object {
    const val TURNED_DOWN = "access-turned-down"
  }
}
