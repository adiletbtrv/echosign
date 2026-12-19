import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { after, before, test } from 'node:test'
import { Pool } from 'pg'
import WebSocket from 'ws'
import { buildApp } from '../src/app.ts'
import { hashPassword, token } from '../src/credentials.ts'
import type { InferenceResult } from '../src/inference.ts'
import { STREAM_PROTOCOL } from '../src/stream-transport.ts'

if (!process.env.TEST_DATABASE_URL) throw new Error('Set TEST_DATABASE_URL to a migrated test database.')

const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL })
const origin = 'https://operator.example.test'
let now = Date.now()
const options = { pool, distributedStreams: true, replayKey: randomBytes(32), allowedOrigins: [origin], inferenceReady: async () => true, clock: () => now }
const api = buildApp(options)
const inferenceJobs: ReturnType<typeof Promise.withResolvers<InferenceResult>>[] = []
const otherApi = buildApp({
  ...options,
  inference: (_input, signal) => {
    const job = Promise.withResolvers<InferenceResult>()
    signal.addEventListener('abort', () => job.reject(signal.reason), { once: true })
    inferenceJobs.push(job)
    return job.promise
  },
})
const password = token()
const tenant = randomUUID()
const operator = { id: randomUUID(), email: randomUUID() + '@example.test' }
const teammate = { id: randomUUID(), email: randomUUID() + '@example.test' }
const outsider = { id: randomUUID(), email: randomUUID() + '@example.test' }
const reviewer = { id: randomUUID(), email: randomUUID() + '@example.test' }
let host: string
let otherHost: string

before(async () => {
  const hash = await hashPassword(password)
  for (const member of [operator, teammate, outsider, reviewer]) {
    await pool.query(
      'INSERT INTO echosign.staff (id, tenant_id, email, password_hash, role) VALUES ($1, $2, $3, $4, $5)',
      [member.id, member === outsider ? randomUUID() : tenant, member.email, hash,
        member === reviewer ? 'reviewer' : 'operator'],
    )
  }
  const [first, second] = await Promise.all([api.listen({ host: '127.0.0.1', port: 0 }), otherApi.listen({ host: '127.0.0.1', port: 0 })])
  host = first.replace('http:', 'ws:')
  otherHost = second.replace('http:', 'ws:')
})

after(async () => {
  await Promise.all([api.close(), otherApi.close()])
  await pool.end()
})

const bearer = (accessToken: string) => ({ authorization: 'Bearer ' + accessToken })

async function signIn(email = operator.email) {
  const response = await api.inject({ method: 'POST', url: '/v1/auth/login', payload: { email, password } })
  assert.equal(response.statusCode, 200, response.body)
  return response.json<{ accessToken: string; expiresAt: string }>()
}

async function create(accessToken: string, historyRequested = false) {
  const response = await api.inject({
    method: 'POST', url: '/v1/sessions',
    headers: { ...bearer(accessToken), 'idempotency-key': randomUUID() },
    payload: { sector: 'public_service', operatorLocale: 'ru', historyRequested },
  })
  assert.equal(response.statusCode, 201, response.body)
  return response.json<{ session: { id: string }; qr: { payload: { joinCode: string } } }>()
}

async function join(joinCode: string, historyConsent = false) {
  const response = await api.inject({
    method: 'POST', url: '/v1/sessions/join', payload: { joinCode, locale: 'ky', historyConsent },
  })
  assert.equal(response.statusCode, 200, response.body)
  return response.json<{ accessToken: string; expiresAt: string }>()
}

function issue(sessionId: string, accessToken: string) {
  return api.inject({ method: 'POST', url: '/v1/sessions/' + sessionId + '/stream-ticket', headers: bearer(accessToken) })
}

async function mint(sessionId: string, accessToken: string) {
  const response = await issue(sessionId, accessToken)
  assert.equal(response.statusCode, 200, response.body)
  assert.equal(response.headers['cache-control'], 'no-store')
  return response.json<{ ticket: string; expiresAt: string }>()
}

function wsUrl(sessionId: string, ticket: string, address = host) {
  return address + '/v1/sessions/' + sessionId + '/stream?ticket=' + ticket
}

function handshake(
  sessionId: string, ticket: string, address = host, requestOrigin?: string, protocol = STREAM_PROTOCOL,
): Promise<{ status: number; socket?: WebSocket }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl(sessionId, ticket, address), protocol, { origin: requestOrigin, handshakeTimeout: 4_000 })
    socket.on('error', reject)
    socket.once('open', () => resolve({ status: 101, socket }))
    socket.once('unexpected-response', (_request, response) => {
      response.resume()
      resolve({ status: response.statusCode ?? 0 })
    })
  })
}

type Envelope = { v: 1; type: string; id: string; sessionId: string; payload: Record<string, unknown> }

class Client {
  private readonly socket: WebSocket
  private readonly inbox = new EventEmitter()
  private readonly messages: Envelope[] = []
  readonly closed: Promise<number>
  readonly id: string

  constructor(id: string, ticket: string, browser = false, address = host) {
    this.id = id
    this.socket = new WebSocket(wsUrl(id, ticket, address), STREAM_PROTOCOL, { origin: browser ? origin : undefined, handshakeTimeout: 4_000 })
    this.socket.on('message', bytes => {
      this.messages.push(JSON.parse(bytes.toString()) as Envelope)
      this.inbox.emit('message')
    })
    this.socket.on('error', () => this.inbox.emit('message'))
    this.closed = new Promise(resolve => this.socket.once('close', code => { resolve(code); this.inbox.emit('message') }))
  }

  send(type: string, payload: object, id = randomUUID()) {
    this.socket.send(JSON.stringify({ v: 1, sessionId: this.id, type, id, payload }))
    return id
  }

  binary() {
    this.socket.send(Buffer.from('binary'))
  }

  oversized() {
    this.socket.send(' '.repeat(48 * 1024 + 1))
  }

  async next(type: string) {
    const signal = AbortSignal.timeout(4_000)
    while (!this.messages.length && this.socket.readyState < WebSocket.CLOSING) {
      await once(this.inbox, 'message', { signal })
    }
    const next = this.messages.shift()
    assert.ok(next, 'Expected stream event ' + type)
    assert.equal(next.type, type)
    assert.equal(next.sessionId, this.id)
    return next
  }

  async resume(afterEventId: string | null, status = 'ok') {
    this.send('session.resume', { afterEventId })
    assert.equal((await this.next('session.resume.result')).payload.status, status)
  }

  terminate() {
    this.socket.terminate()
  }
}

test('ticket scope, expiration, logout, and one redemption across two API instances', { timeout: 30_000 }, async () => {
  const owner = await signIn()
  const { session } = await create(owner.accessToken)
  const other = await create(owner.accessToken)
  for (const member of [teammate, outsider, reviewer]) {
    const staff = await signIn(member.email)
    const forbidden = await issue(session.id, staff.accessToken)
    assert.equal(forbidden.statusCode, 404)
    const history = await api.inject({ url: '/v1/sessions/' + session.id + '/messages', headers: bearer(staff.accessToken) })
    assert.equal(history.statusCode, 404)
    assert.equal(forbidden.json().error.code, 'NOT_FOUND')
  }

  const initial = await mint(session.id, owner.accessToken)
  assert.equal(Date.parse(initial.expiresAt) - now, 30_000)
  assert.equal((await handshake(session.id, initial.ticket, host, 'https://wrong.example.test')).status, 403)
  assert.equal((await handshake(session.id, initial.ticket, host, origin, 'other.v1')).status, 400)
  assert.equal((await handshake(other.session.id, initial.ticket)).status, 404)
  assert.equal((await handshake(session.id, initial.ticket)).status, 401)

  const single = await mint(session.id, owner.accessToken)
  const results = await Promise.all([handshake(session.id, single.ticket, host, origin), handshake(session.id, single.ticket, otherHost)])
  for (const result of results) result.socket?.terminate()
  assert.deepEqual(results.map(result => result.status).sort((first, second) => first - second), [101, 401])

  const expired = await mint(session.id, owner.accessToken)
  now += 30_000
  assert.equal((await handshake(session.id, expired.ticket)).status, 401)
  now = Date.parse(owner.expiresAt) - 2_000
  assert.equal((await mint(session.id, owner.accessToken)).expiresAt, owner.expiresAt)

  const renewable = await signIn()
  const revoked = await mint(session.id, renewable.accessToken)
  const logout = await api.inject({ method: 'POST', url: '/v1/auth/logout', headers: bearer(renewable.accessToken) })
  assert.equal(logout.statusCode, 204)
  assert.equal((await handshake(session.id, revoked.ticket)).status, 401)
})

test('active stream enforces roles, forwards final text once, replays by cursor, and closes via REST', { timeout: 30_000 }, async () => {
  const owner = await signIn()
  const { session, qr } = await create(owner.accessToken, true)
  const operatorClient = new Client(session.id, (await mint(session.id, owner.accessToken)).ticket, true)
  const clients = [operatorClient]
  try {
    const ready = await operatorClient.next('session.ready')
    assert.equal(ready.payload.role, 'operator')
    assert.equal(ready.payload.maxMessageBytes, 48 * 1024)
    await operatorClient.resume(null)
    assert.equal(((await operatorClient.next('session.state')).payload.session as { status: string }).status, 'waiting')

    const first = { messageId: randomUUID(), source: 'typed', phase: 'final', locale: 'ru', text: 'Талон готов.', phraseId: null }
    operatorClient.send('operator.message', first)
    assert.equal((await operatorClient.next('error')).payload.code, 'FORBIDDEN_EVENT')
    const mobileAuth = await join(qr.payload.joinCode)
    const joined = await operatorClient.next('session.state')
    assert.equal((joined.payload.session as { status: string }).status, 'active')

    const mobile = new Client(session.id, (await mint(session.id, mobileAuth.accessToken)).ticket)
    clients.push(mobile)
    assert.equal((await mobile.next('session.ready')).payload.role, 'mobile')
    await mobile.resume(null)
    await mobile.next('session.state')
    mobile.send('operator.message', first)
    assert.equal((await mobile.next('error')).payload.code, 'FORBIDDEN_EVENT')

    const sent = operatorClient.send('operator.message', first)
    assert.deepEqual((await operatorClient.next('event.ack')).payload, { eventId: sent, status: 'accepted' })
    await operatorClient.next('operator.message')
    const delivered = await mobile.next('operator.message')
    assert.equal(delivered.payload.text, first.text)
    assert.equal(delivered.payload.locale, 'ru')
    assert.equal(delivered.payload.languageFallback, true)
    const empty = await api.inject({ url: '/v1/sessions/' + session.id + '/messages', headers: bearer(owner.accessToken) })
    assert.deepEqual(empty.json(), { items: [], nextCursor: null })
    assert.equal((await pool.query('SELECT id FROM echosign.session_message WHERE session_id = $1', [session.id])).rowCount, 0)

    operatorClient.send('operator.message', first, sent)
    assert.deepEqual((await operatorClient.next('event.ack')).payload, { eventId: sent, status: 'duplicate' })
    operatorClient.send('operator.message', { ...first, text: 'Другой текст.' }, sent)
    assert.equal((await operatorClient.next('error')).payload.code, 'CONFLICT')

    const second = { ...first, messageId: randomUUID(), source: 'stt', text: 'Окно три.' }
    operatorClient.send('operator.message', { ...second, phase: 'interim', text: 'Окно' })
    assert.equal((await operatorClient.next('operator.message')).payload.phase, 'interim')
    operatorClient.send('operator.message', second)
    await operatorClient.next('event.ack')
    await operatorClient.next('operator.message')
    const readable = await mobile.next('operator.message')
    assert.equal(readable.payload.phase, 'final')

    const reconnected = new Client(session.id, (await mint(session.id, mobileAuth.accessToken)).ticket)
    clients.push(reconnected)
    await reconnected.next('session.ready')
    assert.equal(await mobile.closed, 4003)
    await reconnected.resume(delivered.id)
    assert.deepEqual(await reconnected.next('operator.message'), readable)
    await reconnected.next('session.state')

    const localeEvent = reconnected.send('session.locale.update', { locale: 'ru' })
    assert.equal((await reconnected.next('event.ack')).payload.eventId, localeEvent)
    const localized = await operatorClient.next('session.state')
    assert.equal((localized.payload.session as { mobileLocale: string }).mobileLocale, 'ru')
    await reconnected.next('session.state')

    const closed = await api.inject({
      method: 'POST', url: '/v1/sessions/' + session.id + '/close', headers: bearer(owner.accessToken),
    })
    assert.equal(closed.statusCode, 200)
    for (const client of [operatorClient, reconnected]) {
      assert.equal(((await client.next('session.state')).payload.session as { status: string }).status, 'closed')
      assert.equal((await client.next('error')).payload.code, 'SESSION_ENDED')
      assert.equal(await client.closed, 4001)
    }
    assert.equal((await issue(session.id, owner.accessToken)).statusCode, 409)
  } finally {
    for (const client of clients) client.terminate()
  }
})

test('landmark windows, role validation, unavailable inference, and payload close codes', { timeout: 30_000 }, async () => {
  const owner = await signIn()
  const { session, qr } = await create(owner.accessToken)
  const mobileAuth = await join(qr.payload.joinCode)
  const mobile = new Client(session.id, (await mint(session.id, mobileAuth.accessToken)).ticket)
  const operatorClient = new Client(session.id, (await mint(session.id, owner.accessToken)).ticket)
  const clients = [mobile, operatorClient]
  const frames = Array.from({ length: 15 }, () => ({ left: null, right: null }))
  const window = { seq: 0, captureStartMs: 0, durationMs: 500, captureFormat: 'mediapipe_hands_v1', frames }
  try {
    for (const client of clients) {
      await client.next('session.ready')
      await client.resume(null)
      await client.next('session.state')
    }
    operatorClient.send('landmarks.window', window)
    assert.equal((await operatorClient.next('error')).payload.code, 'FORBIDDEN_EVENT')
    mobile.send('landmarks.window', { ...window, frames: frames.slice(0, 14) })
    assert.equal((await mobile.next('error')).payload.code, 'INVALID_MESSAGE')

    const empty = mobile.send('landmarks.window', window)
    assert.equal((await mobile.next('event.ack')).payload.eventId, empty)
    const result = await operatorClient.next('translation.result')
    assert.equal(result.payload.status, 'no_hands')
    assert.equal(result.payload.locale, 'ru')
    assert.equal((await mobile.next('translation.result')).payload.locale, 'ky')

    const visible = mobile.send('landmarks.window', {
      ...window, seq: 1, captureStartMs: 500,
      frames: [{ left: Array.from({ length: 21 }, () => [0.1, 0.1, 0]), right: null }, ...frames.slice(1)],
    })
    assert.equal((await mobile.next('event.ack')).payload.eventId, visible)
    assert.equal((await mobile.next('error')).payload.code, 'TEMPORARY_UNAVAILABLE')
    mobile.send('landmarks.window', { ...window, seq: 1, captureStartMs: 1000 })
    assert.equal((await mobile.next('error')).payload.code, 'CONFLICT')

    mobile.binary()
    assert.equal(await mobile.closed, 1003)
    operatorClient.oversized()
    assert.equal(await operatorClient.closed, 1009)
  } finally {
    for (const client of clients) client.terminate()
  }
})

test('inference publishes only the requested localizations and limits the room queue', { timeout: 30_000 }, async () => {
  const owner = await signIn()
  const { session, qr } = await create(owner.accessToken, true)
  const mobileAuth = await join(qr.payload.joinCode, true)
  const mobile = new Client(session.id, (await mint(session.id, mobileAuth.accessToken)).ticket, false, otherHost)
  const operator = new Client(session.id, (await mint(session.id, owner.accessToken)).ticket, true, otherHost)
  const clients = [mobile, operator]
  try {
    for (const client of clients) {
      await client.next('session.ready')
      await client.resume(null)
      await client.next('session.state')
    }
    const phraseId = 'ps_show_passport'
    operator.send('operator.message', { messageId: randomUUID(), phase: 'final', source: 'quick_phrase', text: null, locale: 'ru', phraseId })
    assert.equal((await operator.next('event.ack')).payload.status, 'accepted')
    const echo = await operator.next('operator.message')
    assert.equal(echo.payload.locale, 'ru')
    assert.equal(echo.payload.text, 'Покажите паспорт.')
    const phrase = await mobile.next('operator.message')
    assert.equal(phrase.payload.text, 'Паспортуңузду көрсөтүңүз.')
    assert.equal(phrase.payload.locale, 'ky')
    assert.equal(phrase.payload.languageFallback, false)
    assert.equal(phrase.payload.phraseId, phraseId)

    const frames = Array.from({ length: 15 }, () => ({
      left: Array.from({ length: 21 }, () => [0.1, 0.1, 0]), right: null,
    }))
    const send = (seq: number) => mobile.send('landmarks.window', {
      seq, captureStartMs: seq * 500, durationMs: 500, captureFormat: 'mediapipe_hands_v1', frames,
    })
    const first = send(0)
    assert.equal((await mobile.next('event.ack')).payload.eventId, first)
    const second = send(1)
    assert.equal((await mobile.next('event.ack')).payload.eventId, second)
    const overflow = send(2)
    const pressure = await mobile.next('error')
    assert.equal(pressure.payload.code, 'BACKPRESSURE')
    assert.equal(pressure.payload.eventId, overflow)
    assert.equal(inferenceJobs.length, 1)
    inferenceJobs[0]!.resolve({
      status: 'translated', text: 'Паспорт', translations: { ru: 'Паспорт', ky: 'Өздүк күбөлүк' },
      confidence: 0.94, glosses: ['passport'], reason: null, modelVersion: 'fixture',
    })
    const ru = await operator.next('translation.result')
    const ky = await mobile.next('translation.result')
    assert.equal(ru.payload.windowId, first)
    assert.equal(ky.payload.windowId, first)
    assert.equal(ru.payload.text, 'Паспорт')
    assert.equal(ky.payload.text, 'Өздүк күбөлүк')
    assert.equal('translations' in ky.payload, false)
    assert.equal(inferenceJobs.length, 2)
    inferenceJobs[1]!.resolve({
      status: 'uncertain', text: null, translations: null, confidence: 0.25,
      glosses: [], reason: 'low_confidence', modelVersion: 'fixture',
    })
    assert.equal((await operator.next('translation.result')).payload.windowId, second)
    assert.equal((await mobile.next('translation.result')).payload.reason, 'low_confidence')
    const url = '/v1/sessions/' + session.id + '/messages'
    const history = await api.inject({ url, headers: bearer(owner.accessToken) })
    assert.equal(history.statusCode, 200, history.body)
    assert.deepEqual(history.json().items.map((item: { text: string }) => item.text), ['Покажите паспорт.', 'Паспорт'])
    const page = await api.inject({ url: url + '?limit=1', headers: bearer(mobileAuth.accessToken) })
    assert.equal(page.json().items[0].text, phrase.payload.text)
    assert.equal(page.json().items[0].sourceText, echo.payload.text)
    const next = url + '?cursor=' + page.json().nextCursor
    assert.equal((await api.inject({ url: next, headers: bearer(owner.accessToken) })).statusCode, 400)
    const last = await api.inject({ url: next, headers: bearer(mobileAuth.accessToken) })
    assert.equal(last.json().items[0].text, ky.payload.text)
    assert.equal(last.json().items[0].sourceText, null)
    assert.equal(last.json().nextCursor, null)
    await pool.query('UPDATE echosign.session_message SET created_at = $1 WHERE session_id = $2',
      [new Date(now - 86_400_000), session.id])
    assert.deepEqual((await api.inject({ url, headers: bearer(owner.accessToken) })).json(), { items: [], nextCursor: null })
    const queue = await api.inject({ url: '/v1/analytics/uncertain-gestures', headers: bearer(owner.accessToken) })
    assert.equal(queue.statusCode, 200, queue.body)
    assert.deepEqual(queue.json().items.map((entry: { reason: string }) => entry.reason), ['low_confidence'])
  } finally {
    for (const job of inferenceJobs) job.reject(new Error('Test finished'))
    for (const client of clients) client.terminate()
  }
})

test('resume reports a gap for an expired cursor and an open socket stops after logout', { timeout: 30_000 }, async () => {
  const owner = await signIn()
  const { session, qr } = await create(owner.accessToken)
  await join(qr.payload.joinCode)
  const original = new Client(session.id, (await mint(session.id, owner.accessToken)).ticket)
  const clients = [original]
  try {
    await original.next('session.ready')
    await original.resume(null)
    await original.next('session.state')
    original.send('operator.message', {
      messageId: randomUUID(), source: 'typed', phase: 'final', locale: 'ru', text: 'Возьмите талон.', phraseId: null,
    })
    await original.next('event.ack')
    const prior = await original.next('operator.message')

    now += 60_000
    const renewed = new Client(session.id, (await mint(session.id, owner.accessToken)).ticket)
    clients.push(renewed)
    await renewed.next('session.ready')
    await renewed.resume(prior.id, 'gap')
    await renewed.next('session.state')

    const logout = await api.inject({ method: 'POST', url: '/v1/auth/logout', headers: bearer(owner.accessToken) })
    assert.equal(logout.statusCode, 204)
    assert.equal(await renewed.closed, 4002)
  } finally {
    for (const client of clients) client.terminate()
  }
})

test('different API instances relay both directions and replace only the reconnecting peer', { timeout: 30000 }, async () => {
  const owner = await signIn()
  const { session, qr } = await create(owner.accessToken)
  const guest = await join(qr.payload.joinCode)
  const id = session.id
  const staff = new Client(id, (await mint(id, owner.accessToken)).ticket, true)
  const mobile = new Client(id, (await mint(id, guest.accessToken)).ticket, false, otherHost)
  let replacement: Client | undefined
  let switched: Client | undefined
  try {
    for (const client of [staff, mobile]) {
      await client.next('session.ready')
      await client.resume(null)
      await client.next('session.state')
    }
    const text = Array.from({ length: 1000 }, (_, n) => String.fromCodePoint(0x20000 + n)).join('')
    const outgoing = { messageId: randomUUID(), source: 'typed', phase: 'final', locale: 'ru', text, phraseId: null }
    const sent = staff.send('operator.message', outgoing)
    assert.equal((await staff.next('event.ack')).payload.eventId, sent)
    await staff.next('operator.message')
    const delivered = await mobile.next('operator.message')
    assert.equal(delivered.payload.text, text)
    mobile.send('landmarks.window', {
      seq: 1, captureStartMs: 0, durationMs: 500, captureFormat: 'mediapipe_hands_v1',
      frames: Array.from({ length: 15 }, () => ({ left: null, right: null })),
    })
    await mobile.next('event.ack')
    assert.equal((await mobile.next('translation.result')).payload.locale, 'ky')
    assert.equal((await staff.next('translation.result')).payload.locale, 'ru')
    replacement = new Client(id, (await mint(id, guest.accessToken)).ticket)
    await replacement.next('session.ready')
    assert.equal(await mobile.closed, 4003)
    await replacement.resume(delivered.id)
    await replacement.next('session.state')
    staff.send('operator.message', { ...outgoing, messageId: randomUUID(), text: 'Done' })
    await staff.next('event.ack')
    assert.equal((await replacement.next('operator.message')).payload.text, 'Done')
    switched = new Client(id, (await mint(id, owner.accessToken)).ticket, true, otherHost)
    await switched.next('session.ready')
    assert.equal(await staff.closed, 4003)
    await switched.resume(null)
    await switched.next('operator.message')
    await switched.next('session.state')
    switched.send('operator.message', outgoing, sent)
    assert.equal((await switched.next('event.ack')).payload.status, 'duplicate')
    switched.send('operator.message', { ...outgoing, text: 'Changed' })
    assert.equal((await switched.next('error')).payload.code, 'CONFLICT')
  } finally {
    switched?.terminate()
    staff.terminate()
    mobile.terminate()
    replacement?.terminate()
  }
})
