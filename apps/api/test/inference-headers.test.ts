import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createInference, inferenceHeaders } from '../src/inference.ts'

test('private inference sends a bearer token only over HTTPS', () => {
  assert.deepEqual(inferenceHeaders('http://localhost:8000/ready'), {})
  assert.deepEqual(inferenceHeaders('https://example.org/ready', 'test'), { Authorization: 'Bearer test' })
  assert.throws(() => createInference('http://example.org/v1/inference', 'test'), /HTTPS/)
  assert.throws(() => inferenceHeaders('https://user@example.org/ready', 'test'), /HTTPS/)
})
