import { randomUUID } from 'node:crypto'
import type WebSocket from 'ws'
import { ApiError, type Clock, type Locale, type Sector } from './contract.ts'
import type { Inference, InferenceResult } from './inference.ts'
import type { RecordDelivery } from './history.ts'
import { findPhraseCard, findReply } from './phrase-cards.ts'
import type { SessionView } from './sessions.ts'
import type { Delivery, StreamRelay } from './stream-relay.ts'
import type { StreamGrant, StreamTickets } from './stream-tickets.ts'
import { parseStreamMessage, streamMessageDigest, type ClientStreamMessage } from './stream-messages.ts'
import { STREAM_HEARTBEAT_INTERVAL_MS, STREAM_MAX_MESSAGE_BYTES } from './stream-transport.ts'

const maxActiveInference = 16
const roles = ['operator', 'mobile'] as const
type Role = typeof roles[number]
type ServerEnvelope = { v: 1; type: string; id: string; sessionId: string; payload: object }
type ReplayEntry = { event: ServerEnvelope; time: number }
type Peer = { socket: WebSocket; grant: StreamGrant; resumed: boolean; invalid: number; pending: number; expiry?: NodeJS.Timeout }
type InferenceJob = {
  peer: Peer
  incoming: Extract<ClientStreamMessage, { type: 'landmarks.window' }>
  locales: Record<Role, Locale>
}
type RecordInference = (
  tenantId: string, sector: Sector, locale: Locale, result: InferenceResult, elapsedMs: number,
) => Promise<void>

type Ledger = {
  seen: Map<string, string>
  finals: Map<string, string>
  replay: ReplayEntry[]
  lastInterimAt: number
  lastWindow?: { seq: number; start: number }
  windowTokens: number
  windowRefillAt: number
}

type Room = {
  session: SessionView
  claims: Partial<Record<Role, string>>
  peers: Partial<Record<Role, Peer>>
  ledgers: Record<Role, Ledger>
  tail: Promise<void>
  polling: boolean
  inferenceAbort?: AbortController
  waitingInference?: InferenceJob
}

const errors = {
  INVALID_MESSAGE: 'Invalid stream message.',
  FORBIDDEN_EVENT: 'This event is unavailable for the participant or current session state.',
  CONFLICT: 'This event conflicts with previously accepted stream data.',
  BACKPRESSURE: 'The stream is receiving too many events.',
  TEMPORARY_UNAVAILABLE: 'This stream operation is temporarily unavailable.',
  SESSION_ENDED: 'The session has ended.',
}

function ledger(now: number): Ledger {
  return {
    seen: new Map(),
    finals: new Map(),
    replay: [],
    lastInterimAt: -Infinity,
    windowTokens: 4,
    windowRefillAt: now,
  }
}

function event(sessionId: string, type: string, payload: object): ServerEnvelope {
  return { v: 1, type, id: randomUUID(), sessionId, payload }
}

function write(peer: Peer, message: ServerEnvelope) {
  const { socket } = peer
  if (socket.readyState !== socket.OPEN) return
  if (socket.bufferedAmount > 512 * 1024) {
    socket.terminate()
    return
  }
  socket.send(JSON.stringify(message))
}

function send(peer: Peer, type: string, payload: object) {
  write(peer, event(peer.grant.session.id, type, payload))
}

function fail(peer: Peer, code: keyof typeof errors, id: string | null = null) {
  send(peer, 'error', {
    code,
    message: errors[code],
    eventId: id,
    retryable: code === 'BACKPRESSURE' || code === 'TEMPORARY_UNAVAILABLE',
  })
}

function ack(peer: Peer, eventId: string, status: 'accepted' | 'duplicate' = 'accepted') {
  send(peer, 'event.ack', { eventId, status })
}

function prune(ledger: Ledger, now: number) {
  while (ledger.replay.length > 128 || (ledger.replay[0] && now - ledger.replay[0].time >= 60_000)) {
    ledger.replay.shift()
  }
}

export class SessionStreams {
  private readonly rooms = new Map<string, Room>()
  private readonly timer: NodeJS.Timeout
  private readonly tickets: StreamTickets
  private readonly clock: Clock
  private readonly inference?: Inference
  private readonly recordInference?: RecordInference
  private readonly recordDelivery?: RecordDelivery
  private readonly relay?: StreamRelay
  private activeInference = 0

  constructor(
    tickets: StreamTickets, clock: Clock,
    inference?: Inference, recordInference?: RecordInference, recordDelivery?: RecordDelivery,
    relay?: StreamRelay,
  ) {
    this.tickets = tickets
    this.clock = clock
    this.inference = inference
    this.recordInference = recordInference
    this.recordDelivery = recordDelivery
    this.relay = relay
    if (relay) {
      relay.interrupted = () => {
        for (const room of this.rooms.values()) {
          for (const peer of Object.values(room.peers)) peer.socket.close(1012)
        }
      }
      relay.receive = packet => {
        const room = this.rooms.get(packet.sessionId)
        if (!room) return
        if (packet.kind === 'claim') {
          room.claims[packet.role] = packet.claim
          room.peers[packet.role]?.socket.close(4003)
          return
        }
        this.queue(room, async () => {
          if (packet.final) {
            const { id, messageId, fingerprint } = packet.final
            room.ledgers.operator.seen.set(id, fingerprint)
            room.ledgers.operator.finals.set(messageId, fingerprint)
          }
          for (const delivery of packet.deliveries) {
            const peer = room.peers[delivery.role]
            if (peer?.resumed && peer.socket.readyState === peer.socket.OPEN) {
              try {
                const session = await this.inspect(peer)
                if (!session) continue
                this.apply(room, session)
                if (session.endedAt) return
              } catch {
                peer.socket.close(1012)
                continue
              }
            }
            this.deliver(room, delivery)
          }
        })
      }
    }
    this.timer = setInterval(() => this.poll(), 2_000).unref()
  }

  open(socket: WebSocket, grant: StreamGrant) {
    const id = grant.session.id
    let room = this.rooms.get(id)
    if (!room) {
      room = {
        session: grant.session, claims: {}, peers: {}, tail: Promise.resolve(), polling: false,
        ledgers: { operator: ledger(this.clock()), mobile: ledger(this.clock()) },
      }
      this.rooms.set(id, room)
    }
    const stream = room
    const peer: Peer = { socket, grant, resumed: false, invalid: 0, pending: 0 }

    this.queue(stream, async () => {
      if (socket.readyState !== socket.OPEN) return
      const session = await this.inspect(peer)
      if (!session) return
      this.apply(stream, session)
      if (session.endedAt) {
        fail(peer, 'SESSION_ENDED')
        socket.close(4001)
        return
      }
      if (socket.readyState !== socket.OPEN) return
      if (this.relay) {
        const claim = randomUUID()
        socket.once('close', () => this.relay?.release())
        try {
          await this.relay.acquire()
          if (socket.readyState !== socket.OPEN) return
          await this.relay.send({ kind: 'claim', sessionId: id, role: grant.role, claim })
        } catch {
          socket.close(1012)
          return
        }
        if (stream.claims[grant.role] !== claim) return socket.close(4003)
        if (socket.readyState !== socket.OPEN) return
      }
      stream.peers[grant.role]?.socket.close(4003)
      stream.peers[grant.role] = peer
      if (grant.bearerExpiresAt < Date.parse(session.expiresAt)) {
        peer.expiry = setTimeout(() => socket.close(4002), Math.max(0, grant.bearerExpiresAt - this.clock())).unref()
      }
      send(peer, 'session.ready', {
        role: grant.role, session,
        heartbeatIntervalMs: STREAM_HEARTBEAT_INTERVAL_MS, maxMessageBytes: STREAM_MAX_MESSAGE_BYTES,
      })
    }, peer)

    socket.on('message', (data, binary) => {
      if (binary) return
      if (peer.pending >= 16) {
        socket.close(1008)
        return
      }
      peer.pending++
      this.queue(stream, async () => {
        try {
          if (stream.peers[grant.role] === peer && socket.readyState === socket.OPEN) {
            await this.receive(stream, peer, data.toString())
          }
        } finally {
          peer.pending--
        }
      }, peer)
    })
    socket.once('close', () => {
      clearTimeout(peer.expiry)
      if (stream.peers[grant.role] === peer) delete stream.peers[grant.role]
    })
  }

  changed(session: SessionView) {
    const room = this.rooms.get(session.id)
    if (room) this.queue(room, () => {
      if (session.endedAt || room.session.status === 'waiting') this.apply(room, session)
    })
  }

  stop() {
    clearInterval(this.timer)
    this.relay?.stop()
    for (const room of this.rooms.values()) room.inferenceAbort?.abort()
    this.rooms.clear()
  }

  private queue(room: Room, work: () => Promise<void> | void, peer?: Peer) {
    room.tail = room.tail.then(() => {
      if (this.rooms.get(room.session.id) === room) return work()
    }).catch(() => {
      if (peer && !peer.resumed) peer.socket.close(1012)
      else if (peer) fail(peer, 'TEMPORARY_UNAVAILABLE')
    })
    return room.tail
  }

  private async inspect(peer: Peer) {
    try {
      return await this.tickets.inspect(peer.grant)
    } catch (error) {
      if (error instanceof ApiError && (error.code === 'UNAUTHENTICATED' || error.code === 'NOT_FOUND')) {
        peer.socket.close(error.code === 'UNAUTHENTICATED' ? 4002 : 1008)
        return
      }
      throw error
    }
  }

  private poll() {
    const now = this.clock()
    for (const room of this.rooms.values()) {
      if (room.polling) continue
      room.polling = true
      this.queue(room, async () => {
        try {
          for (const role of roles) prune(room.ledgers[role], now)
          if (Date.parse(room.session.expiresAt) <= now) {
            this.apply(room, { ...room.session, status: 'expired', endedAt: room.session.expiresAt })
            return
          }
          for (const role of roles) {
            const peer = room.peers[role]
            if (!peer || peer.socket.readyState !== peer.socket.OPEN) continue
            try {
              const session = await this.inspect(peer)
              if (session) this.apply(room, session)
              if (session?.endedAt) break
            } catch {
              // A transient database outage keeps the socket connected but blocks application data.
            }
          }
        } finally {
          room.polling = false
        }
      })
    }
  }

  private apply(room: Room, session: SessionView) {
    if (this.rooms.get(session.id) !== room) return
    const current = room.session
    room.session = session
    if (session.status !== current.status || session.operatorLocale !== current.operatorLocale ||
        session.mobileLocale !== current.mobileLocale || session.historyEnabled !== current.historyEnabled) {
      for (const peer of Object.values(room.peers)) {
        if (peer.resumed) send(peer, 'session.state', { session })
      }
    }
    if (!session.endedAt) return
    room.waitingInference = undefined
    room.inferenceAbort?.abort()
    for (const peer of Object.values(room.peers)) {
      fail(peer, 'SESSION_ENDED')
      peer.socket.close(4001)
    }
    this.rooms.delete(session.id)
  }

  private async receive(room: Room, peer: Peer, text: string) {
    const incoming = parseStreamMessage(text)
    if (!incoming || incoming.sessionId !== room.session.id) {
      fail(peer, 'INVALID_MESSAGE', incoming?.id)
      if (++peer.invalid >= 3 || incoming?.sessionId !== undefined) peer.socket.close(1008)
      return
    }
    const session = await this.inspect(peer)
    if (!session) return
    this.apply(room, session)
    if (session.endedAt || peer.socket.readyState !== peer.socket.OPEN) return

    if (!peer.resumed && incoming.type === 'session.resume') {
      this.resume(room, peer, incoming.payload.afterEventId)
      return
    }
    if (!peer.resumed || incoming.type === 'session.resume' ||
        (session.status !== 'active' && incoming.type !== 'event.ack' && incoming.type !== 'session.locale.update') ||
        (incoming.type === 'operator.message' && peer.grant.role !== 'operator') ||
        (incoming.type === 'landmarks.window' && peer.grant.role !== 'mobile')) {
      fail(peer, 'FORBIDDEN_EVENT', incoming.id)
      return
    }

    const received = room.ledgers[peer.grant.role]
    const fingerprint = streamMessageDigest(incoming)
    const previous = received.seen.get(incoming.id)
    if (previous !== undefined) {
      if (previous !== fingerprint) fail(peer, 'CONFLICT', incoming.id)
      else if (incoming.type !== 'event.ack' &&
               !(incoming.type === 'operator.message' && incoming.payload.phase === 'interim')) {
        ack(peer, incoming.id, 'duplicate')
      }
      return
    }
    if (received.seen.size >= 16_000) {
      fail(peer, 'BACKPRESSURE', incoming.id)
      return
    }

    if (incoming.type === 'operator.message' || incoming.type === 'landmarks.window') {
      const recipient = room.peers[peer.grant.role === 'operator' ? 'mobile' : 'operator']
      if (recipient?.resumed && recipient.socket.readyState === recipient.socket.OPEN) {
        const state = await this.inspect(recipient)
        if (state) this.apply(room, state)
        if (state?.endedAt || peer.socket.readyState !== peer.socket.OPEN) return
      }
    }

    if (incoming.type === 'session.locale.update') {
      const updated = await this.tickets.updateLocale(peer.grant, incoming.payload.locale)
      received.seen.set(incoming.id, fingerprint)
      ack(peer, incoming.id)
      this.apply(room, updated)
    } else if (incoming.type === 'operator.message') {
      if (await this.operatorMessage(room, peer, received, incoming, fingerprint)) {
        received.seen.set(incoming.id, fingerprint)
      }
    } else if (incoming.type === 'landmarks.window') {
      if (await this.landmarks(room, peer, received, incoming)) received.seen.set(incoming.id, fingerprint)
    } else {
      received.seen.set(incoming.id, fingerprint)
    }
  }

  private resume(room: Room, peer: Peer, anchor: string | null) {
    const tail = room.ledgers[peer.grant.role]
    prune(tail, this.clock())
    const index = anchor === null ? -1 : tail.replay.findIndex(entry => entry.event.id === anchor)
    send(peer, 'session.resume.result', { status: anchor !== null && index === -1 ? 'gap' : 'ok' })
    for (const message of tail.replay.slice(index + 1)) write(peer, message.event)
    send(peer, 'session.state', { session: room.session })
    peer.resumed = true
  }

  private deliver(room: Room, { event: message, role, replayable }: Delivery) {
    if (replayable) {
      const now = this.clock()
      const tail = room.ledgers[role]
      tail.replay.push({ event: message, time: now })
      prune(tail, now)
    }
    const target = room.peers[role]
    if (target?.resumed) write(target, message)
  }

  private async operatorMessage(
    room: Room, peer: Peer, received: Ledger,
    incoming: Extract<ClientStreamMessage, { type: 'operator.message' }>, fingerprint: string,
  ) {
    const { messageId, phase, locale, source, text, phraseId } = incoming.payload
    const final = received.finals.get(messageId)
    if (final !== undefined) {
      if (phase === 'interim') return true
      if (final !== fingerprint) fail(peer, 'CONFLICT', incoming.id)
      else ack(peer, incoming.id, 'duplicate')
      return final === fingerprint
    }
    if (locale !== room.session.operatorLocale) {
      fail(peer, 'INVALID_MESSAGE', incoming.id)
      return false
    }
    const phrase = phraseId ? findReply(phraseId, room.session.sector) ?? findPhraseCard(phraseId, room.session.sector) : undefined
    const sourceText = phrase ? phrase[locale] : text
    if (sourceText === null) {
      fail(peer, 'INVALID_MESSAGE', incoming.id)
      return false
    }

    if (phase === 'final') {
      if (room.session.historyEnabled) {
        const mobileLocale = phrase ? room.session.mobileLocale ?? locale : locale
        await this.recordDelivery?.(room.session.id, {
          source, operatorLocale: locale, mobileLocale,
          operatorText: sourceText, mobileText: phrase ? phrase[mobileLocale] : sourceText,
        })
      }
    } else {
      const now = this.clock()
      if (now - received.lastInterimAt < 250) return false
      received.lastInterimAt = now
    }

    const deliveries: Delivery[] = []
    for (const role of roles) {
      const targetLocale = (role === 'operator' ? room.session.operatorLocale : room.session.mobileLocale) ?? locale
      if (phase === 'interim' && targetLocale !== locale) continue
      const message = event(room.session.id, 'operator.message', {
        messageId, phase, source, phraseId, locale: phrase ? targetLocale : locale,
        text: phrase ? phrase[targetLocale] : sourceText, sourceLocale: locale, sourceText,
        languageFallback: !phrase && targetLocale !== locale,
      })
      deliveries.push({ role, event: message, replayable: phase === 'final' })
    }
    await this.relay?.send({
      kind: 'events', sessionId: room.session.id, deliveries,
      final: phase === 'final' ? { id: incoming.id, messageId, fingerprint } : undefined,
    })
    if (phase === 'final') {
      received.finals.set(messageId, fingerprint)
      ack(peer, incoming.id)
    }
    for (const delivery of deliveries) this.deliver(room, delivery)
    return true
  }

  private async landmarks(
    room: Room, peer: Peer, received: Ledger, incoming: Extract<ClientStreamMessage, { type: 'landmarks.window' }>,
  ) {
    const { seq, captureStartMs, frames } = incoming.payload
    const last = received.lastWindow
    if (last && (seq <= last.seq || captureStartMs <= last.start)) {
      fail(peer, 'CONFLICT', incoming.id)
      return false
    }
    const now = this.clock()
    received.windowTokens = Math.min(4, received.windowTokens + (now - received.windowRefillAt) / 500)
    received.windowRefillAt = now
    const hasHands = frames.some(frame => frame.left !== null || frame.right !== null)
    if (received.windowTokens < 1 || (hasHands && this.inference && (
      room.waitingInference || (!room.inferenceAbort && this.activeInference >= maxActiveInference)
    ))) {
      fail(peer, 'BACKPRESSURE', incoming.id)
      return false
    }
    received.windowTokens--
    received.lastWindow = { seq, start: captureStartMs }
    ack(peer, incoming.id)

    const operator = room.session.operatorLocale
    const job = { peer, incoming, locales: { operator, mobile: room.session.mobileLocale ?? operator } }
    if (!hasHands) {
      await this.translation(room, job, {
        status: 'no_hands', text: null, translations: null, glosses: [], confidence: null, reason: null, modelVersion: null,
      })
    } else if (!this.inference) {
      fail(peer, 'TEMPORARY_UNAVAILABLE', incoming.id)
    } else if (room.inferenceAbort) {
      room.waitingInference = job
    } else {
      this.runInference(room, job, this.inference)
    }
    return true
  }

  private async translation(room: Room, job: InferenceJob, result: InferenceResult) {
    const deliveries = roles.map(role => {
      const locale = job.locales[role]
      const message = event(room.session.id, 'translation.result', {
        windowId: job.incoming.id, seq: job.incoming.payload.seq, status: result.status, locale,
        text: result.translations?.[locale] ?? null, glosses: result.glosses,
        confidence: result.confidence, reason: result.reason, modelVersion: result.modelVersion,
      })
      return { role, event: message, replayable: result.status === 'translated' }
    })
    await this.relay?.send({ kind: 'events', sessionId: room.session.id, deliveries })
    for (const delivery of deliveries) this.deliver(room, delivery)
  }

  private runInference(room: Room, job: InferenceJob, inference: Inference) {
    const abort = new AbortController()
    room.inferenceAbort = abort
    this.activeInference++
    const { sector } = room.session
    const { incoming, locales, peer } = job
    const started = performance.now()
    const process = async () => {
      let result: InferenceResult | undefined
      try {
        result = await inference({ sector, locale: locales.operator, frames: incoming.payload.frames }, abort.signal)
        if (abort.signal.aborted) return
        const latency = Math.round(performance.now() - started)
        await this.recordInference?.(peer.grant.principal.tenantId, sector, locales.operator, result, latency)
      } catch {
        // The stream can still deliver a validated result when metrics storage is unavailable.
      } finally {
        try {
          if (!abort.signal.aborted) await this.queue(room, async () => {
            try {
              for (const candidate of Object.values(room.peers)) {
                if (!candidate.resumed || candidate.socket.readyState !== candidate.socket.OPEN) continue
                const session = await this.inspect(candidate)
                if (session) this.apply(room, session)
                if (abort.signal.aborted) return
              }
              if (room.session.historyEnabled && result?.status === 'translated') {
                await this.recordDelivery?.(room.session.id, {
                  source: 'sign', operatorLocale: locales.operator, mobileLocale: locales.mobile,
                  operatorText: result.translations[locales.operator], mobileText: result.translations[locales.mobile],
                })
                if (abort.signal.aborted) return
              }
              if (result) await this.translation(room, job, result)
              else fail(peer, 'TEMPORARY_UNAVAILABLE', incoming.id)
            } catch {
              fail(peer, 'TEMPORARY_UNAVAILABLE', incoming.id)
            }
          }, peer)
        } finally {
          this.activeInference--
          room.inferenceAbort = undefined
          const waiting = room.waitingInference
          room.waitingInference = undefined
          if (waiting && !abort.signal.aborted && waiting.peer.socket.readyState === waiting.peer.socket.OPEN) {
            this.runInference(room, waiting, inference)
          }
        }
      }
    }
    void process()
  }
}
