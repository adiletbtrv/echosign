import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createSession } from './verify-gesture.mjs'

const origin = new URL('https://example.test')

for (const [name, firstResponse] of [
  ['lost response', () => { throw new Error('disconnected') }],
  ['broken JSON', () => new Response('{', { status: 201 })],
  ['missing session ID', () => Response.json({}, { status: 201 })],
  ['bad gateway', () => new Response('', { status: 502 })],
  ['gateway timeout', () => new Response('', { status: 504 })],
]) {
  test('reuse the creation key after ' + name, async (t) => {
    const id = randomUUID()
    const requests = []
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      requests.push({ url: url.href, key: options.headers['Idempotency-Key'], body: options.body })
      if (requests.length === 1) return firstResponse()
      return Response.json({ session: { id } }, { status: 201 })
    })
    assert.equal((await createSession(origin, 'fixture')).session.id, id)
    assert.equal(requests.length, 2)
    assert.ok(requests[0].key)
    assert.deepEqual(requests[0], requests[1])
  })
}

for (const [status, calls] of [[409, 1], [429, 1], [504, 2]]) {
  test('bound attempts for HTTP ' + status, async (t) => {
    const mock = t.mock.method(globalThis, 'fetch', async () => new Response('', { status }))
    await assert.rejects(createSession(origin, 'fixture'), new RegExp('HTTP ' + status))
    assert.equal(mock.mock.callCount(), calls)
  })
}

test('direct CLI invocation cannot silently pass without a fixture', () => {
  const script = fileURLToPath(new URL('./verify-gesture.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [script], { encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Provide a fixture path/)
})
