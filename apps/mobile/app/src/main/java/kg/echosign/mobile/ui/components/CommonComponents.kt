package kg.echosign.mobile.ui.components

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.content.res.Resources
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.ProvidedValue
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kg.echosign.mobile.R
import kg.echosign.mobile.data.remote.dto.LocaleCode
import java.util.Locale

private class LocalizedContextWrapper(
    base: Context,
    private val localizedResources: Resources
) : ContextWrapper(base) {
    override fun getResources(): Resources = localizedResources
}

tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}

fun Context.openAppSettings() {
    val activity = findActivity()
    val intent = Intent(
        Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
        Uri.fromParts("package", packageName, null)
    ).apply {
        if (activity == null) {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
    }
    runCatching {
        (activity ?: this).startActivity(intent)
    }
}

@Composable
fun ProvideAppLocale(
    localeCode: LocaleCode,
    content: @Composable () -> Unit
) {
    val currentContext = LocalContext.current
    val baseContext = remember(currentContext) {
        (currentContext as? LocalizedContextWrapper)?.baseContext ?: currentContext
    }
    val baseConfig = LocalConfiguration.current
    val activityResultRegistryOwner = LocalActivityResultRegistryOwner.current
    val backPressedDispatcherOwner = LocalOnBackPressedDispatcherOwner.current

    val localizedResources = remember(localeCode, baseContext, baseConfig) {
        val javaLocale = Locale(localeCode.wireValue)
        val config = Configuration(baseConfig).apply {
            setLocale(javaLocale)
        }
        baseContext.createConfigurationContext(config).resources
    }
    val wrappedContext = remember(baseContext, localizedResources) {
        LocalizedContextWrapper(baseContext, localizedResources)
    }

    val providedValues = remember(
        wrappedContext,
        localizedResources,
        activityResultRegistryOwner,
        backPressedDispatcherOwner
    ) {
        buildList<ProvidedValue<*>> {
            add(LocalContext provides wrappedContext)
            add(LocalConfiguration provides localizedResources.configuration)
            if (activityResultRegistryOwner != null) {
                add(LocalActivityResultRegistryOwner provides activityResultRegistryOwner)
            }
            if (backPressedDispatcherOwner != null) {
                add(LocalOnBackPressedDispatcherOwner provides backPressedDispatcherOwner)
            }
        }.toTypedArray()
    }

    CompositionLocalProvider(*providedValues) {
        content()
    }
}

@Composable
fun LanguageToggleRow(
    selectedLocale: LocaleCode,
    onSelectLocale: (LocaleCode) -> Unit,
    modifier: Modifier = Modifier
) {
    Column(modifier = modifier.fillMaxWidth()) {
        Text(
            text = stringResource(R.string.lang_selector_label),
            style = MaterialTheme.typography.bodyMedium
        )
        Spacer(modifier = Modifier.height(6.dp))
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth()
        ) {
            FilterChip(
                selected = selectedLocale == LocaleCode.RU,
                onClick = { onSelectLocale(LocaleCode.RU) },
                label = { Text(stringResource(R.string.lang_ru)) },
                modifier = Modifier
                    .weight(1f)
                    .defaultMinSize(minHeight = 48.dp)
            )
            FilterChip(
                selected = selectedLocale == LocaleCode.KY,
                onClick = { onSelectLocale(LocaleCode.KY) },
                label = { Text(stringResource(R.string.lang_ky)) },
                modifier = Modifier
                    .weight(1f)
                    .defaultMinSize(minHeight = 48.dp)
            )
        }
    }
}

@Composable
fun CameraPermissionBlock(
    onOpenCards: (() -> Unit)? = null,
    @StringRes rationaleTextRes: Int = R.string.join_camera_denied_desc,
    grantedContent: @Composable () -> Unit
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val activity = remember(context) { context.findActivity() }

    var hasPermission by remember(context) {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED
        )
    }
    var isPermanentlyDenied by rememberSaveable { mutableStateOf(false) }

    val launcher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission()
    ) { granted ->
        hasPermission = granted
        if (granted) {
            isPermanentlyDenied = false
        } else {
            val canShowRationale = activity != null &&
                ActivityCompat.shouldShowRequestPermissionRationale(
                    activity,
                    Manifest.permission.CAMERA
                )
            isPermanentlyDenied = !canShowRationale
        }
    }

    DisposableEffect(lifecycleOwner, context) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                val granted = ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.CAMERA
                ) == PackageManager.PERMISSION_GRANTED
                hasPermission = granted
                if (granted) {
                    isPermanentlyDenied = false
                }
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    if (hasPermission) {
        grantedContent()
    } else {
        Surface(
            color = MaterialTheme.colorScheme.surface,
            shape = MaterialTheme.shapes.medium,
            tonalElevation = 2.dp,
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Text(
                    text = stringResource(R.string.join_camera_denied_title),
                    style = MaterialTheme.typography.titleMedium,
                    modifier = Modifier.semantics { heading() }
                )
                Text(
                    text = stringResource(
                        if (isPermanentlyDenied) R.string.join_camera_permanently_denied_desc
                        else rationaleTextRes
                    ),
                    style = MaterialTheme.typography.bodyMedium
                )
                if (isPermanentlyDenied) {
                    Button(
                        onClick = { context.openAppSettings() },
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                    ) {
                        Text(stringResource(R.string.join_open_settings))
                    }
                    OutlinedButton(
                        onClick = { launcher.launch(Manifest.permission.CAMERA) },
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                    ) {
                        Text(stringResource(R.string.join_request_camera))
                    }
                } else {
                    Button(
                        onClick = { launcher.launch(Manifest.permission.CAMERA) },
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                    ) {
                        Text(stringResource(R.string.join_request_camera))
                    }
                    OutlinedButton(
                        onClick = { context.openAppSettings() },
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                    ) {
                        Text(stringResource(R.string.join_open_settings))
                    }
                }
                if (onOpenCards != null) {
                    OutlinedButton(
                        onClick = onOpenCards,
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                    ) {
                        Text(stringResource(R.string.join_open_cards))
                    }
                }
            }
        }
    }
}
