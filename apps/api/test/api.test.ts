import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import type { LightMyRequestResponse } from 'fastify'
import { Pool } from 'pg'
import { buildApp } from '../src/app.ts'
import { Analytics } from '../src/analytics.ts'
import { hashPassword, token } from '../src/credentials.ts'

if (!process.env.TEST_DATABASE_URL) throw new Error('Set TEST_DATABASE_URL to a migrated test database.')

const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL })
let now = Date.now()
let inference = true
const origin = 'https://operator.example.test'
const replayKey = randomBytes(32)
const options = { pool, replayKey, allowedOrigins: [origin], inferenceReady: async () => inference, clock: () => now }
const app = buildApp(options)
const otherInstance = buildApp(options)
const password = token()
const tenant = randomUUID()
const operator = { id: randomUUID(), tenant, role: 'operator', email: `${randomUUID()}@example.test` }
const teammate = { ...operator, id: randomUUID(), email: `${randomUUID()}@example.test` }
const external = { ...teammate, id: randomUUID(), tenant: randomUUID(), email: `${randomUUID()}@example.test` }
const reviewer = { ...teammate, id: randomUUID(), role: 'reviewer', email: `${randomUUID()}@example.test` }
const disabled = { ...operator, id: randomUUID(), email: `${randomUUID()}@example.test` }
const sessionInput: { sector: string; operatorLocale: string; historyRequested?: boolean } = {
  sector: 'public_service', operatorLocale: 'ru',
}

before(async () => {
  const hash = await hashPassword(password)
  for (const staff of [operator, teammate, external, reviewer, disabled]) {
    await pool.query(
      'INSERT INTO echosign.staff (id, tenant_id, email, password_hash, role, disabled) VALUES ($1, $2, $3, $4, $5, $6)',
      [staff.id, staff.tenant, staff.email, hash, staff.role, staff === disabled],
    )
  }
})

after(async () => {
  await Promise.all([app.close(), otherInstance.close()])
  await pool.end()
})

function assertError(response: LightMyRequestResponse, status: number, code: string) {
  assert.equal(response.statusCode, status, response.body)
  const { error } = response.json()
  assert.equal(error.code, code)
  assert.equal(error.requestId, response.headers['x-request-id'])
  assert.match(error.requestId, /^[\da-f-]{36}$/)
}

function readCookie(header: string | string[] | undefined) {
  assert.equal(typeof header, 'string')
  const cookie = (header as string).split(';')[0]
  assert.ok(cookie)
  return cookie
}

const bearer = (accessToken: string) => ({ authorization: 'Bearer ' + accessToken })
const login = (email = operator.email, suppliedPassword = password, remoteAddress = '192.0.2.2') => app.inject({
  method: 'POST', url: '/v1/auth/login', remoteAddress, payload: { email, password: suppliedPassword },
})

let loginAddress = 10
async function signIn(email = operator.email) {
  const response = await login(email, password, `192.0.2.${loginAddress++}`)
  assert.equal(response.statusCode, 200, response.body)
  assert.equal(response.headers['cache-control'], 'no-store')
  return response.json<{ accessToken: string; expiresAt: string; user: object }>()
}

function requestCreate(accessToken: string, key = randomUUID(), payload = sessionInput, api = app) {
  return api.inject({
    method: 'POST', url: '/v1/sessions', headers: { ...bearer(accessToken), 'idempotency-key': key }, payload,
  })
}

async function create(accessToken: string, key = randomUUID(), payload = sessionInput) {
  const response = await requestCreate(accessToken, key, payload)
  assert.equal(response.statusCode, 201, response.body)
  assert.equal(response.headers['cache-control'], 'no-store')
  return response.json<{ session: { id: string; status: string; expiresAt: string }; qr: {
    payload: { v: number; joinCode: string }; expiresAt: string
  } }>()
}

function join(joinCode: string, api = app, historyConsent = false) {
  return api.inject({
    method: 'POST', url: '/v1/sessions/join', payload: { joinCode, locale: 'ky', historyConsent },
  })
}

function sessionRequest(id: string, accessToken: string, operation: 'read' | 'qr' | 'close', key = randomUUID()) {
  return app.inject({
    method: operation === 'read' ? 'GET' : 'POST',
    url: '/v1/sessions/' + id + (operation === 'read' ? '' : '/' + operation),
    headers: { ...bearer(accessToken), 'idempotency-key': key },
  })
}

test('health and readiness have the contract shape and keep dependency errors private', async () => {
  for (const url of ['/health', '/ready']) {
    const response = await app.inject(url)
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.json(), { status: 'ok' })
  }
  inference = false
  try {
    assertError(await app.inject('/ready'), 503, 'SERVICE_UNAVAILABLE')
    assert.equal((await app.inject('/health')).statusCode, 200)
  } finally {
    inference = true
  }
  const unavailablePool = new Pool({ connectionString: process.env.TEST_DATABASE_URL })
  await unavailablePool.end()
  const api = buildApp({ ...options, pool: unavailablePool })
  try {
    assertError(await api.inject('/ready'), 503, 'SERVICE_UNAVAILABLE')
    assert.equal((await api.inject('/health')).statusCode, 200)
  } finally {
    await api.close()
  }
})

test('phrase decks are filtered and cached by locale and sector', async () => {
  const url = '/v1/phrase-cards?locale=ky&sector=public_service'
  const response = await app.inject(url)
  assert.equal(response.statusCode, 200)
  const etag = response.headers.etag
  assert.equal(typeof etag, 'string')
  const deck = response.json<{ locale: string; cards: { id: string; sector: string }[] }>()
  assert.equal(deck.locale, 'ky')
  assert.ok(deck.cards.some(card => card.id === 'ps_passport_ready'))
  assert.ok(deck.cards.every(card => card.sector === 'public_service'))
  assert.equal((await app.inject({ url, headers: { 'if-none-match': etag } })).statusCode, 304)
  assert.equal((await app.inject({ url: url.replace('ky', 'ru'), headers: { 'if-none-match': etag } })).statusCode, 200)
})

test('contributions enforce consent, one review, audit and physical sample removal', async () => {
  const operatorToken = (await signIn()).accessToken
  const reviewerToken = (await signIn(reviewer.email)).accessToken
  const teammateToken = (await signIn(teammate.email)).accessToken
  const externalToken = (await signIn(external.email)).accessToken
  const restricted = process.env.RESTRICTED_TEST_DATABASE_URL
  const rolePool = restricted ? new Pool({ connectionString: restricted }) : undefined
  const api = rolePool ? buildApp({ ...options, pool: rolePool }) : app
  try {
    assert.equal((await api.inject('/ready')).statusCode, 200)
    const base = '/v1/contributions'
    const key = randomUUID()
    const sample = {
      consentVersion: '1', captureFormat: 'mediapipe_hands_v1',
      frames: Array.from({ length: 15 }, () => ({
        left: Array.from({ length: 21 }, () => [0.1, 0.2, 0]), right: null,
      })),
    }
    const payload = { sector: 'public_service', phraseId: 'ps_passport_ready', consentAccepted: true, sample }
    const headers = { ...bearer(operatorToken), 'idempotency-key': key }
    const submit = (body: object) => api.inject({ method: 'POST', url: base, headers, payload: body })
    assertError(await submit({ ...payload, consentAccepted: false }), 400, 'INVALID_REQUEST')
    const created = await submit(payload)
    assert.equal(created.statusCode, 201, created.body)
    assert.equal((await submit(payload)).body, created.body)
    assertError(await submit({ ...payload, phraseId: 'ps_need_certificate' }), 409, 'CONFLICT')
    const { contribution: { id }, withdrawalToken } = created.json<{ contribution: { id: string }; withdrawalToken: string }>()
    const url = base + '/' + id
    const get = (path: string, token: string) => api.inject({ url: path, headers: bearer(token) })
    assert.equal((await get(url, operatorToken)).statusCode, 200)
    for (const token of [teammateToken, externalToken]) assertError(await get(url, token), 404, 'NOT_FOUND')
    assertError(await get(url + '/sample', operatorToken), 403, 'FORBIDDEN')
    const isolated = await get(url + '/sample', reviewerToken)
    assert.equal(isolated.statusCode, 200, isolated.body)
    assert.deepEqual(isolated.json(), sample)
    const audit = await pool.query('SELECT reviewer_id FROM echosign.contribution_sample_audit WHERE contribution_id = $1', [id])
    assert.deepEqual(audit.rows, [{ reviewer_id: reviewer.id }])
    const review = () => api.inject({
      method: 'PATCH', url: url + '/review', headers: bearer(reviewerToken),
      payload: { version: 1, decision: 'approved', reason: 'valid_sample' },
    })
    const decisions = await Promise.all([review(), review()])
    assert.deepEqual(decisions.map(item => item.statusCode).sort(), [200, 409])
    const withdraw = (token: string) => api.inject({ method: 'DELETE', url, headers: bearer(token) })
    assertError(await withdraw(reviewerToken), 404, 'NOT_FOUND')
    assertError(await get(url, withdrawalToken), 401, 'UNAUTHENTICATED')
    assert.equal((await withdraw(withdrawalToken)).statusCode, 204)
    assert.equal((await withdraw(withdrawalToken)).statusCode, 204)
    assertError(await get(url + '/sample', reviewerToken), 404, 'NOT_FOUND')
    const removed = await pool.query('SELECT sample FROM echosign.contribution WHERE id = $1', [id])
    assert.deepEqual(removed.rows, [{ sample: null }])
  } finally {
    if (rolePool) {
      await api.close()
      await rolePool.end()
    }
  }
})

test('analytics limits tenant scope and resolves uncertainty at one version', async () => {
  const analytics = new Analytics(pool, () => now, replayKey)
  const operatorToken = (await signIn()).accessToken
  const reviewerToken = (await signIn(reviewer.email)).accessToken
  const externalToken = (await signIn(external.email)).accessToken
  const result = {
    status: 'uncertain', text: null, translations: null, glosses: [], confidence: 0.21,
    reason: 'low_confidence', modelVersion: 'test-1',
  } as const
  const inferenceResult = { ...result, glosses: [] as [] }
  await analytics.record(tenant, 'banking', 'ru', inferenceResult, 123)
  await analytics.record(tenant, 'banking', 'ky', inferenceResult, 123)
  await analytics.record(external.tenant, 'banking', 'ky', inferenceResult, 456)
  const url = '/v1/analytics/uncertain-gestures'
  const first = await app.inject({ url: url + '?limit=1', headers: bearer(operatorToken) })
  assert.equal(first.statusCode, 200, first.body)
  const { items, nextCursor } = first.json<{ items: { id: string; version: number }[]; nextCursor: string }>()
  const item = items[0]!
  assert.ok(nextCursor)
  assert.equal(item.version, 1)
  const next = url + '?limit=1&cursor=' + nextCursor
  assertError(await app.inject({ url: next, headers: bearer(reviewerToken) }), 400, 'INVALID_REQUEST')
  const second = await app.inject({ url: next, headers: bearer(operatorToken) })
  assert.equal(second.statusCode, 200, second.body)
  assert.equal(second.json().nextCursor, null)
  const resolve = (token: string) => app.inject({
    method: 'PATCH', url: url + '/' + item.id, headers: bearer(token),
    payload: { version: 1, resolution: 'capture_example' },
  })
  assertError(await resolve(operatorToken), 403, 'FORBIDDEN')
  const resolved = await resolve(reviewerToken)
  assert.equal(resolved.statusCode, 200, resolved.body)
  assert.equal(resolved.json().version, 2)
  assertError(await resolve(reviewerToken), 409, 'CONFLICT')
  const range = '/v1/analytics/overview?from=' + new Date(now - 1).toISOString() +
    '&to=' + new Date(now + 1).toISOString() + '&sector=banking'
  const own = await app.inject({ url: range, headers: bearer(operatorToken) })
  assert.equal(own.statusCode, 200, own.body)
  assert.equal(own.json().inferenceWindows, 2)
  assert.equal(own.json().p95InferenceMs, 123)
  const externalOverview = await app.inject({ url: range, headers: bearer(externalToken) })
  assert.equal(externalOverview.json().inferenceWindows, 1)
  assert.equal(externalOverview.json().p95InferenceMs, 456)
})

test('staff login, refresh rotation, replay revocation, and logout', async () => {
  const response = await login()
  assert.equal(response.statusCode, 200, response.body)
  const { accessToken, expiresAt, user } = response.json()
  assert.deepEqual(user, { id: operator.id, tenantId: tenant, role: 'operator' })
  assert.equal(Date.parse(expiresAt) - now, 900_000)
  assert.match(String(response.headers['set-cookie']), /; Path=\/v1\/auth; Secure; HttpOnly; SameSite=Strict; Expires=/)
  const cookie = readCookie(response.headers['set-cookie'])
  const me = (credential: string) => app.inject({ url: '/v1/auth/me', headers: bearer(credential) })
  assert.deepEqual((await me(accessToken)).json(), user)

  for (const denied of [await login(operator.email, token()), await login(disabled.email), await login('missing@example.test')]) {
    assertError(denied, 401, 'UNAUTHENTICATED')
    assert.equal(denied.json().error.message, 'Authentication required.')
  }
  const refresh = (requestOrigin: string, value: string) => app.inject({
    method: 'POST', url: '/v1/auth/refresh', headers: { cookie: value, origin: requestOrigin },
  })
  assertError(await refresh('https://outside.example.test', cookie), 403, 'FORBIDDEN')
  now += 900_000
  assertError(await me(accessToken), 401, 'UNAUTHENTICATED')
  const rotated = await refresh(origin, cookie)
  assert.equal(rotated.statusCode, 200, rotated.body)
  const rotatedCookie = readCookie(rotated.headers['set-cookie'])
  assert.notEqual(rotatedCookie, cookie)
  assert.equal(String(rotated.headers['set-cookie']).split('Expires=')[1],
    String(response.headers['set-cookie']).split('Expires=')[1])
  assertError(await refresh(origin, cookie), 401, 'UNAUTHENTICATED')
  assertError(await me(rotated.json().accessToken), 401, 'UNAUTHENTICATED')
  assertError(await refresh(origin, rotatedCookie), 401, 'UNAUTHENTICATED')

  const valid = await signIn()
  const logout = await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: bearer(valid.accessToken) })
  assert.equal(logout.statusCode, 204)
  assert.match(String(logout.headers['set-cookie']), /^echosign_refresh=; .*Expires=Thu, 01 Jan 1970/)
  assertError(await me(valid.accessToken), 401, 'UNAUTHENTICATED')
})

test('expired and replaced QR codes return 410, and rotation is replayable', async () => {
  const { accessToken } = await signIn()
  const initial = await create(accessToken)
  assert.equal(initial.session.status, 'waiting')
  assert.equal(Date.parse(initial.session.expiresAt) - now, 30 * 60_000)
  assert.equal(Date.parse(initial.qr.expiresAt) - now, 60_000)
  assert.equal(initial.qr.payload.v, 1)
  assert.match(initial.qr.payload.joinCode, /^[\w-]{21}[AQgw]$/)
  now += 60_000
  assertError(await join(initial.qr.payload.joinCode), 410, 'QR_UNAVAILABLE')
  assertError(await join(token(16)), 410, 'QR_UNAVAILABLE')
  const key = randomUUID()
  const rotation = await sessionRequest(initial.session.id, accessToken, 'qr', key)
  assert.equal(rotation.statusCode, 200, rotation.body)
  assert.deepEqual((await sessionRequest(initial.session.id, accessToken, 'qr', key)).json(), rotation.json())
  const replacement = await sessionRequest(initial.session.id, accessToken, 'qr')
  assert.equal(replacement.statusCode, 200)
  assertError(await join(rotation.json().qr.payload.joinCode), 410, 'QR_UNAVAILABLE')
  assert.equal((await join(replacement.json().qr.payload.joinCode)).statusCode, 200)
  assertError(await sessionRequest(initial.session.id, accessToken, 'qr'), 409, 'CONFLICT')
})

test('only one QR redemption succeeds across two API instances', async () => {
  const { accessToken } = await signIn()
  const initial = await create(accessToken, randomUUID(), { ...sessionInput, historyRequested: true })
  const code = initial.qr.payload.joinCode
  const results = await Promise.all([join(code, app, true), join(code, otherInstance, true)])
  const accepted = results.find(response => response.statusCode === 200)
  const rejected = results.find(response => response.statusCode === 410)
  assert.ok(accepted, results.map(response => response.statusCode).join(','))
  assert.ok(rejected)
  assertError(rejected, 410, 'QR_UNAVAILABLE')
  assertError(await join(code), 410, 'QR_UNAVAILABLE')
  assert.equal(accepted.headers['cache-control'], 'no-store')
  const { session, expiresAt } = accepted.json()
  assert.equal(session.status, 'active')
  assert.equal(session.mobileLocale, 'ky')
  assert.equal(session.historyEnabled, true)
  assert.equal(expiresAt, initial.session.expiresAt)
})

test('close invalidates a live QR and both participants see a stable terminal state', async () => {
  const { accessToken } = await signIn()
  const waiting = await create(accessToken)
  const closed = await sessionRequest(waiting.session.id, accessToken, 'close')
  assert.equal(closed.statusCode, 200)
  assert.equal(closed.json().status, 'closed')
  assert.equal(Date.parse(closed.json().endedAt), now)
  assertError(await join(waiting.qr.payload.joinCode), 410, 'QR_UNAVAILABLE')
  assertError(await sessionRequest(waiting.session.id, accessToken, 'qr'), 409, 'SESSION_ENDED')

  const active = await create(accessToken)
  const joined = await join(active.qr.payload.joinCode)
  assert.equal(joined.statusCode, 200)
  const mobile = joined.json().accessToken
  assertError(await sessionRequest(waiting.session.id, mobile, 'read'), 404, 'NOT_FOUND')
  const mobileClosed = await sessionRequest(active.session.id, mobile, 'close')
  assert.equal(mobileClosed.statusCode, 200)
  now += 1000
  for (const credential of [accessToken, mobile]) {
    for (const operation of ['read', 'close'] as const) {
      const repeat = await sessionRequest(active.session.id, credential, operation)
      assert.equal(repeat.statusCode, 200)
      assert.deepEqual(repeat.json(), mobileClosed.json())
    }
  }
})

test('organizations, owners and roles cannot access another operator session', async () => {
  const { accessToken } = await signIn()
  const key = randomUUID()
  const original = await create(accessToken, key)
  for (const staff of [teammate, external, reviewer]) {
    const { accessToken: stranger } = await signIn(staff.email)
    for (const operation of ['read', 'qr', 'close'] as const) {
      assertError(await sessionRequest(original.session.id, stranger, operation), 404, 'NOT_FOUND')
    }
    if (staff === reviewer) {
      assertError(await requestCreate(stranger), 403, 'FORBIDDEN')
    } else {
      assert.notEqual((await create(stranger, key)).session.id, original.session.id)
    }
  }
  assert.equal((await sessionRequest(original.session.id, accessToken, 'read')).json().status, 'waiting')
})

test('idempotency commits one encrypted response, with canonical defaults and a 24-hour replay window', async () => {
  const { accessToken } = await signIn()
  const key = randomUUID()
  const [first, second] = await Promise.all([
    requestCreate(accessToken, key),
    requestCreate(accessToken, key, { ...sessionInput, historyRequested: false }, otherInstance),
  ])
  assert.equal(first.statusCode, 201, first.body)
  assert.equal(second.statusCode, 201, second.body)
  assert.deepEqual(first.json(), second.json())
  const { rows: [stored] } = await pool.query<{ response: Buffer }>(
    'SELECT response FROM echosign.idempotency WHERE scope = $1', [`${tenant}:${operator.id}:create:${key}`],
  )
  assert.ok(stored)
  assert.equal(stored.response.includes(first.json().qr.payload.joinCode), false)
  assertError(await requestCreate(accessToken, key, { ...sessionInput, sector: 'banking' }), 409, 'CONFLICT')
  now += 24 * 60 * 60_000 - 1000
  const renewed = await signIn()
  assert.deepEqual((await requestCreate(renewed.accessToken, key)).json(), first.json())
  now += 1000
  const fresh = await create(renewed.accessToken, key)
  assert.notEqual(fresh.session.id, first.json().session.id)
})

test('the QR is capped by the session deadline and an expired session stays expired', async () => {
  const { accessToken } = await signIn()
  const initial = await create(accessToken)
  now += 30 * 60_000 - 1000
  const renewed = await signIn()
  const rotated = await sessionRequest(initial.session.id, renewed.accessToken, 'qr')
  assert.equal(rotated.statusCode, 200)
  assert.equal(rotated.json().qr.expiresAt, initial.session.expiresAt)
  now += 1000
  assertError(await join(rotated.json().qr.payload.joinCode), 410, 'QR_UNAVAILABLE')
  const result = await sessionRequest(initial.session.id, renewed.accessToken, 'close')
  assert.equal(result.statusCode, 200)
  assert.equal(result.json().status, 'expired')
  assert.equal(result.json().endedAt, initial.session.expiresAt)
})

test('JSON write validation, unsupported media, and the rate limit use the error envelope', async () => {
  const url = '/v1/sessions/join'
  const headers = { 'content-type': 'application/json' }
  for (const payload of [{ joinCode: 'short', locale: 'ky' }, { joinCode: token(16), locale: 'ky', extra: true }, '{']) {
    assertError(await app.inject({ method: 'POST', url, headers, payload }), 400, 'INVALID_REQUEST')
  }
  assertError(await app.inject({ method: 'POST', url, headers, payload: Buffer.from([0xff]) }), 400, 'INVALID_REQUEST')
  assertError(await app.inject({ method: 'POST', url, headers, payload: JSON.stringify('a'.repeat(17_000)) }),
    413, 'PAYLOAD_TOO_LARGE')
  assertError(await app.inject({ method: 'POST', url, headers: { 'content-type': 'text/plain' }, payload: '{}' }),
    415, 'UNSUPPORTED_MEDIA_TYPE')
  const attempts = await Promise.all(Array.from({ length: 31 }, () => app.inject({
    method: 'POST', url, remoteAddress: '192.0.2.1', payload: { joinCode: token(16), locale: 'ky' },
  })))
  assert.equal(attempts.filter(response => response.statusCode === 410).length, 30)
  const throttled = attempts.find(response => response.statusCode === 429)
  assert.ok(throttled)
  assertError(throttled, 429, 'RATE_LIMITED')
  assert.ok(Number(throttled.headers['retry-after']) >= 1)
})
