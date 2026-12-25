package com.gansxx.foliostream.updater

import java.net.URI

data class Semver(
    val major: Int,
    val minor: Int,
    val patch: Int,
) : Comparable<Semver> {
    override fun compareTo(other: Semver): Int =
        compareValuesBy(this, other, Semver::major, Semver::minor, Semver::patch)
}

data class ReleaseAsset(
    val name: String,
    val downloadUrl: String,
    val sizeBytes: Long,
    val sha256Digest: String? = null,
)

data class UpdateInfo(
    val latestTag: String,
    val latestVersion: String,
    val releaseName: String,
    val releaseNotes: String,
    val htmlUrl: String,
    val asset: ReleaseAsset?,
)

/**
 * Pure JVM policy helpers (zero Android framework dependencies).
 */
object AppUpdatePolicy {
    private val SEMVER_REGEX = Regex("""^v?(\d+)\.(\d+)\.(\d+)$""")
    private val SHA256_HEX_REGEX = Regex("""^[0-9a-fA-F]{64}$""")
    private val TRUSTED_DOWNLOAD_HOSTS = setOf(
        "github.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
    )

    fun parseSemver(raw: String?): Semver? {
        val match = SEMVER_REGEX.matchEntire(raw?.trim().orEmpty()) ?: return null
        val (maj, min, pat) = match.destructured
        return Semver(
            major = maj.toIntOrNull() ?: return null,
            minor = min.toIntOrNull() ?: return null,
            patch = pat.toIntOrNull() ?: return null,
        )
    }

    fun isNewerVersion(remoteTag: String, currentVersion: String): Boolean {
        val remote = parseSemver(remoteTag) ?: return false
        val current = parseSemver(currentVersion) ?: return false
        return remote > current
    }

    fun selectPreferredApkAsset(assets: List<ReleaseAsset>): ReleaseAsset? {
        val apks = assets.filter {
            val lower = it.name.lowercase()
            lower.endsWith(".apk") &&
                !lower.endsWith("-unsigned.apk") &&
                !lower.endsWith("-debug.apk") &&
                isTrustedGitHubDownloadUrl(it.downloadUrl)
        }
        return apks.firstOrNull { it.name.lowercase().endsWith("-release.apk") }
            ?: apks.firstOrNull()
    }

    fun isTrustedGitHubDownloadUrl(url: String): Boolean {
        val uri = try {
            URI(url.trim())
        } catch (_: Exception) {
            return false
        }
        if (!uri.scheme.equals("https", ignoreCase = true)) return false
        val host = uri.host?.lowercase() ?: return false
        return host in TRUSTED_DOWNLOAD_HOSTS || host.endsWith(".githubusercontent.com")
    }

    fun normalizeSha256Digest(raw: String?): String? {
        val cleaned = raw?.trim().orEmpty().removePrefix("sha256:").removePrefix("SHA256:")
        return cleaned.takeIf { SHA256_HEX_REGEX.matches(it) }?.lowercase()
    }
}
