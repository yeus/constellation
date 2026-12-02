import assert from 'node:assert/strict'
import test from 'node:test'

import { browserConnectionInit } from './browserConnectionPolicy.ts'

void test('browser nodes keep connection-monitor defaults unless a caller tunes them', () => {
  const defaults = browserConnectionInit()
  assert.equal('connectionMonitor' in defaults, false)
  assert.equal(defaults.connectionManager.dialTimeout, 30_000)
  assert.deepEqual(browserConnectionInit({ pingInterval: 60_000 }).connectionMonitor, {
    pingInterval: 60_000,
  })
})
