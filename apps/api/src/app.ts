import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import rateLimit from '@fastify/rate-limit'
import type { Pool } from 'pg'
import { Auth, requireStaff } from './auth.ts'
import { z } from 'zod'
import { Analytics } from './analytics.ts'
import { Contributions, contributionMaxBytes } from './contributions.ts'
import { ApiError, type Clock, createBody, emptyBody, joinBody, locale, loginBody, parse, sector, uuid } from './contract.ts'
import type { Inference } from './inference.ts'
import { historyLifetime, listMessages, saveDelivery } from './history.ts'
import { phraseDeck } from './phrase-cards.ts'
import { Sessions } from './sessions.ts'
import { StreamRelay } from './stream-relay.ts'
import { SessionStreams } from './session-streams.ts'
import { StreamTickets } from './stream-tickets.ts'
import { installStreamTransport } from './stream-transport.ts'

type Options = {
  pool: Pool
  replayKey: Buffer
  allowedOrigins: readonly string[]
  distributedStreams?: boolean
  crossSiteRefreshCookie?: boolean
  trustProxy?: boolean | string
  inferenceReady: () => Promise<boolean>
  inference?: Inference
  clock?: Clock
}

const limit = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } })

function requestError(error: unknown): ApiError {
  if (error instanceof ApiError) return error
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
  switch (code) {
    case 'FST_ERR_CTP_BODY_TOO_LARGE': return new ApiError('PAYLOAD_TOO_LARGE')
    case 'FST_ERR_CTP_INVALID_MEDIA_TYPE': return new ApiError('UNSUPPORTED_MEDIA_TYPE')
    case 'FST_ERR_CTP_EMPTY_JSON_BODY':
    case 'FST_ERR_CTP_INVALID_JSON_BODY':
    case 'FST_ERR_CTP_INVALID_CONTENT_LENGTH':
    case 'FST_ERR_BAD_URL': return new ApiError('INVALID_REQUEST')
    case 'ECONNREFUSED':
    case 'ECONNRESET':
    case 'ENOTFOUND':
    case 'ETIMEDOUT':
    case '57P01':
    case '57P02':
    case '57P03':
    case '53300':
    case '57014': return new ApiError('SERVICE_UNAVAILABLE')
    default: return new ApiError(code?.startsWith('08') ? 'SERVICE_UNAVAILABLE' : 'INTERNAL_ERROR')
  }
}

export function buildApp({
  pool, replayKey, distributedStreams, allowedOrigins, crossSiteRefreshCookie, inferenceReady, inference, trustProxy = false, clock = Date.now,
}: Options) {
  const app = Fastify({ bodyLimit: 16_384, trustProxy, genReqId: () => randomUUID(), requestIdHeader: false })
  const auth = new Auth(pool, clock, crossSiteRefreshCookie)
  const sessions = new Sessions(pool, replayKey, clock)
  const tickets = new StreamTickets(pool, clock)
  const analytics = new Analytics(pool, clock, replayKey)
  const contributions = new Contributions(pool, replayKey, clock)
  const streams = new SessionStreams(tickets, clock, inference, analytics.record.bind(analytics),
    async (id, delivery) => {
      try {
        await saveDelivery(pool, id, delivery, clock())
      } catch {
        // Retention failures must not prevent a live conversation.
        app.log.warn('Unable to save a final message.')
      }
    }, distributedStreams ? new StreamRelay(pool, replayKey) : undefined)
  installStreamTransport(app, {
    allowedOrigins,
    redeem: (ticket, sessionId) => tickets.consume(ticket, sessionId),
    open: (socket, grant) => streams.open(socket, grant),
  })
  let purge: Promise<unknown> | undefined
  const retention = setInterval(() => {
    if (purge) return
    const now = clock()
    purge = pool.query(
      `WITH expired_messages AS (
         DELETE FROM echosign.session_message WHERE created_at <= $3
       ), expired_contributions AS (
         DELETE FROM echosign.contribution WHERE expires_at <= $1
       )
       DELETE FROM echosign.uncertain_gesture WHERE created_at <= $2`,
      [new Date(now), new Date(now - 30 * 86_400_000), new Date(now - historyLifetime)],
    ).catch(() => { app.log.warn('Unable to purge expired records.') })
      .finally(() => { purge = undefined })
  }, 60_000).unref()
  app.addHook('preClose', async () => {
    clearInterval(retention)
    streams.stop()
    await purge
  })

  app.removeContentTypeParser('text/plain')
  app.removeContentTypeParser('application/json')
  const parseJson = app.getDefaultJsonParser('error', 'error')
  const utf8 = new TextDecoder('utf-8', { fatal: true })
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (request, body, done) => {
    let text: string
    try {
      text = typeof body === 'string' ? body : utf8.decode(body)
    } catch {
      return done(new ApiError('INVALID_REQUEST'))
    }
    parseJson(request, text, done)
  })
  app.addHook('onRequest', async (request, reply) => {
    if (request.url.startsWith('/v1/')) {
      reply.header('Cache-Control', 'no-store').header('Vary', 'Origin')
      const origin = request.headers.origin
      if (origin && allowedOrigins.includes(origin)) {
        reply.header('Access-Control-Allow-Origin', origin)
          .header('Access-Control-Allow-Credentials', 'true')
          .header('Access-Control-Expose-Headers', 'Date, ETag, Retry-After, X-Request-Id')
      }
    }
    const encoding = request.headers['content-encoding']
    if (encoding && encoding.toLowerCase() !== 'identity') throw new ApiError('UNSUPPORTED_MEDIA_TYPE')
  })

  app.options('/v1/*', async (request, reply) => {
    const origin = request.headers.origin
    if (!origin || !allowedOrigins.includes(origin)) throw new ApiError('FORBIDDEN')
    return reply.code(204)
      .header('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE')
      .header('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key, If-None-Match')
      .send()
  })

  app.setNotFoundHandler(() => { throw new ApiError('NOT_FOUND') })
  app.setErrorHandler((error, request, reply) => {
    const failure = requestError(error)
    reply.code(failure.status).header('X-Request-Id', request.id)
      .send({ error: { code: failure.code, message: failure.message, requestId: request.id } })
  })

  app.register(async api => {
    await api.register(rateLimit, {
      global: false,
      hook: 'onRequest',
      errorResponseBuilder: () => new ApiError('RATE_LIMITED'),
    })

    api.get('/health', async () => ({ status: 'ok' }))
    api.get('/ready', async () => {
      try {
        const [, inference] = await Promise.all([
          pool.query(`SELECT s.id, t.digest, c.id, u.id, m.latency_ms, a.accessed_at
            FROM echosign.counter_session s CROSS JOIN echosign.stream_ticket t
            CROSS JOIN echosign.contribution c CROSS JOIN echosign.uncertain_gesture u
            CROSS JOIN echosign.inference_measurement m CROSS JOIN echosign.contribution_sample_audit a
            CROSS JOIN echosign.session_message h LIMIT 0`),
          inferenceReady(),
        ])
        if (inference) return { status: 'ok' }
      } catch {
        // The public readiness response does not reveal failing dependencies.
      }
      throw new ApiError('SERVICE_UNAVAILABLE')
    })

    api.post('/v1/auth/login', limit(10), async (request, reply) => {
      const result = await auth.login(parse(loginBody, request.body))
      return reply.header('Set-Cookie', result.cookie).send(result.body)
    })

    api.post('/v1/auth/refresh', limit(30), async (request, reply) => {
      parse(emptyBody, request.body)
      const origin = request.headers.origin
      if ((origin !== undefined && !allowedOrigins.includes(origin)) ||
          (origin === undefined && request.headers['sec-fetch-site'] !== undefined)) {
        throw new ApiError('FORBIDDEN')
      }
      const result = await auth.refresh(request.headers.cookie)
      return reply.header('Set-Cookie', result.cookie).send(result.body)
    })

    api.post('/v1/auth/logout', async (request, reply) => {
      parse(emptyBody, request.body)
      await auth.logout(requireStaff(await auth.authenticate(request.headers.authorization)))
      return reply.code(204).header('Set-Cookie', auth.clearCookie()).send()
    })

    api.get('/v1/auth/me', async request => {
      const { id, tenantId, role } = requireStaff(await auth.authenticate(request.headers.authorization))
      return { id, tenantId, role }
    })

    api.post('/v1/sessions', limit(60), async (request, reply) => {
      const principal = await auth.authenticate(request.headers.authorization)
      const key = parse(uuid, request.headers['idempotency-key'])
      const result = await sessions.create(principal, key, parse(createBody, request.body))
      return reply.code(201).send(result)
    })

    api.post('/v1/sessions/join', limit(30), async request => {
      const joined = await sessions.join(parse(joinBody, request.body))
      streams.changed(joined.session)
      return joined
    })

    api.get<{ Params: { sessionId: string } }>('/v1/sessions/:sessionId', async request => {
      const principal = await auth.authenticate(request.headers.authorization)
      return sessions.get(principal, parse(uuid, request.params.sessionId))
    })

    api.get<{ Params: { sessionId: string } }>('/v1/sessions/:sessionId/messages', async request => {
      const principal = await auth.authenticate(request.headers.authorization)
      return listMessages(pool, replayKey, principal, parse(uuid, request.params.sessionId), request.query, clock())
    })

    api.post<{ Params: { sessionId: string } }>('/v1/sessions/:sessionId/qr', limit(60), async request => {
      const principal = await auth.authenticate(request.headers.authorization)
      parse(emptyBody, request.body)
      const key = parse(uuid, request.headers['idempotency-key'])
      return sessions.rotate(principal, parse(uuid, request.params.sessionId), key)
    })

    api.post<{ Params: { sessionId: string } }>('/v1/sessions/:sessionId/close', async request => {
      const principal = await auth.authenticate(request.headers.authorization)
      parse(emptyBody, request.body)
      const session = await sessions.close(principal, parse(uuid, request.params.sessionId))
      streams.changed(session)
      return session
    })

    api.post<{ Params: { sessionId: string } }>('/v1/sessions/:sessionId/stream-ticket', limit(60), request => {
      parse(emptyBody, request.body)
      return tickets.issue(request.headers.authorization, parse(uuid, request.params.sessionId))
    })

    api.get('/v1/sessions/:sessionId/stream', async () => {
      throw new ApiError('INVALID_REQUEST')
    })

    api.get('/v1/analytics/overview', async request => {
      const principal = requireStaff(await auth.authenticate(request.headers.authorization))
      return analytics.overview(principal.tenantId, request.query)
    })

    api.get('/v1/analytics/uncertain-gestures', async request => {
      const principal = requireStaff(await auth.authenticate(request.headers.authorization))
      return analytics.list(principal.tenantId, principal.id, request.query)
    })

    api.patch<{ Params: { itemId: string } }>('/v1/analytics/uncertain-gestures/:itemId', async request => {
      const principal = requireStaff(await auth.authenticate(request.headers.authorization))
      if (principal.role !== 'reviewer') throw new ApiError('FORBIDDEN')
      return analytics.resolve(principal.tenantId, parse(uuid, request.params.itemId), request.body)
    })

    api.post('/v1/contributions', { ...limit(12), bodyLimit: contributionMaxBytes }, async (request, reply) => {
      const principal = await auth.authenticate(request.headers.authorization)
      const key = parse(uuid, request.headers['idempotency-key'])
      return reply.code(201).send(await contributions.create(principal, key, request.body))
    })

    api.get('/v1/contributions', async request => {
      const principal = await auth.authenticate(request.headers.authorization)
      return contributions.list(principal, request.query)
    })

    api.get<{ Params: { contributionId: string } }>('/v1/contributions/:contributionId', async request => {
      const principal = await auth.authenticate(request.headers.authorization)
      return contributions.get(principal, parse(uuid, request.params.contributionId))
    })

    api.delete<{ Params: { contributionId: string } }>('/v1/contributions/:contributionId', limit(30), async (request, reply) => {
      parse(emptyBody, request.body)
      await contributions.withdraw(parse(uuid, request.params.contributionId), request.headers.authorization)
      return reply.code(204).send()
    })

    api.get<{ Params: { contributionId: string } }>('/v1/contributions/:contributionId/sample', async request => {
      const principal = await auth.authenticate(request.headers.authorization)
      return contributions.sample(principal, parse(uuid, request.params.contributionId))
    })

    api.patch<{ Params: { contributionId: string } }>('/v1/contributions/:contributionId/review', async request => {
      const principal = await auth.authenticate(request.headers.authorization)
      return contributions.review(principal, parse(uuid, request.params.contributionId), request.body)
    })

    const deckQuery = z.strictObject({ locale, sector: sector.optional() })
    api.get('/v1/phrase-cards', async (request, reply) => {
      const query = parse(deckQuery, request.query)
      const { deck, etag } = phraseDeck(query.locale, query.sector)
      reply.header('ETag', etag).header('Cache-Control', 'public, max-age=300')
      const validators = request.headers['if-none-match']?.split(',').map(value => value.trim().replace(/^W\//, ''))
      return validators?.some(value => value === etag || value === '*')
        ? reply.code(304).send()
        : reply.send(deck)
    })
  })

  return app
}
