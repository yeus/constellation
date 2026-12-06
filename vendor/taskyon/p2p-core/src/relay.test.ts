import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { noise } from '@chainsafe/libp2p-noise'
import { yamux } from '@chainsafe/libp2p-yamux'
import { circuitRelayTransport, type CircuitRelayService } from '@libp2p/circuit-relay-v2'
import { identify } from '@libp2p/identify'
import { disable } from '@libp2p/logger'
import { tcp } from '@libp2p/tcp'
import { createLibp2p } from 'libp2p'

import {
  positiveIntegerFromEnv,
  relayConnectionMonitorFromInterval,
  resolveRelayStartOptions,
  startRelayLibp2p,
} from './relay.ts'

for (const lifetime of [undefined, 1_000]) {
  void test(
    lifetime === undefined
      ? 'relay retains the effective two-hour default lifetime'
      : 'configured relay reservation expiry releases a slot after a client stops',
    async (t) => {
      // Synthetic peers only; suppress transport logs that include ephemeral identities.
      t.mock.method(console, 'log', () => undefined)
      t.mock.method(console, 'error', () => undefined)
      t.mock.method(process.stderr, 'write', () => true)
      const relay = await startRelayLibp2p({
        listenAddrs: ['/ip4/127.0.0.1/tcp/0'],
        maxReservations: 1,
        reservationExpirationMs: lifetime,
        minConnections: 0,
      })
      disable()
      const reservations = (relay.services.relay as CircuitRelayService).reservations
      let client: Awaited<ReturnType<typeof createLibp2p>> | undefined
      try {
        client = await createLibp2p({
          addresses: { listen: [relay.getMultiaddrs()[0]!.encapsulate('/p2p-circuit').toString()] },
          transports: [tcp(), circuitRelayTransport()],
          connectionEncrypters: [noise()],
          streamMuxers: [yamux()],
          services: { identify: identify() },
        })
        assert.equal(reservations.size, 1)
        const reservation = reservations.get(client.peerId)!
        const expectedLifetime = lifetime ?? 7_200_000
        const remaining = reservation.expiry.getTime() - Date.now()
        assert.ok(remaining <= expectedLifetime && remaining > expectedLifetime / 2)
        await client.stop()
        if (lifetime !== undefined) {
          await setTimeout(1_200)
          assert.equal(reservations.size, 0)
        }
      } finally {
        await client?.stop()
        await relay.stop()
      }
      assert.equal(reservations.size, 0)
    },
  )
}

void test('relay keeps the libp2p ping default unless an operator sets an interval', () => {
  assert.equal(resolveRelayStartOptions({}).connectionMonitor, undefined)
  assert.equal(relayConnectionMonitorFromInterval(undefined), undefined)
  assert.equal(relayConnectionMonitorFromInterval(''), undefined)
  const monitor = relayConnectionMonitorFromInterval('60000')
  assert.deepEqual(monitor, { pingInterval: 60_000 })
  assert.deepEqual(resolveRelayStartOptions({ connectionMonitor: monitor }).connectionMonitor, {
    pingInterval: 60_000,
  })
})

void test('relay rejects a malformed ping interval at startup', () => {
  for (const value of ['0', '-5', '10.5', 'sixty', '1e3', ' 5', '0x10']) {
    assert.throws(() => relayConnectionMonitorFromInterval(value), /ping interval/i, value)
  }
})

void test('operators parse ping, keepalive and reservation limits through one whole-number parser', () => {
  assert.equal(positiveIntegerFromEnv(undefined, 'Relay max reservations'), undefined)
  assert.equal(positiveIntegerFromEnv('', 'Relay max reservations'), undefined)
  assert.equal(positiveIntegerFromEnv('600000', 'Relay ping interval'), 600_000)
  assert.equal(positiveIntegerFromEnv('50', 'Relay max reservations'), 50)
  assert.equal(positiveIntegerFromEnv('0', 'Relay muxer keep-alive interval', 0), 0)
  for (const value of ['0', '-5', '10.5', 'sixty', '1e3']) {
    assert.throws(
      () => positiveIntegerFromEnv(value, 'Relay max reservations'),
      /Relay max reservations/i,
      value,
    )
  }
})

void test('relay resolves and applies a configured yamux keepalive', async (t) => {
  assert.equal('muxerKeepAliveIntervalMs' in resolveRelayStartOptions({}), false)
  assert.equal(
    resolveRelayStartOptions({ muxerKeepAliveIntervalMs: 0 }).muxerKeepAliveIntervalMs,
    0,
  )
  t.mock.method(console, 'log', () => undefined)
  t.mock.method(process.stderr, 'write', () => true)
  // Yamux rejects a zero keepAliveInterval, so the option must disable it instead.
  const relay = await startRelayLibp2p({
    listenAddrs: ['/ip4/127.0.0.1/tcp/0'],
    minConnections: 0,
    muxerKeepAliveIntervalMs: 0,
  })
  try {
    assert.ok(relay.getMultiaddrs().length > 0)
  } finally {
    await relay.stop()
  }
})
