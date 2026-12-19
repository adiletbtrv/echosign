package kg.echosign.mobile.ui.cards

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kg.echosign.mobile.R
import kg.echosign.mobile.data.local.PhraseCardEntity
import kg.echosign.mobile.data.remote.dto.SectorCode
import kg.echosign.mobile.ui.components.LanguageToggleRow

@Composable
fun CardsScreen(
    viewModel: CardsViewModel,
    modifier: Modifier = Modifier
) {
    val state = viewModel.uiState.collectAsStateWithLifecycle().value
    val largeFont = LocalDensity.current.fontScale > 1.3f

    DisposableEffect(Unit) {
        onDispose { viewModel.stopSpeaking() }
    }

    state.fullscreenCard?.let { card ->
        FullscreenCardDialog(
            card = card,
            ttsAvailable = state.ttsAvailable,
            isSpeaking = state.isSpeaking,
            onSpeak = { viewModel.speakCard(card) },
            onStopSpeak = viewModel::stopSpeaking,
            onDismiss = viewModel::closeFullscreen
        )
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        if (largeFont) {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text(
                    text = stringResource(R.string.cards_title),
                    style = MaterialTheme.typography.headlineMedium,
                    modifier = Modifier.semantics { heading() }
                )
                Text(
                    text = stringResource(R.string.cards_offline_badge),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.secondary
                )
                OutlinedButton(
                    onClick = viewModel::refreshFromServer,
                    enabled = !state.isRefreshing,
                    modifier = Modifier
                        .fillMaxWidth()
                        .defaultMinSize(minHeight = 48.dp)
                ) {
                    Text(stringResource(R.string.cards_refresh))
                }
            }
        } else {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = stringResource(R.string.cards_title),
                        style = MaterialTheme.typography.headlineMedium,
                        modifier = Modifier.semantics { heading() }
                    )
                    Text(
                        text = stringResource(R.string.cards_offline_badge),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.secondary
                    )
                }
                OutlinedButton(
                    onClick = viewModel::refreshFromServer,
                    enabled = !state.isRefreshing,
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                ) {
                    Text(stringResource(R.string.cards_refresh))
                }
            }
        }

        LanguageToggleRow(
            selectedLocale = state.locale,
            onSelectLocale = viewModel::setLocale
        )

        if (state.syncError) {
            Surface(
                color = MaterialTheme.colorScheme.errorContainer,
                shape = MaterialTheme.shapes.small,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    text = stringResource(R.string.cards_sync_error),
                    color = MaterialTheme.colorScheme.onErrorContainer,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(10.dp)
                )
            }
        }

        if (!state.ttsAvailable) {
            Text(
                text = stringResource(R.string.session_tts_unavailable),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.error
            )
        }

        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            item {
                FilterChip(
                    selected = state.selectedSector == null,
                    onClick = { viewModel.selectSector(null) },
                    label = { Text(stringResource(R.string.cards_sector_all)) },
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                )
            }
            items(SectorCode.entries) { sector ->
                val labelRes = when (sector) {
                    SectorCode.PUBLIC_SERVICE -> R.string.cards_sector_public_service
                    SectorCode.HEALTHCARE -> R.string.cards_sector_healthcare
                    SectorCode.BANKING -> R.string.cards_sector_banking
                }
                FilterChip(
                    selected = state.selectedSector == sector,
                    onClick = { viewModel.selectSector(sector) },
                    label = { Text(stringResource(labelRes)) },
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                )
            }
        }

        LazyColumn(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            if (state.cards.isEmpty()) {
                item {
                    Text(
                        text = stringResource(R.string.cards_empty),
                        style = MaterialTheme.typography.bodyLarge
                    )
                }
            }
            items(state.cards, key = { "${it.locale}_${it.id}" }) { card ->
                Surface(
                    color = MaterialTheme.colorScheme.surface,
                    shape = MaterialTheme.shapes.medium,
                    tonalElevation = 2.dp,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Text(
                            text = card.text,
                            style = MaterialTheme.typography.titleLarge
                        )
                        if (largeFont) {
                            Column(
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Button(
                                    onClick = { viewModel.openFullscreen(card) },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .defaultMinSize(minHeight = 48.dp)
                                ) {
                                    Text(stringResource(R.string.cards_open_fullscreen))
                                }
                                if (state.ttsAvailable) {
                                    OutlinedButton(
                                        onClick = {
                                            if (state.isSpeaking) viewModel.stopSpeaking()
                                            else viewModel.speakCard(card)
                                        },
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .defaultMinSize(minHeight = 48.dp)
                                    ) {
                                        Text(
                                            stringResource(
                                                if (state.isSpeaking) R.string.session_stop_speak_button
                                                else R.string.session_speak_button
                                            )
                                        )
                                    }
                                }
                            }
                        } else {
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Button(
                                    onClick = { viewModel.openFullscreen(card) },
                                    modifier = Modifier
                                        .weight(1f)
                                        .defaultMinSize(minHeight = 48.dp)
                                ) {
                                    Text(stringResource(R.string.cards_open_fullscreen))
                                }
                                if (state.ttsAvailable) {
                                    OutlinedButton(
                                        onClick = {
                                            if (state.isSpeaking) viewModel.stopSpeaking()
                                            else viewModel.speakCard(card)
                                        },
                                        modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                                    ) {
                                        Text(
                                            stringResource(
                                                if (state.isSpeaking) R.string.session_stop_speak_button
                                                else R.string.session_speak_button
                                            )
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun FullscreenCardDialog(
    card: PhraseCardEntity,
    ttsAvailable: Boolean,
    isSpeaking: Boolean,
    onSpeak: () -> Unit,
    onStopSpeak: () -> Unit,
    onDismiss: () -> Unit
) {
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            color = MaterialTheme.colorScheme.background,
            modifier = Modifier.fillMaxSize()
        ) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(24.dp),
                verticalArrangement = Arrangement.SpaceBetween
            ) {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState())
                ) {
                    Text(
                        text = card.text,
                        style = MaterialTheme.typography.headlineMedium
                    )
                }
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (ttsAvailable) {
                        OutlinedButton(
                            onClick = if (isSpeaking) onStopSpeak else onSpeak,
                            modifier = Modifier
                                .fillMaxWidth()
                                .defaultMinSize(minHeight = 48.dp)
                        ) {
                            Text(
                                stringResource(
                                    if (isSpeaking) R.string.session_stop_speak_button
                                    else R.string.session_speak_button
                                )
                            )
                        }
                    }
                    Button(
                        onClick = onDismiss,
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                    ) {
                        Text(stringResource(R.string.cards_close_fullscreen))
                    }
                }
            }
        }
    }
}
