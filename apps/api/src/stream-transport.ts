import { randomBytes, randomUUID } from 'node:crypto'
import { STATUS_CODES, type IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import WebSocket, { WebSocketServer } from 'ws'
import { ApiError, uuid } from './contract.ts'

export const STREAM_PROTOCOL = 'echosign.v1'
export const STREAM_MAX_MESSAGE_BYTES = 48 * 1024
export const STREAM_HEARTBEAT_INTERVAL_MS = 20_000

const PONG_TIMEOUT_MS = 10_000
const UPGRADE_LIMIT = 60
const UPGRADE_WINDOW_MS = 60_000
const MAX_TRACKED_ADDRESSES = 4_096
const MAX_PENDING_UPGRADES = 128
const STREAM_PATH = /^\/v1\/sessions\/([^/?]+)\/stream$/
const TICKET_QUERY = /^ticket=([A-Za-z0-9_-]{43})$/

type Options<T> = {
  allowedOrigins: readonly string[]
  redeem: (ticket: string, sessionId: string) => Promise<T>
  open: (socket: WebSocket, access: T) => void
}

function sendUpgradeError(socket: Duplex, failure: ApiError, retryAfter = 60): void {
  if (socket.destroyed || !socket.writable) return
  const requestId = randomUUID()
  const body = JSON.stringify({ error: { code: failure.code, message: failure.message, requestId } })
  const headers = [
    `HTTP/1.1 ${failure.status} ${STATUS_CODES[failure.status]}`,
    'Connection: close',
    'Cache-Control: no-store',
    'Content-Type: application/json; charset=utf-8',
    `Content-Length: ${Buffer.byteLength(body)}`,
    `X-Request-Id: ${requestId}`,
  ]
  if (failure.status === 429) headers.push(`Retry-After: ${retryAfter}`)
  socket.once('finish', () => socket.destroy())
  socket.end(`${headers.join('\r\n')}\r\n\r\n${body}`)
}

function setUpSocket(socket: WebSocket): void {
  let challenge: Buffer | undefined
  let pongTimeout: NodeJS.Timeout | undefined
  const heartbeat = setInterval(() => {
    if (socket.readyState !== WebSocket.OPEN) return
    challenge = randomBytes(8)
    pongTimeout = setTimeout(() => socket.terminate(), PONG_TIMEOUT_MS)
    socket.ping(challenge, false, error => {
      if (error) socket.terminate()
    })
  }, STREAM_HEARTBEAT_INTERVAL_MS)
  heartbeat.unref()

  socket.on('pong', payload => {
    if (!challenge?.equals(payload)) return
    clearTimeout(pongTimeout)
    challenge = undefined
  })
  socket.on('error', () => {
    // ws already sends the appropriate protocol close for invalid frames.
  })
  socket.on('message', (_data, isBinary) => {
    if (isBinary) socket.close(1003)
  })
  socket.once('close', () => {
    clearInterval(heartbeat)
    clearTimeout(pongTimeout)
  })
}

export function installStreamTransport<T>(app: FastifyInstance, { allowedOrigins, redeem, open }: Options<T>): void {
  const server = new WebSocketServer({
    noServer: true,
    clientTracking: true,
    maxPayload: STREAM_MAX_MESSAGE_BYTES,
    perMessageDeflate: false,
    handleProtocols: protocols => protocols.has(STREAM_PROTOCOL) ? STREAM_PROTOCOL : false,
  })
  server.on('wsClientError', (_error, socket) => sendUpgradeError(socket, new ApiError('INVALID_REQUEST')))
  const attempts = new Map<string, { until: number; count: number }>()
  const pending = new Set<Duplex>()
  let closing = false

  const prune = setInterval(() => {
    const now = Date.now()
    for (const [address, entry] of attempts) {
      if (entry.until <= now) attempts.delete(address)
    }
  }, UPGRADE_WINDOW_MS)
  prune.unref()

  async function upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const onError = () => socket.destroy()
    socket.once('error', onError)

    try {
      const [path, query, suffix] = (request.url ?? '').split('?', 3)
      const match = path && STREAM_PATH.exec(path)
      if (!match) throw new ApiError('NOT_FOUND')

      const session = uuid.safeParse(match[1])
      if (!session.success || request.method !== 'GET') throw new ApiError('INVALID_REQUEST')
      if (closing) throw new ApiError('SERVICE_UNAVAILABLE')

      const now = Date.now()
      const address = request.socket.remoteAddress ?? 'unknown'
      let entry = attempts.get(address)
      if (!entry || entry.until <= now) {
        if (!entry && attempts.size >= MAX_TRACKED_ADDRESSES) throw new ApiError('RATE_LIMITED')
        entry = { until: now + UPGRADE_WINDOW_MS, count: 0 }
        attempts.set(address, entry)
      }
      if (entry.count >= UPGRADE_LIMIT || pending.size >= MAX_PENDING_UPGRADES) {
        sendUpgradeError(socket, new ApiError('RATE_LIMITED'), Math.max(1, Math.ceil((entry.until - now) / 1_000)))
        return
      }
      entry.count++

      const { origin, 'sec-fetch-site': browserSite, 'sec-websocket-protocol': protocols } = request.headers
      if (origin === undefined ? browserSite !== undefined : !allowedOrigins.includes(origin)) {
        throw new ApiError('FORBIDDEN')
      }
      if (!protocols?.split(',').some(protocol => protocol.trim() === STREAM_PROTOCOL)) {
        throw new ApiError('INVALID_REQUEST')
      }
      const ticket = suffix === undefined && TICKET_QUERY.exec(query ?? '')?.[1]
      if (!ticket) throw new ApiError('UNAUTHENTICATED')

      pending.add(socket)
      const access = await redeem(ticket, session.data)
      if (closing || socket.destroyed || !socket.writable) return
      server.handleUpgrade(request, socket, head, webSocket => {
        socket.removeListener('error', onError)
        setUpSocket(webSocket)
        try {
          open(webSocket, access)
        } catch {
          webSocket.close(1011)
        }
      })
    } catch (error) {
      sendUpgradeError(socket, error instanceof ApiError ? error : new ApiError('INTERNAL_ERROR'))
    } finally {
      pending.delete(socket)
    }
  }

  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    void upgrade(request, socket, head)
  }
  app.server.on('upgrade', onUpgrade)
  app.addHook('preClose', async () => {
    closing = true
    clearInterval(prune)
    app.server.off('upgrade', onUpgrade)
    for (const socket of pending) socket.destroy()
    for (const socket of server.clients) socket.terminate()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
}
