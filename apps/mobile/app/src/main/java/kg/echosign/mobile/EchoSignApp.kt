package kg.echosign.mobile

import android.os.SystemClock
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Chat
import androidx.compose.material.icons.automirrored.filled.MenuBook
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Videocam
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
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

sealed class AppRoute(val route: String, val labelRes: Int) {
    data object Join : AppRoute("join", R.string.nav_join)
    data object Session : AppRoute("session", R.string.nav_session)
    data object Contribution : AppRoute("contribution", R.string.nav_contribution)
    data object Cards : AppRoute("cards", R.string.nav_cards)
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
                    NavigationBar {
                        NavigationBarItem(
                            selected = currentRoute == AppRoute.Join.route,
                            onClick = { navigateSingleTop(AppRoute.Join.route) },
                            icon = { Icon(Icons.Default.QrCodeScanner, contentDescription = null) },
                            label = { Text(stringResource(AppRoute.Join.labelRes)) }
                        )
                        NavigationBarItem(
                            selected = currentRoute == AppRoute.Session.route,
                            onClick = { navigateSingleTop(AppRoute.Session.route) },
                            enabled = activeSession != null || currentRoute == AppRoute.Session.route,
                            icon = { Icon(Icons.AutoMirrored.Filled.Chat, contentDescription = null) },
                            label = { Text(stringResource(AppRoute.Session.labelRes)) }
                        )
                        NavigationBarItem(
                            selected = currentRoute == AppRoute.Contribution.route,
                            onClick = { navigateSingleTop(AppRoute.Contribution.route) },
                            icon = { Icon(Icons.Default.Videocam, contentDescription = null) },
                            label = { Text(stringResource(AppRoute.Contribution.labelRes)) }
                        )
                        NavigationBarItem(
                            selected = currentRoute == AppRoute.Cards.route,
                            onClick = { navigateSingleTop(AppRoute.Cards.route) },
                            icon = { Icon(Icons.AutoMirrored.Filled.MenuBook, contentDescription = null) },
                            label = { Text(stringResource(AppRoute.Cards.labelRes)) }
                        )
                    }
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
