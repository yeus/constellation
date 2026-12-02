import assert from 'node:assert/strict'
import test from 'node:test'

import { retryBackoffMs } from './sharingRuntimeHelpers.ts'

const policy = { baseMs: 10_000, maxMs: 300_000 }

test('retry backoff doubles from the base delay and stops at the cap', () => {
  const middle = 0.5 // no jitter at the midpoint
  assert.equal(retryBackoffMs({ ...policy, failures: 1, random: middle }), 10_000)
  assert.equal(retryBackoffMs({ ...policy, failures: 2, random: middle }), 20_000)
  assert.equal(retryBackoffMs({ ...policy, failures: 5, random: middle }), 160_000)
  assert.equal(retryBackoffMs({ ...policy, failures: 6, random: middle }), 300_000)
  assert.equal(retryBackoffMs({ ...policy, failures: 60, random: middle }), 300_000)
})

test('retry backoff spreads devices by at most twenty percent', () => {
  assert.equal(retryBackoffMs({ ...policy, failures: 1, random: 0 }), 8_000)
  assert.equal(retryBackoffMs({ ...policy, failures: 1, random: 1 }), 12_000)
  assert.equal(retryBackoffMs({ ...policy, failures: 60, random: 1 }), 360_000)
})

test('a first attempt without failures uses the base delay', () => {
  assert.equal(retryBackoffMs({ ...policy, failures: 0, random: 0.5 }), 10_000)
})
