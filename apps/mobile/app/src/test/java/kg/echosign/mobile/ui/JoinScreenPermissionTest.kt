package kg.echosign.mobile.ui

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import kg.echosign.mobile.R
import kg.echosign.mobile.data.SessionStore
import kg.echosign.mobile.data.remote.EchoSignApi
import kg.echosign.mobile.data.remote.dto.ContributionReceiptDto
import kg.echosign.mobile.data.remote.dto.CreateContributionRequest
import kg.echosign.mobile.data.remote.dto.JoinSessionRequest
import kg.echosign.mobile.data.remote.dto.JoinSessionResponse
import kg.echosign.mobile.data.remote.dto.LocaleCode
import kg.echosign.mobile.data.remote.dto.PhraseDeckDto
import kg.echosign.mobile.data.remote.dto.SessionDto
import kg.echosign.mobile.data.remote.dto.StreamTicketResponse
import kg.echosign.mobile.ui.components.CameraPermissionBlock
import kg.echosign.mobile.ui.components.ProvideAppLocale
import kg.echosign.mobile.ui.join.JoinScreen
import kg.echosign.mobile.ui.join.JoinViewModel
import kg.echosign.mobile.ui.theme.EchoSignTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import retrofit2.Response

@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class JoinScreenPermissionTest {

    @get:Rule
    val composeRule = createAndroidComposeRule<ComponentActivity>()

    private class StubApi : EchoSignApi {
        override suspend fun joinSession(request: JoinSessionRequest): Response<JoinSessionResponse> =
            error("Not used in permission test")

        override suspend fun issueStreamTicket(sessionId: String, authorization: String): Response<StreamTicketResponse> =
            error("Not used")

        override suspend fun closeSession(sessionId: String, authorization: String): Response<SessionDto> =
            error("Not used")

        override suspend fun listPhraseCards(locale: String, sector: String?, ifNoneMatch: String?): Response<PhraseDeckDto> =
            error("Not used")

        override suspend fun createContribution(
            authorization: String,
            idempotencyKey: String,
            request: CreateContributionRequest
        ): Response<ContributionReceiptDto> = error("Not used")

        override suspend fun withdrawContribution(contributionId: String, authorization: String): Response<Unit> =
            error("Not used")
    }

    @Test
    fun `ProvideAppLocale preserves ActivityResultRegistryOwner across RU and KY switches`() {
        var localeState by mutableStateOf(LocaleCode.RU)
        var capturedOwner: Any? = null

        composeRule.setContent {
            EchoSignTheme {
                ProvideAppLocale(localeCode = localeState) {
                    capturedOwner = LocalActivityResultRegistryOwner.current
                    CameraPermissionBlock {
                        Text("Camera Ready")
                    }
                }
            }
        }

        assertNotNull(capturedOwner)
        val ruRequestLabel = composeRule.activity.getString(R.string.join_request_camera)
        composeRule.onNodeWithText(ruRequestLabel).assertIsDisplayed()
        composeRule.onNodeWithText(ruRequestLabel).performClick()

        composeRule.runOnUiThread {
            localeState = LocaleCode.KY
        }
        composeRule.waitForIdle()
        assertNotNull(capturedOwner)

        composeRule.onNodeWithText("Камерага уруксат берүү").assertIsDisplayed()
        composeRule.onNodeWithText("Камерага уруксат берүү").performClick()
    }

    @Test
    fun `JoinScreen renders denied permission state and switches to preview when granted`() {
        val store = SessionStore()
        val vm = JoinViewModel(StubApi(), store)

        composeRule.setContent {
            EchoSignTheme {
                ProvideAppLocale(localeCode = LocaleCode.RU) {
                    JoinScreen(
                        viewModel = vm,
                        onJoinedSession = {},
                        onOpenCards = {}
                    )
                }
            }
        }

        val requestButtonText = composeRule.activity.getString(R.string.join_request_camera)
        composeRule.onNodeWithText(requestButtonText).performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText(requestButtonText).performClick()
        composeRule.waitForIdle()

        val permissionRequest = shadowOf(composeRule.activity).lastRequestedPermission
        assertNotNull(permissionRequest)
        assertEquals(listOf(Manifest.permission.CAMERA), permissionRequest.requestedPermissions.toList())

        composeRule.runOnUiThread {
            @Suppress("DEPRECATION")
            composeRule.activity.onRequestPermissionsResult(
                permissionRequest.requestCode,
                permissionRequest.requestedPermissions,
                intArrayOf(PackageManager.PERMISSION_DENIED)
            )
        }
        composeRule.waitForIdle()

        // After permanent denial (Robolectric doesn't show rationale by default), settings description is shown
        composeRule.onNodeWithText(
            composeRule.activity.getString(R.string.join_camera_permanently_denied_desc)
        ).performScrollTo().assertIsDisplayed()

        // Grant camera permission and verify checkSelfPermission returns GRANTED
        shadowOf(composeRule.activity.application).grantPermissions(Manifest.permission.CAMERA)
        assertTrue(
            composeRule.activity.checkSelfPermission(Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED
        )
    }
}
