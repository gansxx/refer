package com.gansxx.foliostream

data class SafePadding(
    val left: Int,
    val top: Int,
    val right: Int,
    val bottom: Int,
)

object DisplayInsetsPolicy {
    const val DARK_BAR_COLOR: Int = 0xFF000000.toInt()
    const val LIGHT_BAR_COLOR: Int = 0xFFF7F7F8.toInt()

    fun computeSafePadding(
        systemBarLeft: Int,
        systemBarTop: Int,
        systemBarRight: Int,
        systemBarBottom: Int,
        cutoutLeft: Int,
        cutoutTop: Int,
        cutoutRight: Int,
        cutoutBottom: Int,
        imeBottom: Int = 0,
    ): SafePadding =
        SafePadding(
            left = maxOf(0, systemBarLeft, cutoutLeft),
            top = maxOf(0, systemBarTop, cutoutTop),
            right = maxOf(0, systemBarRight, cutoutRight),
            bottom = maxOf(0, systemBarBottom, cutoutBottom, imeBottom),
        )

    fun resolveBarBackgroundColor(isDark: Boolean): Int =
        if (isDark) DARK_BAR_COLOR else LIGHT_BAR_COLOR
}
