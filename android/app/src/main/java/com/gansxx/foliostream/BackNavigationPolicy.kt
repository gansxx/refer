package com.gansxx.foliostream

object BackNavigationPolicy {
    const val DOUBLE_BACK_EXIT_WINDOW_MS = 2000L

    fun wasHandledByWebApp(rawJsResult: String?): Boolean {
        val normalized = rawJsResult?.trim()?.removeSurrounding("\"")?.lowercase() ?: return false
        return normalized == "true"
    }

    fun shouldExitOnRootBack(
        lastBackPressMs: Long,
        nowMs: Long,
        windowMs: Long = DOUBLE_BACK_EXIT_WINDOW_MS,
    ): Boolean {
        if (lastBackPressMs <= 0L || nowMs < lastBackPressMs) return false
        return (nowMs - lastBackPressMs) <= windowMs
    }
}
