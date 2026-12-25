package com.gansxx.foliostream

import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

object AppUrlPolicy {
    const val APP_DOMAIN = "appassets.androidplatform.net"
    const val START_URL = "https://$APP_DOMAIN/index.html"
    const val AUTH_CALLBACK_SCHEME = "foliostream"
    const val AUTH_CALLBACK_HOST = "auth"
    const val AUTH_CALLBACK_PATH = "/callback"

    private val ALLOWED_AUTH_PARAMS = setOf("code", "error", "error_description")

    fun resolveAuthCallbackUrl(deepLink: String?): String? {
        if (deepLink.isNullOrBlank()) return null
        val uri = parseUriOrNull(deepLink.trim()) ?: return null
        if (uri.scheme?.lowercase() != AUTH_CALLBACK_SCHEME) return null
        if (uri.host?.lowercase() != AUTH_CALLBACK_HOST) return null
        val path = uri.path.orEmpty()
        if (path != AUTH_CALLBACK_PATH && !path.startsWith("$AUTH_CALLBACK_PATH/")) return null

        val rawQuery = uri.rawQuery.orEmpty()
        if (rawQuery.isBlank()) return START_URL

        val forwarded = rawQuery.split("&")
            .mapNotNull { pair ->
                val idx = pair.indexOf('=')
                if (idx <= 0) return@mapNotNull null
                val rawKey = URLDecoder.decode(pair.substring(0, idx), StandardCharsets.UTF_8.name())
                if (rawKey !in ALLOWED_AUTH_PARAMS) return@mapNotNull null
                val rawVal = URLDecoder.decode(pair.substring(idx + 1), StandardCharsets.UTF_8.name())
                "${URLEncoder.encode(rawKey, StandardCharsets.UTF_8.name())}=${URLEncoder.encode(rawVal, StandardCharsets.UTF_8.name())}"
            }

        return if (forwarded.isEmpty()) START_URL else "$START_URL?${forwarded.joinToString("&")}"
    }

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
