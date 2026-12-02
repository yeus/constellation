import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'

import {
  composeFrpProtocols,
  createDuplexChannel,
  createFrpProtocolView,
  createPeerEndpoint,
  createPortClient,
  createPortServer,
  createStream,
  defineFrpServiceProtocol,
} from './index.ts'
import { sensorProtocolV1 } from './sensor.ts'

void test('streams values and disposes individual subscriptions', () => {
  const bus = createStream<number>()
  const received: number[] = []
  const unsubscribe = bus.stream((value) => {
    received.push(value)
  })

  bus.emit(1)
  unsubscribe()
  bus.emit(2)

  assert.deepEqual(received, [1])
})

void test('serves the sensor protocol through the public protocol machinery', async () => {
  const channel = createDuplexChannel<
    ReturnType<typeof sensorProtocolV1.message.parse>,
    ReturnType<typeof sensorProtocolV1.message.parse>
  >()
  const stop = createPortServer(channel.y, sensorProtocolV1, {
    sensor: {
      describe: ({ sensorId }) =>
        Promise.resolve({
          sensorId,
          profile: { id: 'dev.constellation.location', version: '1' },
          descriptorRevision: 'location-v1',
        }),
      subscribe: ({ sensorId }) => Promise.resolve({ subscriptionId: `subscription:${sensorId}` }),
      unsubscribe: () => Promise.resolve(),
    },
  })
  const client = createPortClient(channel.x, sensorProtocolV1)

  assert.deepEqual(await client.sensor.describe({ sensorId: 'phone' }), {
    sensorId: 'phone',
    profile: { id: 'dev.constellation.location', version: '1' },
    descriptorRevision: 'location-v1',
  })
  assert.deepEqual(await client.sensor.subscribe({ sensorId: 'phone' }), {
    subscriptionId: 'subscription:phone',
  })

  stop()
})

void test('preserves strict command and stream schemas when adding protocol envelope fields', () => {
  const protocol = defineFrpServiceProtocol({
    service: 'strict',
    version: '1',
    commands: {
      ping: {
        request: z.object({ value: z.string() }).strict(),
        response: z.object({ ok: z.boolean() }).strict(),
      },
    },
    streams: {
      events: {
        changed: z.object({ value: z.string() }).strict(),
      },
    },
  })

  assert.equal(
    protocol.message.safeParse({
      type: 'strict.pingRequest',
      requestId: 'request-1',
      value: 'hello',
      requiredFutureBehavior: true,
    }).success,
    false,
  )
  assert.equal(
    protocol.message.safeParse({
      type: 'strict.events.changed',
      value: 'hello',
      requiredFutureBehavior: true,
    }).success,
    false,
  )
})
void test('strict unary RPC requests exclude local timeout and abort signal controls', async () => {
  const protocol = defineFrpServiceProtocol({
    service: 'strictControl',
    version: '1',
    commands: {
      ping: {
        request: z.object({ value: z.string() }).strict(),
        response: z.object({ echoed: z.string() }).strict(),
        defaultTimeoutMs: 10,
      },
    },
  })
  const channel = createDuplexChannel<
    ReturnType<typeof protocol.message.parse>,
    ReturnType<typeof protocol.message.parse>
  >()
  const sent: unknown[] = []
  channel.y.receive((message) => {
    sent.push(message)
  })
  const stop = createPortServer(channel.y, protocol, {
    strictControl: {
      ping: ({ value }) => Promise.resolve({ echoed: value }),
    },
  })
  const client = createPortClient(channel.x, protocol)
  const controller = new AbortController()
  try {
    const result = await client.strictControl.ping({
      value: 'hello',
      timeoutMs: 500,
      signal: controller.signal,
    })
    assert.deepEqual(result, { echoed: 'hello' })
    assert.deepEqual(
      sent.map((value) => protocol.message.parse(value)),
      [
        {
          type: 'strictControl.pingRequest',
          requestId: (sent[0] as { requestId: string }).requestId,
          value: 'hello',
        },
      ],
    )
    assert.equal('timeoutMs' in (sent[0] as object), false)
    assert.equal('signal' in (sent[0] as object), false)
  } finally {
    stop()
  }
})

void test('composes service-scoped protocols without widening their commands', () => {
  const alpha = defineFrpServiceProtocol({
    service: 'alpha',
    version: '1',
    commands: {
      one: {
        request: z.object({ value: z.string() }),
        response: z.object({ ok: z.boolean() }),
      },
      two: {
        request: z.object({ value: z.string() }),
      },
    },
  })
  const beta = defineFrpServiceProtocol({
    service: 'beta',
    version: '1',
    commands: {
      ping: {
        request: z.object({}),
        response: z.object({ pong: z.boolean() }),
      },
    },
  })
  const alphaOne = createFrpProtocolView({
    protocol: alpha,
    commands: ['alpha.one'],
  })
  const combined = composeFrpProtocols({
    id: 'combined',
    version: '1',
    parts: [alphaOne, beta],
  })
  assert.equal(
    combined.message.safeParse({ type: 'alpha.oneRequest', requestId: 'r1', value: 'x' }).success,
    true,
  )
  assert.equal(
    combined.message.safeParse({ type: 'alpha.twoRequest', requestId: 'r1', value: 'x' }).success,
    false,
  )
  assert.equal(
    combined.message.safeParse({ type: 'beta.pingRequest', requestId: 'r1' }).success,
    true,
  )
  assert.throws(
    () => createFrpProtocolView({ protocol: alpha, commands: ['alpha.missing'] }),
    /Unknown peer protocol command view entry/,
  )
  assert.throws(
    () => composeFrpProtocols({ id: 'dup', version: '1', parts: [alpha, alpha] }),
    /Duplicate/,
  )
})

void test('peer endpoint routes commands and stream messages through one admission policy', async () => {
  const fixture = defineFrpServiceProtocol({
    service: 'endpointFixture',
    version: '1',
    commands: {
      ping: {
        request: z.object({ value: z.string() }),
        response: z.object({ echoed: z.string() }),
      },
    },
    streams: {
      events: {
        changed: z.object({ value: z.string() }),
      },
    },
  })
  const transport = createDuplexChannel<
    ReturnType<typeof fixture.message.parse>,
    ReturnType<typeof fixture.message.parse>
  >()
  let resolveClosed: (value: { reason: 'local' }) => void = () => undefined
  const closed = new Promise<{ reason: 'local' }>((resolve) => {
    resolveClosed = resolve
  })
  const admitted: unknown[] = []
  const endpoint = createPeerEndpoint({
    protocol: fixture,
    policy: {
      admit: (frame) => {
        admitted.push(frame)
      },
    },
    createTransport: (admit) => ({
      port: {
        ...transport.x,
        receive: (observer) =>
          transport.x.receive((message) => {
            admit(message, 1)
            void observer(message)
          }),
      },
      closed,
      close: () => {
        resolveClosed({ reason: 'local' })
        return Promise.resolve()
      },
      closeAfterFlush: () => {
        resolveClosed({ reason: 'local' })
        return Promise.resolve()
      },
    }),
    oneShot: true,
  })
  const stopServer = createPortServer(endpoint.commands, fixture, {
    endpointFixture: {
      ping: ({ value }) => Promise.resolve({ echoed: value }),
    },
  })
  const receivedStreams: unknown[] = []
  endpoint.streams.receive((message) => receivedStreams.push(message))
  const remote = transport.y
  const client = createPortClient(remote, fixture)
  remote.send({ type: 'changed', value: 'stream-value' })
  assert.deepEqual(receivedStreams, [{ type: 'changed', value: 'stream-value' }])
  assert.deepEqual(await client.endpointFixture.ping({ value: 'hello' }), { echoed: 'hello' })
  await closed
  assert.ok(admitted.length >= 2)
  stopServer()
  endpoint.stop()
})
