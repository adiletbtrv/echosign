package kg.echosign.mobile.data.remote

import kg.echosign.mobile.data.remote.dto.ContributionReceiptDto
import kg.echosign.mobile.data.remote.dto.CreateContributionRequest
import kg.echosign.mobile.data.remote.dto.JoinSessionRequest
import kg.echosign.mobile.data.remote.dto.JoinSessionResponse
import kg.echosign.mobile.data.remote.dto.PhraseDeckDto
import kg.echosign.mobile.data.remote.dto.SessionDto
import kg.echosign.mobile.data.remote.dto.StreamTicketResponse
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.Path
import retrofit2.http.Query

interface EchoSignApi {
    @POST("v1/sessions/join")
    suspend fun joinSession(
        @Body request: JoinSessionRequest
    ): Response<JoinSessionResponse>

    @POST("v1/sessions/{sessionId}/stream-ticket")
    suspend fun issueStreamTicket(
        @Path("sessionId") sessionId: String,
        @Header("Authorization") authorization: String
    ): Response<StreamTicketResponse>

    @POST("v1/sessions/{sessionId}/close")
    suspend fun closeSession(
        @Path("sessionId") sessionId: String,
        @Header("Authorization") authorization: String
    ): Response<SessionDto>

    @GET("v1/phrase-cards")
    suspend fun listPhraseCards(
        @Query("locale") locale: String,
        @Query("sector") sector: String? = null,
        @Header("If-None-Match") ifNoneMatch: String? = null
    ): Response<PhraseDeckDto>

    @POST("v1/contributions")
    suspend fun createContribution(
        @Header("Authorization") authorization: String,
        @Header("Idempotency-Key") idempotencyKey: String,
        @Body request: CreateContributionRequest
    ): Response<ContributionReceiptDto>

    @DELETE("v1/contributions/{contributionId}")
    suspend fun withdrawContribution(
        @Path("contributionId") contributionId: String,
        @Header("Authorization") authorization: String
    ): Response<Unit>
}
