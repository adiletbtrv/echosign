import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Pool } from 'pg'
import { buildApp } from '../src/app.ts'
import { parseDatabaseSsl, parseTrustProxy } from '../src/runtime-config.ts'

test('proxy trust defaults off and accepts explicit modes and trusted IP addresses', () => {
  assert.equal(parseTrustProxy(undefined), false)
  assert.equal(parseTrustProxy(' '), false)
  assert.equal(parseTrustProxy('false'), false)
  assert.equal(parseTrustProxy('true'), true)
  assert.equal(parseTrustProxy('192.0.2.10, 2001:db8::/64'), '192.0.2.10,2001:db8::/64')
  for (const invalid of ['1', '0', '-1', 'abc', '1.5', '192.0.2.10/33', '2001:db8::/129', '192.0.2.10,']) {
    assert.throws(() => parseTrustProxy(invalid), /Set TRUST_PROXY/)
  }
})

test('database TLS validates both options and keeps the default local configuration', () => {
  const ca = '-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----'
  assert.equal(parseDatabaseSsl({}), undefined)
  assert.deepEqual(parseDatabaseSsl({ DATABASE_SSL_CA: ca }), { ca, rejectUnauthorized: true })
  assert.deepEqual(parseDatabaseSsl({ DATABASE_SSL_REJECT_UNAUTHORIZED: 'true' }), { rejectUnauthorized: true })
  assert.deepEqual(parseDatabaseSsl({ DATABASE_SSL_REJECT_UNAUTHORIZED: 'false' }), { rejectUnauthorized: false })
  assert.throws(() => parseDatabaseSsl({ DATABASE_SSL_CA: ca, DATABASE_SSL_REJECT_UNAUTHORIZED: 'false' }), /Cannot disable TLS verification/)
  assert.throws(() => parseDatabaseSsl({ DATABASE_SSL_REJECT_UNAUTHORIZED: '1' }), /Set DATABASE_SSL_REJECT_UNAUTHORIZED/)
  assert.throws(() => parseDatabaseSsl({
    DATABASE_URL: 'postgresql://localhost/echosign?sslmode=disable',
    DATABASE_SSL_CA: ca,
  }), /Configure PostgreSQL TLS/)
})

for (const trustProxy of [false, '192.0.2.10/32'] as const) {
  test(`login rate limit with trustProxy=${trustProxy}`, async () => {
    const app = buildApp({
      pool: {} as Pool,
      replayKey: Buffer.alloc(32),
      allowedOrigins: [],
      inferenceReady: async () => false,
      trustProxy,
    })
    try {
      const login = (forwardedFor: string) => app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        remoteAddress: '192.0.2.10',
        headers: { 'x-forwarded-for': forwardedFor },
        payload: {},
      })
      for (let attempt = 0; attempt < 10; attempt++) {
        assert.equal((await login('203.0.113.1')).statusCode, 400)
      }
      assert.equal((await login('203.0.113.1')).statusCode, 429)
      assert.equal((await login('203.0.113.2')).statusCode, trustProxy ? 400 : 429)
    } finally {
      await app.close()
    }
  })
}
