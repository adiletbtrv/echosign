package kg.echosign.mobile

import android.os.SystemClock
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Chat
import androidx.compose.material.icons.automirrored.filled.MenuBook
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Videocam
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import kg.echosign.mobile.ui.cards.CardsScreen
import kg.echosign.mobile.ui.cards.CardsViewModel
import kg.echosign.mobile.ui.components.ProvideAppLocale
import kg.echosign.mobile.ui.contribution.ContributionScreen
import kg.echosign.mobile.ui.contribution.ContributionViewModel
import kg.echosign.mobile.ui.join.JoinScreen
import kg.echosign.mobile.ui.join.JoinViewModel
import kg.echosign.mobile.ui.session.SessionScreen
import kg.echosign.mobile.ui.session.SessionViewModel
import kg.echosign.mobile.ui.theme.EchoSignTheme

sealed class AppRoute(val route: String, val labelRes: Int, val icon: ImageVector) {
    data object Join : AppRoute("join", R.string.nav_join, Icons.Default.QrCodeScanner)
    data object Session : AppRoute("session", R.string.nav_session, Icons.AutoMirrored.Filled.Chat)
    data object Contribution : AppRoute("contribution", R.string.nav_contribution, Icons.Default.Videocam)
    data object Cards : AppRoute("cards", R.string.nav_cards, Icons.AutoMirrored.Filled.MenuBook)
}

private val appRoutes = listOf(AppRoute.Join, AppRoute.Session, AppRoute.Contribution, AppRoute.Cards)

@Composable
private fun AppNavigation(
    currentRoute: String?,
    hasActiveSession: Boolean,
    onNavigate: (String) -> Unit
) {
    if (LocalDensity.current.fontScale <= 1.3f) {
        NavigationBar {
            appRoutes.forEach { route ->
                val selected = currentRoute == route.route
                NavigationBarItem(
                    selected = selected,
                    onClick = { onNavigate(route.route) },
                    enabled = route != AppRoute.Session || selected || hasActiveSession,
                    icon = { Icon(route.icon, contentDescription = null) },
                    label = { Text(stringResource(route.labelRes)) }
                )
            }
        }
        return
    }

    val colors = MaterialTheme.colorScheme
    Column(
        Modifier
            .fillMaxWidth()
            .background(colors.surfaceContainer)
            .navigationBarsPadding()
            .selectableGroup()
            .padding(4.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        appRoutes.chunked(2).forEach { routes ->
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                routes.forEach { route ->
                    val selected = currentRoute == route.route
                    val enabled = route != AppRoute.Session || selected || hasActiveSession
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .heightIn(min = 48.dp)
                            .background(
                                if (selected) colors.primaryContainer else colors.surfaceContainer,
                                MaterialTheme.shapes.small
                            )
                            .selectable(selected, enabled = enabled, role = Role.Tab) {
                                onNavigate(route.route)
                            }
                            .padding(6.dp),
                        verticalArrangement = Arrangement.Center,
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Text(
                            text = stringResource(route.labelRes),
                            color = if (enabled) colors.onSurface else colors.outline,
                            style = MaterialTheme.typography.labelLarge,
                            textAlign = TextAlign.Center
                        )
                    }
                }
            }
        }
    }
}

private class EchoSignViewModelFactory(
    private val container: AppContainer
) : ViewModelProvider.Factory {
    @Suppress("UNCHECKED_CAST")
    override fun <T : ViewModel> create(modelClass: Class<T>): T {
        return when {
            modelClass.isAssignableFrom(JoinViewModel::class.java) ->
                JoinViewModel(container.api, container.sessionStore) as T
            modelClass.isAssignableFrom(SessionViewModel::class.java) ->
                SessionViewModel(
                    api = container.api,
                    wsClient = container.webSocketClient,
                    sessionStore = container.sessionStore,
                    ttsController = container.speechManager,
                    clockMs = { SystemClock.uptimeMillis() }
                ) as T
            modelClass.isAssignableFrom(ContributionViewModel::class.java) ->
                ContributionViewModel(container.api, container.sessionStore) as T
            modelClass.isAssignableFrom(CardsViewModel::class.java) ->
                CardsViewModel(container.phraseCardsRepository, container.sessionStore, container.speechManager) as T
            else -> throw IllegalArgumentException("Unknown ViewModel class: ${modelClass.name}")
        }
    }
}

// Корневой граф навигации EchoSign с 4 экранами и переключением локали RU/KY.
@Composable
fun EchoSignApp(container: AppContainer) {
    val locale by container.sessionStore.locale.collectAsStateWithLifecycle()
    val activeSession by container.sessionStore.activeSession.collectAsStateWithLifecycle()

    val vmFactory = remember(container) { EchoSignViewModelFactory(container) }
    val joinViewModel: JoinViewModel = viewModel(factory = vmFactory)
    val sessionViewModel: SessionViewModel = viewModel(factory = vmFactory)
    val contributionViewModel: ContributionViewModel = viewModel(factory = vmFactory)
    val cardsViewModel: CardsViewModel = viewModel(factory = vmFactory)

    EchoSignTheme {
        ProvideAppLocale(localeCode = locale) {
            val navController = rememberNavController()
            val backStackEntry by navController.currentBackStackEntryAsState()
            val currentRoute = backStackEntry?.destination?.route

            val navigateSingleTop: (String) -> Unit = { target ->
                navController.navigate(target) {
                    popUpTo(navController.graph.findStartDestination().id) {
                        saveState = true
                    }
                    launchSingleTop = true
                    restoreState = true
                }
            }

            Scaffold(
                bottomBar = {
                    AppNavigation(
                        currentRoute = currentRoute,
                        hasActiveSession = activeSession != null,
                        onNavigate = navigateSingleTop
                    )
                }
            ) { innerPadding ->
                NavHost(
                    navController = navController,
                    startDestination = AppRoute.Join.route,
                    modifier = Modifier.padding(innerPadding)
                ) {
                    composable(AppRoute.Join.route) {
                        JoinScreen(
                            viewModel = joinViewModel,
                            onJoinedSession = { navigateSingleTop(AppRoute.Session.route) },
                            onOpenCards = { navigateSingleTop(AppRoute.Cards.route) }
                        )
                    }
                    composable(AppRoute.Session.route) {
                        SessionScreen(
                            viewModel = sessionViewModel,
                            onNavigateToJoin = { navigateSingleTop(AppRoute.Join.route) },
                            onNavigateToCards = { navigateSingleTop(AppRoute.Cards.route) },
                            onNavigateToContribution = { navigateSingleTop(AppRoute.Contribution.route) }
                        )
                    }
                    composable(AppRoute.Contribution.route) {
                        ContributionScreen(
                            viewModel = contributionViewModel,
                            onOpenCards = { navigateSingleTop(AppRoute.Cards.route) }
                        )
                    }
                    composable(AppRoute.Cards.route) {
                        CardsScreen(viewModel = cardsViewModel)
                    }
                }
            }
        }
    }
}
