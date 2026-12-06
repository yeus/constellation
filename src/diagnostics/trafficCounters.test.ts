import assert from 'node:assert/strict'
import test from 'node:test'

import { createTrafficCounters } from './trafficCounters.ts'

test('traffic counters track connection lifetimes and allowlisted reasons', () => {
  const traffic = createTrafficCounters()
  traffic.connectionOpened()
  traffic.connectionClosed('left', 1_000, 6_000)
  traffic.connectionOpened()
  traffic.connectionClosed('heartbeat-timeout', 2_000, 14_000)
  traffic.connectionOpened()
  traffic.connectionClosed('left', 5_000, 15_000)
  traffic.message('heartbeat')
  traffic.message('heartbeat')
  traffic.message('observation')
  traffic.message('receipt')
  traffic.message('closed')
  traffic.locationRequest('subscribe')
  traffic.locationRequest('subscribe')
  assert.deepEqual(traffic.snapshot(), {
    connections: {
      opened: 3,
      closed: 3,
      medianLifetimeMs: 10_000,
      reasons: [
        { reason: 'left', count: 2 },
        { reason: 'heartbeat-timeout', count: 1 },
      ],
    },
    messages: { heartbeat: 2, observation: 1, receipt: 1, closed: 1 },
    locationRequests: { subscribe: 2, total: 2 },
  })
})

test('traffic counters stay bounded and expose no lifetime without a close', () => {
  const traffic = createTrafficCounters()
  traffic.connectionOpened()
  assert.equal(traffic.snapshot().connections.medianLifetimeMs, null)
  for (let index = 0; index < 100; index += 1) {
    traffic.connectionOpened()
    traffic.connectionClosed('left', index, index + 1_000)
  }
  assert.equal(traffic.snapshot().connections.closed, 100)
  assert.equal(traffic.snapshot().connections.medianLifetimeMs, 1_000)
})
