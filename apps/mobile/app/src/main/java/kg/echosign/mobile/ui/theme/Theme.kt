package kg.echosign.mobile.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private val HighContrastLightColors = lightColorScheme(
    primary = Color(0xFF00483F),
    onPrimary = Color(0xFFFFFFFF),
    primaryContainer = Color(0xFFD9EDE4),
    onPrimaryContainer = Color(0xFF0D302A),
    secondary = Color(0xFF464621),
    onSecondary = Color(0xFFFFFFFF),
    secondaryContainer = Color(0xFFF2EACA),
    onSecondaryContainer = Color(0xFF302C1B),
    background = Color(0xFFFBF8EF),
    onBackground = Color(0xFF162B25),
    surface = Color(0xFFFFFDF7),
    onSurface = Color(0xFF162B25),
    surfaceVariant = Color(0xFFE3E9DD),
    onSurfaceVariant = Color(0xFF263C34),
    surfaceContainer = Color(0xFFF0F0E5),
    error = Color(0xFF991B1B),
    onError = Color(0xFFFFFFFF),
    errorContainer = Color(0xFFFEE2E2),
    onErrorContainer = Color(0xFF450A0A),
    outline = Color(0xFF4B6359)
)

private val HighContrastDarkColors = darkColorScheme(
    primary = Color(0xFF8EE6D0),
    onPrimary = Color(0xFF002C25),
    primaryContainer = Color(0xFF00483F),
    onPrimaryContainer = Color(0xFFE0FFF4),
    secondary = Color(0xFFF4DA92),
    onSecondary = Color(0xFF292107),
    secondaryContainer = Color(0xFF453913),
    onSecondaryContainer = Color(0xFFFFF0C1),
    background = Color(0xFF0B1817),
    onBackground = Color(0xFFF5FCF9),
    surface = Color(0xFF10201E),
    onSurface = Color(0xFFF5FCF9),
    surfaceVariant = Color(0xFF243E39),
    onSurfaceVariant = Color(0xFFE2F4EE),
    surfaceContainer = Color(0xFF19312E),
    error = Color(0xFFFFB4AB),
    onError = Color(0xFF410008),
    errorContainer = Color(0xFF650814),
    onErrorContainer = Color(0xFFFFEDEA),
    outline = Color(0xFFA8C7BD)
)

private val EchoSignShapes = Shapes(
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(16.dp),
    large = RoundedCornerShape(22.dp)
)

private val EchoSignTypography = Typography(
    headlineMedium = TextStyle(
        fontSize = 29.sp,
        lineHeight = 36.sp,
        fontWeight = FontWeight.Bold
    ),
    titleLarge = TextStyle(
        fontSize = 20.sp,
        lineHeight = 28.sp,
        fontWeight = FontWeight.SemiBold
    ),
    titleMedium = TextStyle(
        fontSize = 18.sp,
        lineHeight = 24.sp,
        fontWeight = FontWeight.SemiBold
    ),
    bodyLarge = TextStyle(
        fontSize = 18.sp,
        lineHeight = 26.sp,
        fontWeight = FontWeight.Normal
    ),
    bodyMedium = TextStyle(
        fontSize = 16.sp,
        lineHeight = 22.sp,
        fontWeight = FontWeight.Normal
    ),
    labelLarge = TextStyle(
        fontSize = 16.sp,
        lineHeight = 20.sp,
        fontWeight = FontWeight.SemiBold
    )
)

@Composable
fun EchoSignTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = if (isSystemInDarkTheme()) HighContrastDarkColors else HighContrastLightColors,
        typography = EchoSignTypography,
        shapes = EchoSignShapes,
        content = content
    )
}
