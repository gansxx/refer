package com.gansxx.foliostream

import java.net.URI

object AppUrlPolicy {
    const val APP_DOMAIN = "appassets.androidplatform.net"
    const val START_URL = "https://$APP_DOMAIN/index.html"

    fun isInternalAppUrl(url: String): Boolean {
        val uri = parseUriOrNull(url) ?: return false
        val scheme = uri.scheme?.lowercase() ?: return false
        val host = uri.host?.lowercase() ?: return false
        return (scheme == "https" || scheme == "http") && host == APP_DOMAIN
    }

    fun shouldFallbackToSpaIndex(host: String?, path: String?): Boolean {
        if (host?.lowercase() != APP_DOMAIN) return false
        val normalizedPath = path.orEmpty()
        if (normalizedPath.startsWith("/api/")) return false
        val lastSegment = normalizedPath.substringAfterLast('/')
        return !lastSegment.contains('.')
    }

    fun shouldOpenExternally(url: String): Boolean {
        val trimmed = url.trim()
        val lower = trimmed.lowercase()
        if (lower.startsWith("mailto:") || lower.startsWith("tel:")) {
            return true
        }
        val uri = parseUriOrNull(trimmed) ?: return false
        val scheme = uri.scheme?.lowercase() ?: return false
        if (scheme != "http" && scheme != "https") {
            return false
        }
        val host = uri.host?.lowercase() ?: return false
        return host != APP_DOMAIN
    }

    private fun parseUriOrNull(url: String): URI? =
        try {
            URI(url)
        } catch (_: Exception) {
            null
        }
}
