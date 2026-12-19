import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { Client, type Pool } from 'pg'

const channel = 'echosign_stream_v1'
type Role = 'mobile' | 'operator'
export type Delivery = {
  role: Role
  event: { v: 1; type: string; id: string; sessionId: string; payload: object }
  replayable: boolean
}
type Packet = { sessionId: string } & (
  | { kind: 'claim'; role: Role; claim: string }
  | { kind: 'events'; deliveries: Delivery[]; final?: { id: string; messageId: string; fingerprint: string } }
)
type Notification = { id: string; time: number; source: string; packet: Packet }

// Notifications are visible to other database users. Only authenticated, short-lived
// ciphertext leaves the process. Never pass a grant, ticket or landmark window here.
export class StreamRelay {
  private readonly key: Buffer
  private readonly source = randomUUID()
  private readonly recent = new Map<string, number>()
  private readonly pool: Pool
  private client?: Client
  private ready?: Promise<void>
  private users = 0
  private readonly pending = new Map<string, () => void>()
  receive?: (packet: Packet) => void
  interrupted?: () => void

  constructor(pool: Pool, secret: Buffer) {
    this.pool = pool
    this.key = createHmac('sha256', secret).update(channel).digest()
  }

  acquire() {
    this.users++
    if (!this.ready) {
      const client = new Client({ ...this.pool.options, query_timeout: 5000, keepAlive: true })
      this.client = client
      const lost = () => {
        if (this.client !== client) return
        this.stop()
        this.interrupted?.()
      }
      client.on('error', lost)
      client.on('end', lost)
      client.on('notification', ({ channel: name, payload }) => {
        if (this.client === client && name === channel && payload) this.read(payload)
      })
      this.ready = client.connect().then(async () => {
        await client.query('LISTEN ' + channel)
      }).catch(error => { lost(); throw error })
    }
    return this.ready
  }

  release() {
    if (--this.users === 0) this.stop()
  }

  stop() {
    const client = this.client
    this.client = undefined
    this.ready = undefined
    void client?.end().catch(() => {})
  }

  async send(packet: Packet) {
    const client = this.client
    if (!client) throw new Error('Stream relay unavailable')
    const id = randomUUID()
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce)
    const body = JSON.stringify({ id, time: Date.now(), source: this.source, packet })
    const encrypted = cipher.update(deflateRawSync(body))
    const payload = Buffer.concat([nonce, encrypted, cipher.final(), cipher.getAuthTag()]).toString('base64')
    if (payload.length >= 8000) throw new Error('Stream relay payload too large')

    // Wait for the LISTEN connection to see its own claim in PostgreSQL commit order.
    let timeout: NodeJS.Timeout | undefined
    const echo = packet.kind === 'claim' ? new Promise<void>((resolve, reject) => {
      this.pending.set(id, resolve)
      timeout = setTimeout(() => reject(new Error('Stream relay timeout')), 5000).unref()
    }) : undefined
    try {
      await Promise.all([
        client.query('SELECT pg_notify($1, $2)', [channel, payload]),
        echo,
      ])
    } finally {
      clearTimeout(timeout)
      this.pending.delete(id)
    }
  }

  private read(payload: string) {
    let message: Notification
    try {
      const data = Buffer.from(payload, 'base64')
      const decipher = createDecipheriv('aes-256-gcm', this.key, data.subarray(0, 12))
      decipher.setAuthTag(data.subarray(-16))
      const bytes = Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()])
      message = JSON.parse(inflateRawSync(bytes, { maxOutputLength: 65536 }).toString()) as Notification
    } catch {
      return
    }
    const now = Date.now()
    for (const [id, deadline] of this.recent) {
      if (deadline > now) break
      this.recent.delete(id)
    }
    if (Math.abs(now - message.time) > 15_000 || this.recent.has(message.id)) return
    this.recent.set(message.id, now + 30_000)
    if (message.source !== this.source || message.packet.kind === 'claim') this.receive?.(message.packet)
    this.pending.get(message.id)?.()
  }
}
