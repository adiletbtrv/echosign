package kg.echosign.mobile.ui.session

import android.view.ViewGroup
import androidx.camera.core.CameraSelector
import androidx.camera.view.PreviewView
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kg.echosign.mobile.R
import kg.echosign.mobile.capture.CameraPreviewBinder
import kg.echosign.mobile.capture.CapturedHandFrame
import kg.echosign.mobile.capture.HandLandmarkerAnalyzer
import kg.echosign.mobile.data.remote.WsConnectionState
import kg.echosign.mobile.ui.components.CameraPermissionBlock
import kg.echosign.mobile.ui.components.LanguageToggleRow
import java.util.concurrent.Executors

@Composable
fun SessionScreen(
    viewModel: SessionViewModel,
    onNavigateToJoin: () -> Unit,
    onNavigateToCards: () -> Unit,
    onNavigateToContribution: () -> Unit,
    modifier: Modifier = Modifier
) {
    val state = viewModel.uiState.collectAsStateWithLifecycle().value

    LaunchedEffect(Unit) {
        viewModel.startSessionIfNeeded()
    }

    DisposableEffect(Unit) {
        onDispose {
            viewModel.stopCamera()
            viewModel.stopSpeaking()
        }
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                text = stringResource(R.string.session_title),
                style = MaterialTheme.typography.headlineMedium,
                modifier = Modifier
                    .weight(1f)
                    .semantics { heading() }
            )
            OutlinedButton(
                onClick = {
                    viewModel.endSession()
                    onNavigateToJoin()
                },
                modifier = Modifier.defaultMinSize(minHeight = 48.dp)
            ) {
                Text(stringResource(R.string.session_end_button))
            }
        }

        ConnectionStatusBanner(connectionState = state.connectionState)

        if (state.hasGapWarning) {
            Surface(
                color = MaterialTheme.colorScheme.errorContainer,
                shape = MaterialTheme.shapes.small,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    text = stringResource(R.string.session_gap_warning),
                    color = MaterialTheme.colorScheme.onErrorContainer,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(10.dp)
                )
            }
        }

        LanguageToggleRow(
            selectedLocale = state.locale,
            onSelectLocale = viewModel::setLocale
        )

        if (state.connectionState is WsConnectionState.Ended) {
            Surface(
                color = MaterialTheme.colorScheme.surfaceVariant,
                shape = MaterialTheme.shapes.medium,
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Text(
                        text = stringResource(R.string.session_status_ended),
                        style = MaterialTheme.typography.titleMedium
                    )
                    Button(
                        onClick = onNavigateToJoin,
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                    ) {
                        Text(stringResource(R.string.session_new_connection))
                    }
                    OutlinedButton(
                        onClick = onNavigateToCards,
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                    ) {
                        Text(stringResource(R.string.session_go_cards))
                    }
                }
            }
        } else {
            CameraPermissionBlock(onOpenCards = onNavigateToCards) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (state.isCameraActive) {
                        HandCameraPreview(
                            onHandsDetected = viewModel::onHandFrameCaptured,
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(180.dp)
                        )
                    }
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Button(
                            onClick = {
                                if (state.isCameraActive) viewModel.stopCamera() else viewModel.startCamera()
                            },
                            modifier = Modifier
                                .weight(1f)
                                .defaultMinSize(minHeight = 48.dp)
                        ) {
                            Text(
                                stringResource(
                                    if (state.isCameraActive) R.string.session_camera_stop
                                    else R.string.session_camera_start
                                )
                            )
                        }
                        OutlinedButton(
                            onClick = onNavigateToContribution,
                            modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                        ) {
                            Text(stringResource(R.string.session_go_contribution))
                        }
                    }
                }
            }
        }

        if (state.showUncertainPrompt) {
            Surface(
                color = MaterialTheme.colorScheme.errorContainer,
                shape = MaterialTheme.shapes.small,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    text = stringResource(R.string.session_uncertain_prompt),
                    color = MaterialTheme.colorScheme.onErrorContainer,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(10.dp)
                )
            }
        } else if (state.showNoHandsHint) {
            Text(
                text = stringResource(R.string.session_no_hands_hint),
                style = MaterialTheme.typography.bodyMedium
            )
        }

        if (!state.ttsAvailableForLocale) {
            Text(
                text = stringResource(R.string.session_tts_unavailable),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.error
            )
        }

        LazyColumn(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            if (state.messages.isEmpty()) {
                item {
                    Text(
                        text = stringResource(R.string.session_empty_dialogue),
                        style = MaterialTheme.typography.bodyLarge
                    )
                }
            }
            items(state.messages, key = { "${it.author}_${it.id}" }) { message ->
                DialogueMessageCard(
                    message = message,
                    ttsAvailable = state.ttsAvailableForLocale,
                    isSpeaking = state.isSpeaking,
                    onSpeak = { viewModel.speakMessage(message) },
                    onStopSpeak = viewModel::stopSpeaking
                )
            }
        }
    }
}

@Composable
private fun ConnectionStatusBanner(connectionState: WsConnectionState) {
    val labelRes = when (connectionState) {
        WsConnectionState.Connecting,
        WsConnectionState.Resuming -> R.string.session_status_connecting
        is WsConnectionState.Connected -> R.string.session_status_connected
        is WsConnectionState.Reconnecting -> R.string.session_status_reconnecting
        WsConnectionState.Disconnected -> R.string.session_status_disconnected
        is WsConnectionState.Ended -> R.string.session_status_ended
    }
    val containerColor = when (connectionState) {
        is WsConnectionState.Connected -> MaterialTheme.colorScheme.secondaryContainer
        is WsConnectionState.Ended,
        WsConnectionState.Disconnected -> MaterialTheme.colorScheme.errorContainer
        else -> MaterialTheme.colorScheme.primaryContainer
    }
    Surface(
        color = containerColor,
        shape = MaterialTheme.shapes.small,
        modifier = Modifier.fillMaxWidth()
    ) {
        Text(
            text = stringResource(labelRes),
            style = MaterialTheme.typography.labelLarge,
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)
        )
    }
}

@Composable
private fun DialogueMessageCard(
    message: DialogueMessage,
    ttsAvailable: Boolean,
    isSpeaking: Boolean,
    onSpeak: () -> Unit,
    onStopSpeak: () -> Unit
) {
    val isOperator = message.author == DialogueAuthor.OPERATOR
    Surface(
        color = if (isOperator) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.secondaryContainer,
        shape = MaterialTheme.shapes.medium,
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Text(
                text = stringResource(
                    if (isOperator) R.string.session_operator_label else R.string.session_visitor_label
                ),
                style = MaterialTheme.typography.labelLarge
            )
            Text(
                text = message.text,
                style = MaterialTheme.typography.titleLarge
            )
            if (message.isInterim) {
                Text(
                    text = stringResource(R.string.session_interim_badge),
                    style = MaterialTheme.typography.bodyMedium
                )
            } else if (message.isLanguageFallback) {
                Text(
                    text = stringResource(R.string.session_fallback_badge),
                    style = MaterialTheme.typography.bodyMedium
                )
            }
            if (!message.isInterim && ttsAvailable) {
                OutlinedButton(
                    onClick = if (isSpeaking) onStopSpeak else onSpeak,
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                ) {
                    Text(
                        stringResource(
                            if (isSpeaking) R.string.session_stop_speak_button
                            else R.string.session_speak_button
                        )
                    )
                }
            }
        }
    }
}

@Composable
private fun HandCameraPreview(
    onHandsDetected: (CapturedHandFrame) -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val previewView = remember {
        PreviewView(context).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
    }
    val executor = remember { Executors.newSingleThreadExecutor() }
    val analyzer = remember {
        HandLandmarkerAnalyzer(
            context = context,
            isFrontCamera = true,
            onHandsDetected = onHandsDetected
        )
    }

    DisposableEffect(lifecycleOwner) {
        CameraPreviewBinder.bind(
            context = context,
            lifecycleOwner = lifecycleOwner,
            previewView = previewView,
            cameraSelector = CameraSelector.DEFAULT_FRONT_CAMERA,
            analyzerExecutor = executor,
            analyzer = analyzer
        )
        onDispose {
            CameraPreviewBinder.unbindAll(context)
            analyzer.close()
            executor.shutdown()
        }
    }

    Box(modifier = modifier) {
        AndroidView(
            factory = { previewView },
            modifier = Modifier.fillMaxSize()
        )
    }
}
