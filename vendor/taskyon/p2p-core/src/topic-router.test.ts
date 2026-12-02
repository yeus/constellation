import assert from 'node:assert/strict'
import test from 'node:test'

import { TopicRouter, decodeTopicRouterEnvelope } from './topic-router.ts'

const utf8 = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
const sender = '12D3KooWSavedClaimIsNotAuthenticatedByGossip'
const broadcast = {
  version: 1,
  type: 'broadcast',
  topic: 'chat-room',
  from: sender,
  msgId: 'message-1',
  hopsRemaining: 3,
  data: 'aGVsbG8=',
}

void test('rejects malformed, excessive and forged-privilege router envelopes before dispatch', () => {
  assert.deepEqual(decodeTopicRouterEnvelope(utf8(broadcast)), broadcast)
  const invalid = [
    null,
    {},
    { ...broadcast, version: 2 },
    { ...broadcast, type: 'tools.execution' },
    { ...broadcast, topic: 'x'.repeat(257) },
    { ...broadcast, topic: '' },
    { ...broadcast, from: '' },
    { ...broadcast, msgId: '' },
    { ...broadcast, hopsRemaining: -1 },
    { ...broadcast, hopsRemaining: 999 },
    { ...broadcast, hopsRemaining: 1.5 },
    { ...broadcast, data: 'not-base64$' },
    { ...broadcast, data: 'A'.repeat(180_000) },
    // The encoded-byte upper bound rounds up: this exact length decodes to 128 KiB + 1.
    { ...broadcast, data: Buffer.alloc(128 * 1024 + 1).toString('base64') },
    { ...broadcast, privileged: true },
    { version: 1, type: 'subscribe', topic: 'room', from: sender, operation: 'tools.register' },
    { version: 1, type: 'subscribe', topic: 'x'.repeat(257), from: sender },
  ]
  for (const value of invalid) {
    assert.throws(
      () => decodeTopicRouterEnvelope(utf8(value)),
      'router must reject untrusted input',
    )
  }
  assert.throws(() => decodeTopicRouterEnvelope(new Uint8Array(260_000)), 'oversized wire frame')
})

void test('topic router does not mislabel unverified gossip as signed peer identity', async () => {
  const components = {
    peerId: { toString: () => sender },
    connectionManager: { getConnections: () => [] },
  } as unknown as ConstructorParameters<typeof TopicRouter>[0]
  const router = new TopicRouter(components)
  router.subscribe('chat-room')
  const received: Array<{ type: string; topic: string }> = []
  router.addEventListener('message', (event) => {
    received.push(event.detail)
  })
  await router.publish('chat-room', new TextEncoder().encode('test'))
  assert.equal(received.length, 1)
  assert.equal(received[0]?.type, 'unsigned', 'gossip has no application signature')
  await assert.rejects(() => router.publish('chat-room', new Uint8Array(140_000)))
})

void test('untrusted router subscriptions and replay IDs remain bounded', async () => {
  const components = {
    peerId: { toString: () => sender },
    connectionManager: { getConnections: () => [] },
  } as unknown as ConstructorParameters<typeof TopicRouter>[0]
  const router = new TopicRouter(components)
  const remote = { toString: () => 'remote-noise-peer' } as never
  for (let index = 0; index < 90; index++) {
    await router['handleEnvelope'](
      { version: 1, type: 'subscribe', topic: `adversarial-topic-${index}`, from: sender },
      remote,
    )
  }
  assert.ok(
    (router['peerSubscriptions'].get('remote-noise-peer')?.size ?? 0) <= 64,
    'one attacker must not allocate unbounded subscribed topics',
  )
  for (let index = 0; index < 8_300; index++) {
    await router.publish('chat-room', new Uint8Array())
  }
  assert.ok(router['seenMessages'].size <= 8_192, 'replay ledger must be bounded')
  assert.throws(
    () => new TopicRouter(components, { maxHops: 1_000 }),
    'unbounded custom hop values must not bypass inbound limits',
  )
})

void test('router does not retain unlimited peer connections or empty remote subscriptions', async () => {
  const components = {
    peerId: { toString: () => sender },
    connectionManager: { getConnections: () => [] },
  } as unknown as ConstructorParameters<typeof TopicRouter>[0]
  const router = new TopicRouter(components)
  for (let index = 0; index < 1_100; index++) {
    const peer = { toString: () => 'noise-peer-' + index } as never
    await router['syncPeer'](peer)
    await router['handleEnvelope'](
      { version: 1, type: 'unsubscribe', topic: 'unused', from: sender },
      peer,
    )
  }
  assert.equal(router['peerSubscriptions'].size, 0, 'no empty subscription records from discovery')
  assert.ok(router['connectedPeers'].size <= 1_024, 'malicious peers cannot exhaust the peer map')
})

void test('one-shot topic-router send waits for libp2p backpressure before closing', async () => {
  let completeDrain: (() => void) | undefined
  const drain = new Promise<void>((resolve) => {
    completeDrain = resolve
  })
  let closed = 0
  const stream = {
    async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
      await new Promise<void>(() => undefined)
      yield new Uint8Array() // unreachable: the receiver remains idle
    },
    send: () => false,
    onDrain: () => drain,
    close: () => {
      closed++
      return Promise.resolve()
    },
  }
  const components = {
    peerId: { toString: () => sender },
    connectionManager: {
      openConnection: () => Promise.resolve({ newStream: () => Promise.resolve(stream) }),
      getConnections: () => [],
    },
  } as unknown as ConstructorParameters<typeof TopicRouter>[0]
  const router = new TopicRouter(components)
  const peer = { toString: () => 'target-noise-peer' } as never
  const pending = router['sendEnvelope'](peer, {
    version: 1,
    type: 'subscribe',
    topic: 'chat-room',
    from: sender,
  })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(closed, 0, 'one-shot gossip may not close before the libp2p sink drains')
  completeDrain?.()
  assert.equal(await pending, true)
  assert.ok(closed >= 1)
})

void test('one-shot topic-router reports timeout and closes a permanently backpressured stream', async () => {
  let closed = 0
  const stream = {
    async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
      await new Promise<void>(() => undefined)
      yield new Uint8Array() // unreachable
    },
    send: () => false,
    onDrain: () => new Promise<void>(() => undefined),
    close: () => {
      closed++
      return Promise.resolve()
    },
  }
  const components = {
    peerId: { toString: () => sender },
    connectionManager: {
      openConnection: () => Promise.resolve({ newStream: () => Promise.resolve(stream) }),
      getConnections: () => [],
    },
  } as unknown as ConstructorParameters<typeof TopicRouter>[0]
  const router = new TopicRouter(components)
  const peer = { toString: () => 'target-noise-peer' } as never
  const delivered = await router['sendEnvelope'](peer, {
    version: 1,
    type: 'subscribe',
    topic: 'chat-room',
    from: sender,
  })
  assert.equal(delivered, false, 'a stalled send must never be reported as delivered')
  assert.ok(closed >= 1, 'stream must be closed even on a stalled send')
})
