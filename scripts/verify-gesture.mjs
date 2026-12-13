import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'

const protocol = 'echosign.v1'
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const statuses = ['translated', 'uncertain', 'no_hands']
const safeCodes = new Set(['TEMPORARY_UNAVAILABLE', 'BACKPRESSURE', 'INVALID_MESSAGE', 'FORBIDDEN_EVENT',
  'INVALID_SEQUENCE', 'SESSION_ENDED', 'RESUME_REQUIRED', 'QR_UNAVAILABLE'])

class CheckFailed extends Error {}
class AmbiguousResponse extends CheckFailed {}

function check(condition, message) {
  if (!condition) throw new CheckFailed(message)
}

async function readCases(path) {
  const cases = JSON.parse(await readFile(path, 'utf8'))
  check(Array.isArray(cases) && cases.length > 0 && cases.length <= 100, 'Supply 1 to 100 test windows.')
  const hand = (points) => points === null || (Array.isArray(points) && points.length === 21 &&
    points.every((point) => Array.isArray(point) && point.length === 3 &&
      point.every((n) => Number.isFinite(n) && n >= -2 && n <= 2 &&
        Math.abs(n * 10000 - Math.round(n * 10000)) <= 1e-8)))
  for (const [index, value] of cases.entries()) {
    const { frames, expected } = value ?? {}
    const name = 'Window ' + (index + 1)
    check(Array.isArray(frames) && frames.length === 15 &&
      frames.every((f) => f && Object.keys(f).length === 2 && hand(f.left) && hand(f.right)),
    name + ' must contain 15 valid landmark frames with left and right only.')
    check(statuses.includes(expected?.status), name + ' needs an expected status.')
    check(frames.every((f) => f.left === null && f.right === null) === (expected.status === 'no_hands'),
      name + ' does not match the expected hand presence.')
    if (expected.status === 'translated') {
      check([expected.gloss, expected.ru, expected.ky].every((s) => typeof s === 'string' && s.length > 0),
        name + ' needs expected gloss, ru and ky fields.')
    }
  }
  return cases
}

function apiOrigin() {
  const value = process.env.ECHOSIGN_API_BASE_URL
  check(value, 'Set ECHOSIGN_API_BASE_URL.')
  const url = new URL(value)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  check((url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) &&
    !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash,
  'Use an HTTPS API origin or an HTTP loopback origin.')
  return url
}

async function request(origin, path, expectedStatus, { token, data, idempotencyKey, get } = {}) {
  const headers = {}
  if (token) headers.Authorization = 'Bearer ' + token
  if (data !== undefined) headers['Content-Type'] = 'application/json'
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
  const response = await fetch(new URL(path, origin), {
    method: get ? 'GET' : 'POST', headers, body: data === undefined ? undefined : JSON.stringify(data),
    redirect: 'error', signal: AbortSignal.timeout(8000),
  }).catch(() => { throw new AmbiguousResponse(path + ' request failed.') })
  if (response.status !== expectedStatus) {
    await response.body?.cancel().catch(() => {})
    const Failure = idempotencyKey && [502, 504].includes(response.status) ? AmbiguousResponse : CheckFailed
    throw new Failure(path + ' returned HTTP ' + response.status + ', expected ' + expectedStatus + '.')
  }
  if (expectedStatus !== 204) {
    return response.json().catch(() => { throw new AmbiguousResponse(path + ' did not return JSON.') })
  }
}

export async function createSession(origin, token) {
  const options = {
    token,
    idempotencyKey: randomUUID(),
    data: { sector: 'public_service', operatorLocale: 'ru', historyRequested: false },
  }
  const create = async () => {
    const result = await request(origin, '/v1/sessions', 201, options)
    const id = result?.session?.id
    if (typeof id !== 'string' || !uuid.test(id)) {
      throw new AmbiguousResponse('Invalid session ID returned from create.')
    }
    return result
  }
  try {
    return await create()
  } catch (error) {
    if (!(error instanceof AmbiguousResponse)) throw error
    // The server may have committed before the response was lost.
    return await create()
  }
}

function openStream(WebSocket, origin, path, ticket, sessionId, role) {
  const url = new URL(path + '/stream', origin)
  url.protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:'
  url.searchParams.set('ticket', ticket)
  const socket = new WebSocket(url, protocol, { handshakeTimeout: 8000, followRedirects: false })
  const changes = new EventEmitter()
  const events = []
  let closeCode
  let failed = false
  socket.on('error', () => { failed = true; changes.emit('change') })
  socket.on('close', (code) => { closeCode = code; changes.emit('change') })
  socket.on('message', (message, binary) => {
    try {
      const event = JSON.parse(message.toString())
      if (binary || event?.v !== 1 || event?.sessionId !== sessionId || events.length >= 128) failed = true
      else events.push(event)
    } catch {
      failed = true
    }
    changes.emit('change')
  })

  async function poll(read, description, allowClose = false) {
    const signal = AbortSignal.timeout(10000)
    for (;;) {
      check(!failed, role + ' stream failed.')
      const result = read()
      if (result !== undefined) return result
      check(allowClose || closeCode === undefined, role + ' stream closed before ' + description + '.')
      await once(changes, 'change', { signal }).catch(() => {
        throw new CheckFailed(role + ' timed out awaiting ' + description + '.')
      })
    }
  }

  return {
    socket,
    next(type, matches = () => true, clientEventId) {
      return poll(() => {
        const correlatedError = clientEventId && events.find((e) => e.type === 'error' && e.payload?.eventId === clientEventId)
        if (correlatedError) {
          const code = correlatedError.payload.code
          throw new CheckFailed(role + ' received ' + (safeCodes.has(code) ? code : 'a protocol error') + '.')
        }
        const index = events.findIndex((e) => e.type === type && matches(e.payload))
        return index < 0 ? undefined : events.splice(index, 1)[0].payload
      }, type)
    },
    send(type, payload) {
      check(socket.readyState === WebSocket.OPEN, role + ' stream is unavailable.')
      const id = randomUUID()
      const message = JSON.stringify({ v: 1, id, type, sessionId, payload })
      check(Buffer.byteLength(message) <= 49152, 'Outgoing message exceeds the WebSocket size limit.')
      socket.send(message)
      return id
    },
    closeCode: () => poll(() => closeCode, 'session close', true),
  }
}

function verifyResult(result, expected, seq, locale, role) {
  const name = role + ' window ' + seq
  check(result?.seq === seq && result.locale === locale && result.status === expected.status,
    name + ' returned an unexpected sequence, locale, or status.')
  if (expected.status === 'no_hands') {
    check(result.text === null && result.reason === null && result.modelVersion === null &&
      result.confidence === null && Array.isArray(result.glosses) && result.glosses.length === 0,
    name + ' returned a model result for an empty window.')
    return
  }
  check(typeof result.modelVersion === 'string' && /^[a-z0-9._-]{1,64}$/i.test(result.modelVersion) &&
    Number.isFinite(result.confidence) && result.confidence >= 0 && result.confidence <= 1 &&
    Array.isArray(result.glosses) && result.glosses.length <= 16,
  name + ' returned invalid model metadata.')
  if (expected.status === 'uncertain') {
    check(result.text === null && ['low_confidence', 'out_of_scope'].includes(result.reason) &&
      (!expected.reason || result.reason === expected.reason), name + ' returned an invalid uncertain result.')
  } else {
    check(result.text === expected[locale] && result.glosses.length === 1 &&
      result.glosses[0] === expected.gloss && result.reason === null, name + ' returned an unexpected translation.')
  }
}

async function run() {
  const [fixture] = process.argv.slice(2)
  const { ECHOSIGN_EMAIL: email, ECHOSIGN_PASSWORD: password } = process.env
  check(fixture && email && password, 'Provide a fixture path and set ECHOSIGN_EMAIL and ECHOSIGN_PASSWORD.')
  const origin = apiOrigin()
  const cases = await readCases(fixture).catch((error) => {
    if (error instanceof CheckFailed) throw error
    throw new CheckFailed('Unable to read the JSON fixture.')
  })
  const WebSocket = createRequire(new URL('../apps/api/package.json', import.meta.url))('ws')
  await request(origin, '/ready', 200, { get: true })

  let token
  let path
  let sessionId
  let verified = false
  const streams = []
  try {
    const loggedIn = await request(origin, '/v1/auth/login', 200, { data: { email, password } })
    token = loggedIn.accessToken
    check(typeof token === 'string' && token.length > 0, 'Login response omitted an access token.')
    const created = await createSession(origin, token)
    sessionId = created.session.id
    path = '/v1/sessions/' + sessionId
    console.log(JSON.stringify({ sessionId }))
    const joinCode = created.qr?.payload?.joinCode
    check(typeof joinCode === 'string' && joinCode.length > 0, 'Create response omitted a QR code.')
    const join = () => ({ data: { joinCode, locale: 'ky', historyConsent: false } })
    const joined = await request(origin, '/v1/sessions/join', 200, join())
    check(joined.session?.id === sessionId && typeof joined.accessToken === 'string' && joined.accessToken.length > 0,
      'Join response did not attach the mobile participant.')
    const replay = await request(origin, '/v1/sessions/join', 410, join())
    check(replay.error?.code === 'QR_UNAVAILABLE', 'Unexpected error when reusing the QR code.')

    const connect = async (role, accessToken) => {
      const { ticket } = await request(origin, path + '/stream-ticket', 200, { token: accessToken })
      check(typeof ticket === 'string' && ticket.length > 0, role + ' response omitted the WebSocket ticket.')
      const stream = openStream(WebSocket, origin, path, ticket, sessionId, role)
      streams.push(stream)
      const ready = await stream.next('session.ready')
      check(ready?.role === role && stream.socket.protocol === protocol, 'Unexpected ' + role + ' stream protocol or role.')
      stream.send('session.resume', { afterEventId: null })
      check((await stream.next('session.resume.result'))?.status === 'ok', role + ' stream could not resume.')
      const { session } = await stream.next('session.state')
      check(session?.id === sessionId && session?.status === 'active' && session.operatorLocale === 'ru' &&
        session.mobileLocale === 'ky' && session.historyEnabled === false, role + ' did not receive the expected session state.')
      return stream
    }
    const operator = await connect('operator', token)
    const mobile = await connect('mobile', joined.accessToken)
    const captureOrigin = performance.now()
    for (const [index, { frames, expected }] of cases.entries()) {
      if (index) await delay(500)
      const started = performance.now()
      const seq = index + 1
      const id = mobile.send('landmarks.window', {
        seq, captureStartMs: Math.floor(started - captureOrigin), durationMs: 500,
        captureFormat: 'mediapipe_hands_v1', frames,
      })
      const ack = await mobile.next('event.ack', (p) => p?.eventId === id, id)
      check(ack?.status === 'accepted', 'Window ' + seq + ' was not accepted.')
      const matches = (p) => p?.windowId === id
      const [ru, ky] = await Promise.all([
        operator.next('translation.result', matches, id), mobile.next('translation.result', matches, id),
      ])
      verifyResult(ru, expected, seq, 'ru', 'operator')
      verifyResult(ky, expected, seq, 'ky', 'mobile')
      check(ru.modelVersion === ky.modelVersion && ru.confidence === ky.confidence && ru.reason === ky.reason,
        'Both participants must receive the same model result metadata.')
      console.log(JSON.stringify({ seq, status: expected.status, modelVersion: ru.modelVersion,
        latencyMs: Math.round(performance.now() - started) }))
    }
    const closed = await request(origin, path + '/close', 200, { token })
    check(closed?.id === sessionId && closed.status === 'closed', 'Close response did not confirm the session had ended.')
    path = undefined
    await Promise.all(streams.map(async (stream) => {
      const { session } = await stream.next('session.state')
      check(session?.id === sessionId && session.status === 'closed' && await stream.closeCode() === 4001,
        'WebSocket did not announce a closed session.')
    }))
    verified = true
  } finally {
    streams.forEach(({ socket }) => socket.terminate())
    let cleanupFailed = false
    const clean = (endpoint, expected) => request(origin, endpoint, expected, { token }).catch(() => {
      cleanupFailed = true
      console.error(endpoint + ' cleanup failed.')
    })
    if (token && path) await clean(path + '/close', 200)
    if (token) await clean('/v1/auth/logout', 204)
    if (verified && cleanupFailed) throw new CheckFailed('The checks passed, but test cleanup failed.')
  }
  console.log(JSON.stringify({ windows: cases.length, qrReuseRejected: true, sessionClosed: true, loggedOut: true }))
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  try {
    await run()
  } catch (error) {
    console.error(error instanceof CheckFailed ? error.message : 'Gesture smoke failed unexpectedly.')
    process.exitCode = 1
  }
}
