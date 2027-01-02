package com.labteto.dshmobile.ui.components

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathBuilder
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.unit.dp

/** The microphone shown when dictation is enabled but this phone has no speech service. */
object VoiceIcons {
    val Mic: ImageVector by lazy {
        ImageVector.Builder(
            name = "Voice.Mic",
            defaultWidth = 24.dp,
            defaultHeight = 24.dp,
            viewportWidth = 24f,
            viewportHeight = 24f,
        ).apply {
            path(
                stroke = SolidColor(Color.Black),
                strokeLineWidth = 2f,
                strokeLineCap = StrokeCap.Round,
                strokeLineJoin = StrokeJoin.Round,
                pathBuilder = {
                    moveTo(12f, 1.5f)
                    curveTo(10.07f, 1.5f, 8.5f, 3.07f, 8.5f, 5f)
                    verticalLineTo(11f)
                    curveTo(8.5f, 12.93f, 10.07f, 14.5f, 12f, 14.5f)
                    curveTo(13.93f, 14.5f, 15.5f, 12.93f, 15.5f, 11f)
                    verticalLineTo(5f)
                    curveTo(15.5f, 3.07f, 13.93f, 1.5f, 12f, 1.5f)
                    close()
                    moveTo(5f, 10.5f)
                    curveTo(5f, 14.5f, 8f, 17.5f, 12f, 17.5f)
                    curveTo(16f, 17.5f, 19f, 14.5f, 19f, 10.5f)
                    moveTo(12f, 17.5f)
                    verticalLineTo(22f)
                    moveTo(8f, 22f)
                    horizontalLineTo(16f)
                },
            )
        }.build()
    }
}
