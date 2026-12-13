package kg.echosign.mobile.ui.join

import androidx.camera.core.CameraSelector
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kg.echosign.mobile.R
import kg.echosign.mobile.capture.QrBarcodeAnalyzer
import kg.echosign.mobile.ui.components.CameraAnalyzerPreview
import kg.echosign.mobile.ui.components.CameraPermissionBlock
import kg.echosign.mobile.ui.components.LanguageToggleRow

@Composable
fun JoinScreen(
    viewModel: JoinViewModel,
    onJoinedSession: () -> Unit,
    onOpenCards: () -> Unit,
    modifier: Modifier = Modifier
) {
    val state = viewModel.uiState.collectAsStateWithLifecycle().value

    LaunchedEffect(state.connectedSessionId) {
        if (state.connectedSessionId != null) {
            viewModel.onNavigationHandled()
            onJoinedSession()
        }
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        Text(
            text = stringResource(R.string.join_title),
            style = MaterialTheme.typography.headlineMedium,
            modifier = Modifier.semantics { heading() }
        )

        Text(
            text = stringResource(R.string.join_subtitle),
            style = MaterialTheme.typography.bodyLarge
        )

        LanguageToggleRow(
            selectedLocale = state.locale,
            onSelectLocale = viewModel::setLocale
        )

        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .defaultMinSize(minHeight = 48.dp)
                .toggleable(
                    value = state.historyConsent,
                    role = Role.Checkbox,
                    onValueChange = viewModel::setHistoryConsent
                )
        ) {
            Checkbox(
                checked = state.historyConsent,
                onCheckedChange = null
            )
            Text(
                text = stringResource(R.string.join_history_consent),
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.padding(start = 8.dp)
            )
        }

        if (state.isConnecting) {
            Surface(
                color = MaterialTheme.colorScheme.primaryContainer,
                shape = MaterialTheme.shapes.medium,
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    modifier = Modifier.padding(16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    CircularProgressIndicator()
                    Text(
                        text = stringResource(R.string.join_connecting),
                        style = MaterialTheme.typography.bodyLarge
                    )
                }
            }
        }

        state.error?.let { error ->
            val messageRes = when (error) {
                JoinError.QR_INVALID -> R.string.join_error_qr_invalid
                JoinError.QR_UNAVAILABLE -> R.string.join_error_qr_unavailable
                JoinError.NETWORK_ERROR -> R.string.join_error_network
            }
            Surface(
                color = MaterialTheme.colorScheme.errorContainer,
                shape = MaterialTheme.shapes.medium,
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Text(
                        text = stringResource(messageRes),
                        color = MaterialTheme.colorScheme.onErrorContainer,
                        style = MaterialTheme.typography.bodyMedium
                    )
                    OutlinedButton(
                        onClick = viewModel::clearError,
                        modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                    ) {
                        Text(stringResource(R.string.join_retry))
                    }
                }
            }
        }

        if (state.cameraUnavailable) {
            Surface(
                color = MaterialTheme.colorScheme.errorContainer,
                shape = MaterialTheme.shapes.medium,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    text = stringResource(R.string.camera_unavailable_error),
                    color = MaterialTheme.colorScheme.onErrorContainer,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(16.dp)
                )
            }
        } else {
            CameraPermissionBlock(onOpenCards = onOpenCards) {
                QrScannerPreview(
                    onQrDetected = viewModel::onQrScanned,
                    onCameraUnavailable = viewModel::onCameraUnavailable,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(240.dp)
                )
            }
        }

        OutlinedTextField(
            value = state.manualCode,
            onValueChange = viewModel::onManualCodeChanged,
            label = { Text(stringResource(R.string.join_manual_code_label)) },
            singleLine = true,
            modifier = Modifier.fillMaxWidth()
        )

        Button(
            onClick = viewModel::onManualJoinClicked,
            enabled = !state.isConnecting && state.manualCode.isNotBlank(),
            modifier = Modifier
                .fillMaxWidth()
                .defaultMinSize(minHeight = 48.dp)
        ) {
            Text(stringResource(R.string.join_manual_code_button))
        }

        OutlinedButton(
            onClick = onOpenCards,
            modifier = Modifier
                .fillMaxWidth()
                .defaultMinSize(minHeight = 48.dp)
        ) {
            Text(stringResource(R.string.join_open_cards))
        }

        Spacer(modifier = Modifier.height(8.dp))
    }
}

@Composable
private fun QrScannerPreview(
    onQrDetected: (String) -> Unit,
    onCameraUnavailable: () -> Unit,
    modifier: Modifier = Modifier
) {
    val currentOnQrDetected by rememberUpdatedState(onQrDetected)
    val currentOnCameraUnavailable by rememberUpdatedState(onCameraUnavailable)

    CameraAnalyzerPreview(
        cameraSelector = CameraSelector.DEFAULT_BACK_CAMERA,
        createAnalyzer = {
            QrBarcodeAnalyzer(
                onQrDetected = { raw -> currentOnQrDetected(raw) },
                onScanError = { /* Single-frame barcode errors are transient; keep scanning */ }
            )
        },
        onBindError = { currentOnCameraUnavailable() },
        modifier = modifier
    ) {
        Surface(
            color = MaterialTheme.colorScheme.surface.copy(alpha = 0.88f),
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
        ) {
            Text(
                text = stringResource(R.string.join_scan_hint),
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.padding(8.dp)
            )
        }
    }
}
