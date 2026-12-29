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
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader
import com.gansxx.foliostream.updater.GitHubReleaseUpdater
import com.gansxx.foliostream.updater.UpdateInfo
import java.io.File
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private lateinit var assetLoader: WebViewAssetLoader
    private var isDarkTheme = true

    private val updaterExecutor = Executors.newSingleThreadExecutor()
    private var pendingInstallApk: File? = null
    private var progressDialog: AlertDialog? = null
    private var lastRootBackPressMs = 0L
    private var backDispatchInFlight = false

    private val installPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
            val apk = pendingInstallApk
            if (apk != null && apk.isFile && GitHubReleaseUpdater.canInstallPackages(this)) {
                pendingInstallApk = null
                launchApkInstaller(apk)
            }
        }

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
            addJavascriptInterface(UpdaterBridge(), "AndroidUpdater")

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
                    if (backDispatchInFlight) return
                    backDispatchInFlight = true
                    webView.evaluateJavascript(
                        "(function(){ return typeof window.__foliostreamHandleBack === 'function' ? Boolean(window.__foliostreamHandleBack()) : false; })()",
                    ) { rawResult ->
                        backDispatchInFlight = false
                        if (isFinishing || isDestroyed) return@evaluateJavascript
                        if (BackNavigationPolicy.wasHandledByWebApp(rawResult)) {
                            lastRootBackPressMs = 0L
                            return@evaluateJavascript
                        }
                        if (webView.canGoBack()) {
                            lastRootBackPressMs = 0L
                            webView.goBack()
                            return@evaluateJavascript
                        }
                        val now = System.currentTimeMillis()
                        if (BackNavigationPolicy.shouldExitOnRootBack(lastRootBackPressMs, now)) {
                            finish()
                        } else {
                            lastRootBackPressMs = now
                            Toast.makeText(
                                this@MainActivity,
                                "再滑一次退出墨流 FolioStream",
                                Toast.LENGTH_SHORT,
                            ).show()
                        }
                    }
                }
            },
        )

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState)
        } else {
            val callbackUrl = AppUrlPolicy.resolveAuthCallbackUrl(intent?.dataString)
            webView.loadUrl(callbackUrl ?: AppUrlPolicy.START_URL)
            maybeCheckForUpdatesOnLaunch()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val callbackUrl = AppUrlPolicy.resolveAuthCallbackUrl(intent.dataString)
        if (callbackUrl != null) {
            webView.loadUrl(callbackUrl)
        }
    }

    private fun maybeCheckForUpdatesOnLaunch() {
        val prefs = getSharedPreferences(UPDATER_PREFS, MODE_PRIVATE)
        val lastCheckMs = prefs.getLong(KEY_LAST_CHECK_MS, 0L)
        val now = System.currentTimeMillis()
        if (now - lastCheckMs < AUTO_CHECK_COOLDOWN_MS) return
        prefs.edit().putLong(KEY_LAST_CHECK_MS, now).apply()
        checkForUpdates(manual = false)
    }

    private fun checkForUpdates(manual: Boolean) {
        val repo = BuildConfig.GITHUB_REPO
        val currentVersion = BuildConfig.VERSION_NAME
        updaterExecutor.execute {
            try {
                val update = GitHubReleaseUpdater.checkLatestRelease(
                    ownerRepo = repo,
                    currentVersion = currentVersion,
                    userAgent = "FolioStream/$currentVersion",
                )
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    if (update != null) {
                        showUpdateAvailableDialog(update, currentVersion)
                    } else if (manual) {
                        AlertDialog.Builder(this)
                            .setTitle("已是最新版本")
                            .setMessage("当前版本 v$currentVersion 已是 GitHub Releases 最新版本。")
                            .setPositiveButton("确定", null)
                            .show()
                    }
                }
            } catch (err: Exception) {
                if (manual) {
                    runOnUiThread {
                        if (isFinishing || isDestroyed) return@runOnUiThread
                        AlertDialog.Builder(this)
                            .setTitle("检查更新失败")
                            .setMessage(err.message ?: "无法连接 GitHub Releases，请稍后重试。")
                            .setPositiveButton("打开 Releases") { _, _ ->
                                openExternalUrl(Uri.parse("https://github.com/$repo/releases/latest"))
                            }
                            .setNegativeButton("取消", null)
                            .show()
                    }
                }
            }
        }
    }

    private fun showUpdateAvailableDialog(info: UpdateInfo, currentVersion: String) {
        val notes = info.releaseNotes.ifBlank { "包含性能优化与问题修复。" }.take(1200)
        val asset = info.asset
        val message = "当前版本：v$currentVersion\n最新版本：${info.latestTag}\n\n更新说明：\n$notes"

        val builder = AlertDialog.Builder(this)
            .setTitle("发现新版本 ${info.latestTag}")
            .setMessage(message)
            .setNeutralButton("前往 GitHub") { _, _ ->
                openExternalUrl(Uri.parse(info.htmlUrl))
            }
            .setNegativeButton("稍后", null)

        if (asset != null) {
            builder.setPositiveButton("立即下载并安装") { _, _ ->
                startApkDownload(asset.downloadUrl, asset.name, asset.sha256Digest)
            }
        } else {
            builder.setPositiveButton("打开下载页") { _, _ ->
                openExternalUrl(Uri.parse(info.htmlUrl))
            }
        }
        builder.show()
    }

    private fun startApkDownload(downloadUrl: String, fileName: String, expectedSha256: String?) {
        val padPx = (24 * resources.displayMetrics.density).toInt()
        val label = TextView(this).apply { text = "正在从 GitHub Releases 下载更新..." }
        val bar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            isIndeterminate = false
            max = 100
            progress = 0
        }
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(padPx, padPx, padPx, padPx / 2)
            addView(label)
            addView(bar)
        }

        progressDialog?.dismiss()
        progressDialog = AlertDialog.Builder(this)
            .setTitle("正在下载更新")
            .setView(layout)
            .setCancelable(false)
            .show()

        updaterExecutor.execute {
            try {
                val apkFile = GitHubReleaseUpdater.downloadApkToCache(
                    context = this,
                    downloadUrl = downloadUrl,
                    fileName = fileName,
                    expectedSha256 = expectedSha256,
                    onProgress = { downloaded, total ->
                        if (total > 0) {
                            val pct = ((downloaded * 100L) / total).toInt().coerceIn(0, 100)
                            runOnUiThread {
                                bar.progress = pct
                                label.text = "正在下载：$pct%"
                            }
                        }
                    },
                )
                runOnUiThread {
                    progressDialog?.dismiss()
                    progressDialog = null
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    if (GitHubReleaseUpdater.canInstallPackages(this)) {
                        launchApkInstaller(apkFile)
                    } else {
                        pendingInstallApk = apkFile
                        AlertDialog.Builder(this)
                            .setTitle("需要允许安装权限")
                            .setMessage("请在系统设置中允许「墨流 FolioStream」安装未知来源应用，授权返回后将自动继续安装。")
                            .setPositiveButton("去授权") { _, _ ->
                                installPermissionLauncher.launch(
                                    GitHubReleaseUpdater.buildUnknownSourcesSettingsIntent(this),
                                )
                            }
                            .setNegativeButton("取消", null)
                            .show()
                    }
                }
            } catch (err: Exception) {
                runOnUiThread {
                    progressDialog?.dismiss()
                    progressDialog = null
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    AlertDialog.Builder(this)
                        .setTitle("下载更新失败")
                        .setMessage(err.message ?: "网络异常或校验失败，请前往 GitHub Releases 手动下载。")
                        .setPositiveButton("打开 Releases") { _, _ ->
                            openExternalUrl(Uri.parse("https://github.com/${BuildConfig.GITHUB_REPO}/releases/latest"))
                        }
                        .setNegativeButton("关闭", null)
                        .show()
                }
            }
        }
    }

    private fun launchApkInstaller(apkFile: File) {
        try {
            startActivity(GitHubReleaseUpdater.buildInstallApkIntent(this, apkFile))
        } catch (err: Exception) {
            AlertDialog.Builder(this)
                .setTitle("无法启动安装器")
                .setMessage(err.message ?: "请前往 GitHub Releases 手动下载安装。")
                .setPositiveButton("确定", null)
                .show()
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

    private inner class UpdaterBridge {
        @JavascriptInterface
        fun getAppVersion(): String = BuildConfig.VERSION_NAME

        @JavascriptInterface
        fun getGithubRepo(): String = BuildConfig.GITHUB_REPO

        @JavascriptInterface
        fun checkForUpdates() {
            runOnUiThread {
                if (!isFinishing && !isDestroyed) {
                    this@MainActivity.checkForUpdates(manual = true)
                }
            }
        }

        @JavascriptInterface
        fun openReleasesPage() {
            runOnUiThread {
                openExternalUrl(Uri.parse("https://github.com/${BuildConfig.GITHUB_REPO}/releases/latest"))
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
        progressDialog?.dismiss()
        progressDialog = null
        updaterExecutor.shutdownNow()
        webView.destroy()
        super.onDestroy()
    }

    companion object {
        private const val UPDATER_PREFS = "foliostream_updater_prefs"
        private const val KEY_LAST_CHECK_MS = "last_check_ms"
        private const val AUTO_CHECK_COOLDOWN_MS = 12L * 60L * 60L * 1000L
    }
}
