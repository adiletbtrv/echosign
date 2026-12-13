package kg.echosign.mobile.ui.contribution

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kg.echosign.mobile.R
import kg.echosign.mobile.data.remote.dto.SectorCode
import kg.echosign.mobile.ui.components.CameraPermissionBlock
import kg.echosign.mobile.ui.components.HandLandmarkerPreview
import kg.echosign.mobile.ui.components.LanguageToggleRow

@Composable
fun ContributionScreen(
    viewModel: ContributionViewModel,
    onOpenCards: () -> Unit,
    modifier: Modifier = Modifier
) {
    val state = viewModel.uiState.collectAsStateWithLifecycle().value
    val lifecycle = LocalLifecycleOwner.current.lifecycle

    DisposableEffect(lifecycle, viewModel) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE) viewModel.stopRecording()
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            viewModel.stopRecording()
        }
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        Text(
            text = stringResource(R.string.contrib_title),
            style = MaterialTheme.typography.headlineMedium,
            modifier = Modifier.semantics { heading() }
        )

        LanguageToggleRow(
            selectedLocale = state.locale,
            onSelectLocale = viewModel::setLocale
        )

        Surface(
            color = MaterialTheme.colorScheme.primaryContainer,
            shape = MaterialTheme.shapes.medium,
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(
                modifier = Modifier.padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Text(
                    text = stringResource(R.string.contrib_notice_title),
                    style = MaterialTheme.typography.titleMedium
                )
                Text(
                    text = stringResource(R.string.contrib_notice_body),
                    style = MaterialTheme.typography.bodyMedium
                )
            }
        }

        if (!state.hasActiveSession) {
            Surface(
                color = MaterialTheme.colorScheme.surfaceVariant,
                shape = MaterialTheme.shapes.small,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    text = stringResource(R.string.contrib_error_session_required),
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(12.dp)
                )
            }
        }

        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .defaultMinSize(minHeight = 48.dp)
                .toggleable(
                    value = state.consentAccepted,
                    enabled = !state.isSubmitting,
                    role = Role.Checkbox,
                    onValueChange = viewModel::setConsentAccepted
                )
        ) {
            Checkbox(
                checked = state.consentAccepted,
                enabled = !state.isSubmitting,
                onCheckedChange = null
            )
            Text(
                text = stringResource(R.string.contrib_consent_checkbox),
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.padding(start = 8.dp)
            )
        }

        Text(
            text = stringResource(R.string.contrib_sector_label),
            style = MaterialTheme.typography.titleMedium
        )
        LazyRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth()
        ) {
            items(SectorCode.entries) { sector ->
                val labelRes = when (sector) {
                    SectorCode.PUBLIC_SERVICE -> R.string.cards_sector_public_service
                    SectorCode.HEALTHCARE -> R.string.cards_sector_healthcare
                    SectorCode.BANKING -> R.string.cards_sector_banking
                }
                FilterChip(
                    selected = state.sector == sector,
                    onClick = { viewModel.setSector(sector) },
                    label = { Text(stringResource(labelRes)) },
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                )
            }
        }

        if (state.availablePhrases.isNotEmpty()) {
            Text(
                text = stringResource(R.string.contrib_phrase_label),
                style = MaterialTheme.typography.titleMedium
            )
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                state.availablePhrases.forEach { phrase ->
                    FilterChip(
                        selected = state.phraseId == phrase.id,
                        onClick = { viewModel.setPhraseId(phrase.id) },
                        label = {
                            Text(
                                text = phrase.text,
                                modifier = Modifier.padding(vertical = 6.dp)
                            )
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                    )
                }
            }
        }

        state.error?.let { error ->
            val msgRes = when (error) {
                ContributionError.CONSENT_REQUIRED -> R.string.contrib_error_no_consent
                ContributionError.INVALID_SAMPLE_LENGTH_OR_NO_HANDS -> R.string.contrib_error_no_hands
                ContributionError.SESSION_REQUIRED -> R.string.contrib_error_session_required
                ContributionError.CAMERA_UNAVAILABLE -> R.string.camera_unavailable_error
                ContributionError.NETWORK_ERROR -> R.string.contrib_error_network
                ContributionError.RECEIPT_STORAGE -> if (state.receipts.isNotEmpty()) {
                    R.string.contrib_error_receipt_save
                } else {
                    R.string.contrib_error_receipt_storage
                }
            }
            Surface(
                color = MaterialTheme.colorScheme.errorContainer,
                shape = MaterialTheme.shapes.small,
                modifier = Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite }
            ) {
                Text(
                    text = stringResource(msgRes),
                    color = MaterialTheme.colorScheme.onErrorContainer,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(12.dp)
                )
            }
        }

        CameraPermissionBlock(
            onOpenCards = onOpenCards,
            rationaleTextRes = R.string.contrib_camera_rationale_desc
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (state.isRecording) {
                    HandLandmarkerPreview(
                        onHandsDetected = viewModel::onHandFrameCaptured,
                        onUnavailable = { viewModel.onCameraUnavailable() },
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(200.dp)
                    )
                    Text(
                        text = stringResource(
                            R.string.contrib_recording_progress,
                            state.recordedFrames.size
                        ),
                        style = MaterialTheme.typography.titleMedium
                    )
                }

                Button(
                    onClick = {
                        if (state.isRecording) viewModel.stopRecording() else viewModel.startRecording()
                    },
                    enabled = state.isRecording || state.canStartRecording,
                    modifier = Modifier
                        .fillMaxWidth()
                        .defaultMinSize(minHeight = 48.dp)
                ) {
                    Text(
                        stringResource(
                            if (state.isRecording) R.string.contrib_stop_record
                            else R.string.contrib_start_record
                        )
                    )
                }
            }
        }

        if (state.recordedFrames.isNotEmpty() && !state.isRecording) {
            Surface(
                color = MaterialTheme.colorScheme.surfaceVariant,
                shape = MaterialTheme.shapes.medium,
                modifier = Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite }
            ) {
                Column(
                    modifier = Modifier.padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Text(
                        text = stringResource(R.string.contrib_preview_title),
                        style = MaterialTheme.typography.titleMedium
                    )
                    Text(
                        text = stringResource(
                            R.string.contrib_preview_stats,
                            state.recordedFrames.size,
                            state.framesWithHands
                        ),
                        style = MaterialTheme.typography.bodyMedium
                    )
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Button(
                            onClick = viewModel::submitContribution,
                            enabled = state.canSubmit,
                            modifier = Modifier
                                .weight(1f)
                                .defaultMinSize(minHeight = 48.dp)
                        ) {
                            Text(
                                stringResource(
                                    if (state.isSubmitting) R.string.contrib_submitting
                                    else R.string.contrib_submit
                                )
                            )
                        }
                        OutlinedButton(
                            onClick = viewModel::discardDraft,
                            enabled = !state.isSubmitting,
                            modifier = Modifier
                                .weight(1f)
                                .defaultMinSize(minHeight = 48.dp)
                        ) {
                            Text(stringResource(R.string.contrib_discard))
                        }
                    }
                }
            }
        }

        state.receipts.forEach { receipt ->
            Surface(
                color = MaterialTheme.colorScheme.secondaryContainer,
                shape = MaterialTheme.shapes.medium,
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(
                    modifier = Modifier.padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Text(
                        text = stringResource(R.string.contrib_success_title),
                        style = MaterialTheme.typography.titleMedium
                    )
                    if (state.error != ContributionError.RECEIPT_STORAGE) {
                        Text(
                            text = stringResource(R.string.contrib_receipt_info),
                            style = MaterialTheme.typography.bodyMedium
                        )
                    }
                    OutlinedButton(
                        onClick = { viewModel.withdrawContribution(receipt.contribution.id) },
                        enabled = !state.isSubmitting && !state.isRecording,
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                    ) {
                        Text(stringResource(R.string.contrib_withdraw))
                    }
                }
            }
        }

        if (state.isWithdrawn) {
            Surface(
                color = MaterialTheme.colorScheme.surfaceVariant,
                shape = MaterialTheme.shapes.small,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    text = stringResource(R.string.contrib_withdrawn),
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(12.dp)
                )
            }
        }
    }
}
