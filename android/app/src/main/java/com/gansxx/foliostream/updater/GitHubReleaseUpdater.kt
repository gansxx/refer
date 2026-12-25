package com.gansxx.foliostream.updater

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import org.json.JSONObject

object GitHubReleaseUpdater {
    private const val CONNECT_TIMEOUT_MS = 10_000
    private const val READ_TIMEOUT_MS = 15_000
    private const val UPDATES_SUBDIR = "updates"
    private const val MAX_REDIRECTS = 5

    fun checkLatestRelease(
        ownerRepo: String,
        currentVersion: String,
        userAgent: String = "FolioStream/$currentVersion",
    ): UpdateInfo? {
        val apiUrl = "https://api.github.com/repos/$ownerRepo/releases/latest"
        val conn = (URL(apiUrl).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = CONNECT_TIMEOUT_MS
            readTimeout = READ_TIMEOUT_MS
            setRequestProperty("Accept", "application/vnd.github+json")
            setRequestProperty("X-GitHub-Api-Version", "2022-11-28")
            setRequestProperty("User-Agent", userAgent)
        }
        try {
            val code = conn.responseCode
            if (code == HttpURLConnection.HTTP_NOT_FOUND) return null
            if (code !in 200..299) {
                throw IllegalStateException("GitHub Releases API returned HTTP $code")
            }
            val body = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            val json = JSONObject(body)
            val tagName = json.optString("tag_name").trim()
            if (tagName.isEmpty() || !AppUpdatePolicy.isNewerVersion(tagName, currentVersion)) {
                return null
            }

            val assetsJson = json.optJSONArray("assets")
            val parsedAssets = buildList {
                if (assetsJson != null) {
                    for (i in 0 until assetsJson.length()) {
                        val item = assetsJson.optJSONObject(i) ?: continue
                        val name = item.optString("name").trim()
                        val dlUrl = item.optString("browser_download_url").trim()
                        if (name.isEmpty() || dlUrl.isEmpty()) continue
                        add(
                            ReleaseAsset(
                                name = name,
                                downloadUrl = dlUrl,
                                sizeBytes = item.optLong("size", 0L),
                                sha256Digest = AppUpdatePolicy.normalizeSha256Digest(
                                    if (item.isNull("digest")) null else item.optString("digest"),
                                ),
                            ),
                        )
                    }
                }
            }

            return UpdateInfo(
                latestTag = tagName,
                latestVersion = tagName.removePrefix("v"),
                releaseName = json.optString("name").ifBlank { tagName },
                releaseNotes = json.optString("body").trim(),
                htmlUrl = json.optString("html_url").ifBlank {
                    "https://github.com/$ownerRepo/releases/latest"
                },
                asset = AppUpdatePolicy.selectPreferredApkAsset(parsedAssets),
            )
        } finally {
            conn.disconnect()
        }
    }

    fun downloadApkToCache(
        context: Context,
        downloadUrl: String,
        fileName: String,
        expectedSha256: String? = null,
        onProgress: ((downloadedBytes: Long, totalBytes: Long) -> Unit)? = null,
    ): File {
        require(AppUpdatePolicy.isTrustedGitHubDownloadUrl(downloadUrl)) {
            "Untrusted APK download URL: $downloadUrl"
        }

        val updatesDir = File(context.cacheDir, UPDATES_SUBDIR).apply { mkdirs() }
        updatesDir.listFiles()?.forEach { it.delete() }

        val safeName = fileName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
        val targetFile = File(updatesDir, safeName)
        val tempFile = File(updatesDir, "$safeName.part")

        var currentUrl = downloadUrl
        var conn: HttpURLConnection? = null
        try {
            for (hop in 0 until MAX_REDIRECTS) {
                require(AppUpdatePolicy.isTrustedGitHubDownloadUrl(currentUrl)) {
                    "Untrusted redirect target: $currentUrl"
                }
                val nextConn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = false
                    requestMethod = "GET"
                    connectTimeout = CONNECT_TIMEOUT_MS
                    readTimeout = READ_TIMEOUT_MS
                }
                val code = nextConn.responseCode
                if (code in 300..399) {
                    val location = nextConn.getHeaderField("Location")
                        ?: throw IllegalStateException("Redirect ($code) missing Location header")
                    nextConn.disconnect()
                    currentUrl = URL(URL(currentUrl), location).toString()
                    continue
                }
                if (code !in 200..299) {
                    nextConn.disconnect()
                    throw IllegalStateException("APK download failed with HTTP $code")
                }
                conn = nextConn
                break
            }

            val activeConn = conn ?: throw IllegalStateException("Too many redirects while downloading APK")
            val totalBytes = activeConn.contentLengthLong
            val digest = MessageDigest.getInstance("SHA-256")
            var downloaded = 0L
            val buffer = ByteArray(16 * 1024)

            activeConn.inputStream.use { input ->
                FileOutputStream(tempFile).use { output ->
                    while (true) {
                        val read = input.read(buffer)
                        if (read <= 0) break
                        output.write(buffer, 0, read)
                        digest.update(buffer, 0, read)
                        downloaded += read
                        onProgress?.invoke(downloaded, totalBytes)
                    }
                    output.flush()
                }
            }

            val normalizedExpected = AppUpdatePolicy.normalizeSha256Digest(expectedSha256)
            if (normalizedExpected != null) {
                val actualHex = digest.digest().joinToString("") { "%02x".format(it) }
                if (actualHex != normalizedExpected) {
                    tempFile.delete()
                    throw SecurityException("APK SHA-256 校验失败，已拒绝安装。")
                }
            }

            if (targetFile.exists()) targetFile.delete()
            if (!tempFile.renameTo(targetFile)) {
                tempFile.copyTo(targetFile, overwrite = true)
                tempFile.delete()
            }
            return targetFile
        } catch (err: Exception) {
            tempFile.delete()
            throw err
        } finally {
            conn?.disconnect()
        }
    }

    fun canInstallPackages(context: Context): Boolean =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.packageManager.canRequestPackageInstalls()
        } else {
            true
        }

    fun buildUnknownSourcesSettingsIntent(context: Context): Intent =
        Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:${context.packageName}"),
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    fun buildInstallApkIntent(context: Context, apkFile: File): Intent {
        val uri = FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            apkFile,
        )
        return Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
    }
}
