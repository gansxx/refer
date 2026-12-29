package com.gansxx.foliostream

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BackNavigationPolicyTest {

    @Test
    fun wasHandledByWebAppParsesBooleanJsResults() {
        assertTrue(BackNavigationPolicy.wasHandledByWebApp("true"))
        assertTrue(BackNavigationPolicy.wasHandledByWebApp(" true "))
        assertTrue(BackNavigationPolicy.wasHandledByWebApp("\"true\""))
        assertTrue(BackNavigationPolicy.wasHandledByWebApp("TRUE"))

        assertFalse(BackNavigationPolicy.wasHandledByWebApp("false"))
        assertFalse(BackNavigationPolicy.wasHandledByWebApp("null"))
        assertFalse(BackNavigationPolicy.wasHandledByWebApp(""))
        assertFalse(BackNavigationPolicy.wasHandledByWebApp(null))
    }

    @Test
    fun shouldExitOnRootBackRequiresDoublePressWithinWindow() {
        assertFalse(BackNavigationPolicy.shouldExitOnRootBack(lastBackPressMs = 0L, nowMs = 1000L))
        assertTrue(BackNavigationPolicy.shouldExitOnRootBack(lastBackPressMs = 1000L, nowMs = 2500L))
        assertTrue(BackNavigationPolicy.shouldExitOnRootBack(lastBackPressMs = 1000L, nowMs = 3000L))
        assertFalse(BackNavigationPolicy.shouldExitOnRootBack(lastBackPressMs = 1000L, nowMs = 3001L))
        assertFalse(BackNavigationPolicy.shouldExitOnRootBack(lastBackPressMs = 5000L, nowMs = 4000L))
    }
}
