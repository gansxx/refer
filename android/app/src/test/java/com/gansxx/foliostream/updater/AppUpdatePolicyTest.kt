package com.gansxx.foliostream.updater

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AppUpdatePolicyTest {

    @Test
    fun semverParsingAndComparisonWorkAsExpected() {
        assertEquals(Semver(1, 2, 3), AppUpdatePolicy.parseSemver("v1.2.3"))
        assertEquals(Semver(0, 10, 0), AppUpdatePolicy.parseSemver("0.10.0"))
        assertNull(AppUpdatePolicy.parseSemver("v1.2"))
        assertNull(AppUpdatePolicy.parseSemver("latest"))

        assertTrue(AppUpdatePolicy.isNewerVersion("v0.1.3", "0.1.2"))
        assertTrue(AppUpdatePolicy.isNewerVersion("v1.0.0", "0.9.9"))
        assertFalse(AppUpdatePolicy.isNewerVersion("v0.1.2", "0.1.2"))
        assertFalse(AppUpdatePolicy.isNewerVersion("v0.1.1", "0.1.2"))
        assertFalse(AppUpdatePolicy.isNewerVersion("invalid", "0.1.2"))
    }

    @Test
    fun selectsSignedReleaseApkAndSkipsUnsignedAndDebug() {
        val assets = listOf(
            ReleaseAsset(
                name = "foliostream-v0.1.3-debug.apk",
                downloadUrl = "https://github.com/gansxx/refer/releases/download/v0.1.3/foliostream-v0.1.3-debug.apk",
                sizeBytes = 100,
            ),
            ReleaseAsset(
                name = "foliostream-v0.1.3-release-unsigned.apk",
                downloadUrl = "https://github.com/gansxx/refer/releases/download/v0.1.3/foliostream-v0.1.3-release-unsigned.apk",
                sizeBytes = 100,
            ),
            ReleaseAsset(
                name = "foliostream-v0.1.3-release.apk",
                downloadUrl = "https://github.com/gansxx/refer/releases/download/v0.1.3/foliostream-v0.1.3-release.apk",
                sizeBytes = 100,
            ),
        )
        val picked = AppUpdatePolicy.selectPreferredApkAsset(assets)
        assertEquals("foliostream-v0.1.3-release.apk", picked?.name)

        val onlyUnsignedAndDebug = assets.take(2)
        assertNull(AppUpdatePolicy.selectPreferredApkAsset(onlyUnsignedAndDebug))
    }

    @Test
    fun validatesTrustedGitHubDownloadHostsOnly() {
        assertTrue(AppUpdatePolicy.isTrustedGitHubDownloadUrl("https://github.com/gansxx/refer/releases/download/v0.1.3/app.apk"))
        assertTrue(AppUpdatePolicy.isTrustedGitHubDownloadUrl("https://objects.githubusercontent.com/some/path"))
        assertTrue(AppUpdatePolicy.isTrustedGitHubDownloadUrl("https://release-assets.githubusercontent.com/file.apk"))

        assertFalse(AppUpdatePolicy.isTrustedGitHubDownloadUrl("http://github.com/gansxx/refer/releases/download/v0.1.3/app.apk"))
        assertFalse(AppUpdatePolicy.isTrustedGitHubDownloadUrl("https://evil.example.com/app.apk"))
        assertFalse(AppUpdatePolicy.isTrustedGitHubDownloadUrl("https://github.com.evil.com/app.apk"))
        assertFalse(AppUpdatePolicy.isTrustedGitHubDownloadUrl("not-a-url"))
    }

    @Test
    fun normalizesSha256DigestCorrectly() {
        val hex = "A".repeat(64)
        assertEquals("a".repeat(64), AppUpdatePolicy.normalizeSha256Digest("sha256:$hex"))
        assertEquals("a".repeat(64), AppUpdatePolicy.normalizeSha256Digest(hex))
        assertNull(AppUpdatePolicy.normalizeSha256Digest("sha256:short"))
        assertNull(AppUpdatePolicy.normalizeSha256Digest(null))
    }
}
