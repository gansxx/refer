package com.gansxx.foliostream

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppUrlPolicyTest {

    @Test
    fun internalAppUrlsAreRecognized() {
        assertTrue(AppUrlPolicy.isInternalAppUrl("https://appassets.androidplatform.net/index.html"))
        assertTrue(AppUrlPolicy.isInternalAppUrl("https://appassets.androidplatform.net/admin"))
        assertFalse(AppUrlPolicy.isInternalAppUrl("https://example.com/index.html"))
        assertFalse(AppUrlPolicy.isInternalAppUrl("mailto:test@example.com"))
    }

    @Test
    fun spaFallbackOnlyAppliesToExtensionlessNonApiInternalRoutes() {
        assertTrue(AppUrlPolicy.shouldFallbackToSpaIndex(AppUrlPolicy.APP_DOMAIN, "/"))
        assertTrue(AppUrlPolicy.shouldFallbackToSpaIndex(AppUrlPolicy.APP_DOMAIN, "/admin"))
        assertTrue(AppUrlPolicy.shouldFallbackToSpaIndex(AppUrlPolicy.APP_DOMAIN, "/admin/overview"))

        assertFalse(AppUrlPolicy.shouldFallbackToSpaIndex(AppUrlPolicy.APP_DOMAIN, "/assets/app.js"))
        assertFalse(AppUrlPolicy.shouldFallbackToSpaIndex(AppUrlPolicy.APP_DOMAIN, "/manifest.webmanifest"))
        assertFalse(AppUrlPolicy.shouldFallbackToSpaIndex(AppUrlPolicy.APP_DOMAIN, "/api/client/feed"))
        assertFalse(AppUrlPolicy.shouldFallbackToSpaIndex("example.com", "/admin"))
    }

    @Test
    fun externalUrlsOpenOutsideWebView() {
        assertTrue(AppUrlPolicy.shouldOpenExternally("https://example.com/article"))
        assertTrue(AppUrlPolicy.shouldOpenExternally("http://news.ycombinator.com"))
        assertTrue(AppUrlPolicy.shouldOpenExternally("mailto:hello@example.com"))
        assertTrue(AppUrlPolicy.shouldOpenExternally("tel:+1234567890"))

        assertFalse(AppUrlPolicy.shouldOpenExternally(AppUrlPolicy.START_URL))
        assertFalse(AppUrlPolicy.shouldOpenExternally("https://appassets.androidplatform.net/admin"))
    }
}
