package com.gansxx.foliostream

import org.junit.Assert.assertEquals
import org.junit.Test

class DisplayInsetsPolicyTest {

    @Test
    fun portraitNotchUsesLargerOfStatusBarAndCutoutTop() {
        val pad = DisplayInsetsPolicy.computeSafePadding(
            systemBarLeft = 0,
            systemBarTop = 72,
            systemBarRight = 0,
            systemBarBottom = 48,
            cutoutLeft = 0,
            cutoutTop = 104,
            cutoutRight = 0,
            cutoutBottom = 0,
            imeBottom = 0,
        )
        assertEquals(SafePadding(left = 0, top = 104, right = 0, bottom = 48), pad)
    }

    @Test
    fun landscapeCutoutAppliesSideSafePadding() {
        val leftCutout = DisplayInsetsPolicy.computeSafePadding(
            systemBarLeft = 0,
            systemBarTop = 48,
            systemBarRight = 0,
            systemBarBottom = 36,
            cutoutLeft = 88,
            cutoutTop = 0,
            cutoutRight = 0,
            cutoutBottom = 0,
            imeBottom = 0,
        )
        assertEquals(SafePadding(left = 88, top = 48, right = 0, bottom = 36), leftCutout)

        val rightCutout = DisplayInsetsPolicy.computeSafePadding(
            systemBarLeft = 0,
            systemBarTop = 48,
            systemBarRight = 24,
            systemBarBottom = 36,
            cutoutLeft = 0,
            cutoutTop = 0,
            cutoutRight = 92,
            cutoutBottom = 0,
            imeBottom = 0,
        )
        assertEquals(SafePadding(left = 0, top = 48, right = 92, bottom = 36), rightCutout)
    }

    @Test
    fun imeBottomOverridesGestureBarWhenKeyboardOpen() {
        val pad = DisplayInsetsPolicy.computeSafePadding(
            systemBarLeft = 0,
            systemBarTop = 80,
            systemBarRight = 0,
            systemBarBottom = 48,
            cutoutLeft = 0,
            cutoutTop = 80,
            cutoutRight = 0,
            cutoutBottom = 0,
            imeBottom = 760,
        )
        assertEquals(SafePadding(left = 0, top = 80, right = 0, bottom = 760), pad)
    }

    @Test
    fun negativeInsetsAreClampedToZero() {
        val pad = DisplayInsetsPolicy.computeSafePadding(
            systemBarLeft = -10,
            systemBarTop = -5,
            systemBarRight = -3,
            systemBarBottom = -8,
            cutoutLeft = 0,
            cutoutTop = 0,
            cutoutRight = 0,
            cutoutBottom = 0,
            imeBottom = -1,
        )
        assertEquals(SafePadding(left = 0, top = 0, right = 0, bottom = 0), pad)
    }

    @Test
    fun barBackgroundColorMatchesThemeMode() {
        assertEquals(0xFF000000.toInt(), DisplayInsetsPolicy.resolveBarBackgroundColor(true))
        assertEquals(0xFFF7F7F8.toInt(), DisplayInsetsPolicy.resolveBarBackgroundColor(false))
    }
}
