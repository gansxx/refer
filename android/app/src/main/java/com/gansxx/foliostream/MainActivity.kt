package com.gansxx.foliostream

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader

class MainActivity : AppCompatActivity() {

    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private lateinit var assetLoader: WebViewAssetLoader
    private var isDarkTheme = true

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Draw behind system bars and apply explicit safe padding so notches/cutouts never overlap UI
        WindowCompat.setDecorFitsSystemWindows(window, false)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }

        assetLoader = WebViewAssetLoader.Builder()
            .setDomain(AppUrlPolicy.APP_DOMAIN)
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        rootContainer = FrameLayout(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            setBackgroundColor(DisplayInsetsPolicy.resolveBarBackgroundColor(isDarkTheme))
        }

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            setBackgroundColor(DisplayInsetsPolicy.resolveBarBackgroundColor(isDarkTheme))
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                @Suppress("DEPRECATION")
                databaseEnabled = true
                mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                allowFileAccess = false
                allowContentAccess = true
                mediaPlaybackRequiresUserGesture = false
            }

            addJavascriptInterface(SystemUiBridge(), "AndroidSystemUi")

            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest,
                ): WebResourceResponse? {
                    val uri = request.url
                    val response = assetLoader.shouldInterceptRequest(uri)
                    if (response != null) {
                        return response
                    }
                    if (request.isForMainFrame &&
                        AppUrlPolicy.shouldFallbackToSpaIndex(uri.host, uri.path)
                    ) {
                        return assetLoader.shouldInterceptRequest(Uri.parse(AppUrlPolicy.START_URL))
                    }
                    return null
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest,
                ): Boolean {
                    val urlString = request.url.toString()
                    if (AppUrlPolicy.shouldOpenExternally(urlString)) {
                        return openExternalUrl(request.url)
                    }
                    return false
                }
            }
        }

        rootContainer.addView(webView)
        setContentView(rootContainer)
        applySystemBarAppearance(isDarkTheme)

        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, windowInsets ->
            val sysBars = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars())
            val cutout = windowInsets.getInsets(WindowInsetsCompat.Type.displayCutout())
            val ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
            val safe = DisplayInsetsPolicy.computeSafePadding(
                systemBarLeft = sysBars.left,
                systemBarTop = sysBars.top,
                systemBarRight = sysBars.right,
                systemBarBottom = sysBars.bottom,
                cutoutLeft = cutout.left,
                cutoutTop = cutout.top,
                cutoutRight = cutout.right,
                cutoutBottom = cutout.bottom,
                imeBottom = ime.bottom,
            )
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(rootContainer)

        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                    }
                }
            },
        )

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState)
        } else {
            webView.loadUrl(AppUrlPolicy.START_URL)
        }
    }

    private fun applySystemBarAppearance(isDark: Boolean) {
        val bgColor = DisplayInsetsPolicy.resolveBarBackgroundColor(isDark)
        rootContainer.setBackgroundColor(bgColor)
        webView.setBackgroundColor(bgColor)
        @Suppress("DEPRECATION")
        run {
            window.statusBarColor = bgColor
            window.navigationBarColor = bgColor
        }
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.isAppearanceLightStatusBars = !isDark
        controller.isAppearanceLightNavigationBars = !isDark
    }

    private inner class SystemUiBridge {
        @JavascriptInterface
        fun setThemeMode(mode: String) {
            val nextDark = mode != "light"
            runOnUiThread {
                if (isDarkTheme != nextDark) {
                    isDarkTheme = nextDark
                    applySystemBarAppearance(nextDark)
                }
            }
        }
    }

    private fun openExternalUrl(uri: Uri): Boolean =
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri))
            true
        } catch (_: Exception) {
            false
        }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onDestroy() {
        webView.destroy()
        super.onDestroy()
    }
}
