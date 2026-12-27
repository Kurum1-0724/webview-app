package com.example

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.Context
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color as ComposeColor
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONObject
import java.io.File

private val ObsidianBg = ComposeColor(0xFF0D0F14)

class MainActivity : ComponentActivity() {

  private var webViewRef: WebView? = null
  private var customFullscreenView: View? = null
  private var customViewCallback: WebChromeClient.CustomViewCallback? = null
  private val mainHandler = Handler(Looper.getMainLooper())

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT)
    )

    setContent {
      var isFullscreen by remember { mutableStateOf(false) }

      BackHandler(enabled = true) {
        if (customFullscreenView != null) {
          exitVideoFullscreen { isFullscreen = false }
          return@BackHandler
        }
        val wv = webViewRef
        if (wv != null) {
          wv.evaluateJavascript("(function(){ return window.handleAndroidBack ? window.handleAndroidBack() : false; })()") { result ->
            if (result != "true") {
              finish()
            }
          }
        } else {
          finish()
        }
      }

      val bridgeHolder = remember { arrayOfNulls<BangumiNativeBridge>(1) }

      DisposableEffect(Unit) {
        onDispose {
          mainHandler.removeCallbacksAndMessages(null)
          bridgeHolder[0]?.cleanup()
          bridgeHolder[0] = null
          webViewRef?.destroy()
          webViewRef = null
        }
      }

      Box(
        modifier = Modifier
          .fillMaxSize()
          .background(ObsidianBg)
          .then(
            if (isFullscreen) Modifier else Modifier.windowInsetsPadding(WindowInsets.safeDrawing)
          )
      ) {
        AndroidView(
          modifier = Modifier.fillMaxSize(),
          factory = { context ->
            val root = FrameLayout(context).apply {
              layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
              )
              setBackgroundColor(Color.parseColor("#0D0F14"))
            }

            val webView = WebView(context).apply {
              layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
              )
              setBackgroundColor(Color.parseColor("#0D0F14"))
              isVerticalScrollBarEnabled = false
              isHorizontalScrollBarEnabled = false
              overScrollMode = View.OVER_SCROLL_NEVER

              settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                mediaPlaybackRequiresUserGesture = false
                allowFileAccess = true
                mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                cacheMode = WebSettings.LOAD_DEFAULT
                useWideViewPort = true
                loadWithOverviewMode = true
                setSupportZoom(false)
                builtInZoomControls = false
                displayZoomControls = false
              }

              webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                  view: WebView?,
                  request: WebResourceRequest?
                ): Boolean {
                  val scheme = request?.url?.scheme?.lowercase() ?: return false
                  return scheme != "file" && scheme != "http" && scheme != "https"
                }
              }

              webChromeClient = object : WebChromeClient() {
                override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                  if (customFullscreenView != null) {
                    callback?.onCustomViewHidden()
                    return
                  }
                  customFullscreenView = view
                  customViewCallback = callback
                  if (view != null) {
                    root.addView(
                      view,
                      FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT
                      )
                    )
                  }
                  isFullscreen = true
                  applyImmersiveMode(true)
                }

                override fun onHideCustomView() {
                  exitVideoFullscreen { isFullscreen = false }
                }
              }

              val bridge = BangumiNativeBridge(
                activity = this@MainActivity,
                webView = this,
                onFullscreenChange = { enabled ->
                  mainHandler.post {
                    isFullscreen = enabled
                    applyImmersiveMode(enabled)
                  }
                }
              )
              bridgeHolder[0] = bridge
              addJavascriptInterface(bridge, "NativeBridge")

              loadUrl("file:///android_asset/index.html")
            }

            webViewRef = webView
            root.addView(webView)
            root
          }
        )
      }
    }
  }

  private fun exitVideoFullscreen(onStateChanged: () -> Unit) {
    val fsView = customFullscreenView
    if (fsView != null) {
      val parent = fsView.parent as? ViewGroup
      parent?.removeView(fsView)
    }
    customFullscreenView = null
    customViewCallback?.onCustomViewHidden()
    customViewCallback = null
    applyImmersiveMode(false)
    onStateChanged()
  }

  private fun applyImmersiveMode(enabled: Boolean) {
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    if (enabled) {
      controller.systemBarsBehavior =
        WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      controller.hide(WindowInsetsCompat.Type.systemBars())
      requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
    } else {
      controller.show(WindowInsetsCompat.Type.systemBars())
      requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    }
  }

  private class BangumiNativeBridge(
    private val activity: ComponentActivity,
    private val webView: WebView,
    private val onFullscreenChange: (Boolean) -> Unit
  ) {
    private val handler = Handler(Looper.getMainLooper())
    @Volatile private var destroyed = false
    private val downloadManager: DownloadManager? =
      activity.getSystemService(Context.DOWNLOAD_SERVICE) as? DownloadManager

    fun cleanup() {
      destroyed = true
      handler.removeCallbacksAndMessages(null)
    }

    /**
     * 若接入原生 ExoPlayer/Media3，在此拉起原生播放页并返回 true；
     * 返回 false 时前端自动降级使用 WebView <video> + hls.js 播放。
     */
    @JavascriptInterface
    fun play(url: String, title: String, headersJson: String): Boolean {
      return false
    }

    @JavascriptInterface
    fun pause() {
      // 原生播放器接入点：暂停当前播放会话
    }

    @JavascriptInterface
    fun seek(sec: Double) {
      // 原生播放器接入点：跳转至指定秒数
    }

    @JavascriptInterface
    fun onProgress(sec: Double) {
      // 原生层回调/记录当前播放秒数（可选与本地数据库或后台服务同步）
    }

    @JavascriptInterface
    fun onEnded() {
      // 原生层收到播放完毕事件（可用于清理通知栏媒体会话）
    }

    @JavascriptInterface
    fun download(url: String, filename: String, headersJson: String): Boolean {
      val dm = downloadManager ?: return false
      val uri = try {
        Uri.parse(url.trim())
      } catch (e: Exception) {
        return false
      }
      val scheme = uri.scheme?.lowercase() ?: return false
      if (scheme != "http" && scheme != "https") {
        return false
      }

      val safeName = File(filename.ifBlank { "bangumi_episode.mp4" }).name
        .replace(Regex("[\\\\/:*?\"<>|]"), "_")
        .ifBlank { "bangumi_episode.mp4" }

      return try {
        val request = DownloadManager.Request(uri).apply {
          setTitle(safeName)
          setDescription("正在离线下载番剧")
          setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
          setDestinationInExternalFilesDir(activity, Environment.DIRECTORY_DOWNLOADS, safeName)

          if (headersJson.isNotBlank()) {
            try {
              val headers = JSONObject(headersJson)
              val keys = headers.keys()
              while (keys.hasNext()) {
                val key = keys.next()
                val value = headers.optString(key, "")
                if (value.isNotBlank()) {
                  addRequestHeader(key, value)
                }
              }
            } catch (_: Exception) {
              // 忽略格式异常的请求头
            }
          }
        }
        val downloadId = dm.enqueue(request)
        pollDownloadStatus(dm, downloadId, url)
        true
      } catch (_: Exception) {
        false
      }
    }

    @JavascriptInterface
    fun setFullscreen(enabled: Boolean) {
      onFullscreenChange(enabled)
    }

    @JavascriptInterface
    fun setBrightness(value: Float) {
      handler.post {
        val lp = activity.window.attributes
        lp.screenBrightness = value.coerceIn(0.1f, 1.0f)
        activity.window.attributes = lp
      }
    }

    @JavascriptInterface
    fun setKeepScreenOn(enabled: Boolean) {
      handler.post {
        if (enabled) {
          activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else {
          activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
      }
    }

    private fun pollDownloadStatus(dm: DownloadManager, downloadId: Long, sourceUrl: String) {
      val runnable = object : Runnable {
        override fun run() {
          if (destroyed) return
          val query = DownloadManager.Query().setFilterById(downloadId)
          var finished = false
          try {
            dm.query(query)?.use { cursor ->
              if (cursor.moveToFirst()) {
                val statusIdx = cursor.getColumnIndex(DownloadManager.COLUMN_STATUS)
                val downloadedIdx =
                  cursor.getColumnIndex(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)
                val totalIdx = cursor.getColumnIndex(DownloadManager.COLUMN_TOTAL_SIZE_BYTES)

                val statusCode = if (statusIdx >= 0) cursor.getInt(statusIdx) else -1
                val downloaded = if (downloadedIdx >= 0) cursor.getLong(downloadedIdx) else 0L
                val total = if (totalIdx >= 0) cursor.getLong(totalIdx) else -1L
                val progress = if (total > 0L) ((downloaded * 100L) / total).toInt().coerceIn(0, 100) else 0

                val jsStatus = when (statusCode) {
                  DownloadManager.STATUS_SUCCESSFUL -> {
                    finished = true
                    "completed"
                  }
                  DownloadManager.STATUS_FAILED -> {
                    finished = true
                    "failed"
                  }
                  DownloadManager.STATUS_RUNNING -> "downloading"
                  else -> "queued"
                }
                val errText = if (jsStatus == "failed") "下载失败" else ""
                val quotedUrl = JSONObject.quote(sourceUrl)
                val quotedStatus = JSONObject.quote(jsStatus)
                val quotedErr = JSONObject.quote(errText)
                webView.evaluateJavascript(
                  "window.onNativeDownloadUpdate && window.onNativeDownloadUpdate($quotedUrl, $progress, $quotedStatus, $quotedErr);",
                  null
                )
              } else {
                finished = true
              }
            }
          } catch (_: Exception) {
            finished = true
          }
          if (!finished) {
            handler.postDelayed(this, 1000L)
          }
        }
      }
      handler.postDelayed(runnable, 500L)
    }
  }
}
