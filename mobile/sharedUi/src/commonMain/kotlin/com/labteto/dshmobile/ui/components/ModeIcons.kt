package com.labteto.dshmobile.ui.components

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathBuilder
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.unit.dp

/**
 * The three Chat / Plan / Build glyphs from the Web UI's mode selector, redrawn on their 16-unit
 * stroke grid so the phone and desktop use the same shapes.
 */
object ModeIcons {
    val Plan: ImageVector by lazy {
        glyph("Plan") {
            moveTo(5f, 2.5f)
            horizontalLineTo(11f)
            arcToRelative(2f, 2f, 0f, isMoreThanHalf = false, isPositiveArc = true, 2f, 2f)
            verticalLineTo(11.5f)
            arcToRelative(2f, 2f, 0f, isMoreThanHalf = false, isPositiveArc = true, -2f, 2f)
            horizontalLineTo(5f)
            arcToRelative(2f, 2f, 0f, isMoreThanHalf = false, isPositiveArc = true, -2f, -2f)
            verticalLineTo(4.5f)
            arcToRelative(2f, 2f, 0f, isMoreThanHalf = false, isPositiveArc = true, 2f, -2f)
            close()
            moveTo(5.5f, 5.5f)
            horizontalLineTo(10.5f)
            moveTo(5.5f, 8f)
            horizontalLineTo(10.5f)
            moveTo(5.5f, 10.5f)
            horizontalLineTo(8.5f)
        }
    }

    val Chat: ImageVector by lazy {
        glyph("Chat") {
            moveTo(2.5f, 3.5f)
            horizontalLineTo(13.5f)
            arcToRelative(1f, 1f, 0f, isMoreThanHalf = false, isPositiveArc = true, 1f, 1f)
            verticalLineTo(10f)
            arcToRelative(1f, 1f, 0f, isMoreThanHalf = false, isPositiveArc = true, -1f, 1f)
            horizontalLineTo(7.5f)
            lineTo(4.5f, 13f)
            verticalLineTo(11f)
            horizontalLineTo(2.5f)
            arcToRelative(1f, 1f, 0f, isMoreThanHalf = false, isPositiveArc = true, -1f, -1f)
            verticalLineTo(4.5f)
            arcToRelative(1f, 1f, 0f, isMoreThanHalf = false, isPositiveArc = true, 1f, -1f)
            close()
            moveTo(5f, 6f)
            horizontalLineTo(11f)
            moveTo(5f, 8.5f)
            horizontalLineTo(9f)
        }
    }

    val Build: ImageVector by lazy {
        glyph("Build") {
            moveTo(4.5f, 4.5f)
            lineTo(2f, 8f)
            lineTo(4.5f, 11.5f)
            moveTo(11.5f, 4.5f)
            lineTo(14f, 8f)
            lineTo(11.5f, 11.5f)
            moveTo(9f, 4.5f)
            lineTo(7f, 11.5f)
        }
    }
}

private fun glyph(name: String, block: PathBuilder.() -> Unit): ImageVector =
    ImageVector.Builder(
        name = "Mode.$name",
        defaultWidth = 16.dp,
        defaultHeight = 16.dp,
        viewportWidth = 16f,
        viewportHeight = 16f,
    ).apply {
        path(
            stroke = SolidColor(Color.Black),
            strokeLineWidth = 1.3f,
            strokeLineCap = StrokeCap.Round,
            strokeLineJoin = StrokeJoin.Round,
            pathBuilder = block,
        )
    }.build()
