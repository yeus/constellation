import assert from 'node:assert/strict'
import test from 'node:test'

import type { Libp2pStreamLike } from './stream.ts'
import { createLibp2pMessagePort } from './messagePort.ts'

const textCodec = {
  encode: (value: string) => new TextEncoder().encode(value),
  decode: (bytes: Uint8Array) => new TextDecoder().decode(bytes),
}

function createByteQueue() {
  const values: Uint8Array[] = []
  const readers: Array<(result: IteratorResult<Uint8Array>) => void> = []
  let closed = false

  const push = (value: Uint8Array) => {
    const reader = readers.shift()
    if (reader) reader({ done: false, value })
    else values.push(value)
  }
  const close = () => {
    closed = true
    readers.splice(0).forEach((reader) => reader({ done: true, value: undefined }))
  }
  const source: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]: () => ({
      next: () => {
        const value = values.shift()
        if (value) return Promise.resolve({ done: false as const, value })
        if (closed) return Promise.resolve({ done: true as const, value: undefined })
        return new Promise((resolve) => readers.push(resolve))
      },
    }),
  }
  return { push, close, source }
}

function createStreamPair(): [Libp2pStreamLike, Libp2pStreamLike] {
  const incomingA = createByteQueue()
  const incomingB = createByteQueue()
  const endpoint = (
    incoming: ReturnType<typeof createByteQueue>,
    outgoing: ReturnType<typeof createByteQueue>,
  ): Libp2pStreamLike => ({
    [Symbol.asyncIterator]: () => incoming.source[Symbol.asyncIterator](),
    send: (bytes) => {
      outgoing.push(bytes.subarray())
      return true
    },
    onDrain: () => Promise.resolve(),
    close: () => {
      outgoing.close()
      return Promise.resolve()
    },
  })
  return [endpoint(incomingA, incomingB), endpoint(incomingB, incomingA)]
}

void test('carries typed messages in both directions and reports local closure', async () => {
  const [streamA, streamB] = createStreamPair()
  const a = createLibp2pMessagePort(streamA, textCodec, {
    maxMessageBytes: 64,
    maxPendingMessages: 4,
  })
  const b = createLibp2pMessagePort(streamB, textCodec, {
    maxMessageBytes: 64,
    maxPendingMessages: 4,
  })

  const fromA = b.port.receive.wait({ timeoutMs: 1_000 })
  const fromB = a.port.receive.wait({ timeoutMs: 1_000 })
  a.port.send('alpha')
  b.port.send('beta')

  assert.equal(await fromA, 'alpha')
  assert.equal(await fromB, 'beta')
  await a.close()
  assert.deepEqual(await a.closed, { reason: 'local' })
  assert.deepEqual(await b.closed, { reason: 'remote' })
})

void test('delivers a terminal message before closing the stream', async () => {
  const [streamA, streamB] = createStreamPair()
  const a = createLibp2pMessagePort(streamA, textCodec, {
    maxMessageBytes: 64,
    maxPendingMessages: 4,
  })
  const b = createLibp2pMessagePort(streamB, textCodec, {
    maxMessageBytes: 64,
    maxPendingMessages: 4,
  })
  const terminal = b.port.receive.wait({ timeoutMs: 1_000 })
  a.port.send('revoked')
  await a.closeAfterFlush()
  assert.equal(await terminal, 'revoked')
  assert.deepEqual(await b.closed, { reason: 'remote' })
})

void test('fails closed when a received frame exceeds its configured limit', async () => {
  const [streamA, streamB] = createStreamPair()
  const a = createLibp2pMessagePort(streamA, textCodec, {
    maxMessageBytes: 64,
    maxPendingMessages: 4,
  })
  const b = createLibp2pMessagePort(streamB, textCodec, {
    maxMessageBytes: 4,
    maxPendingMessages: 4,
  })

  a.port.send('too-large')

  assert.equal((await b.closed).reason, 'error')
  await a.close()
})

void test('does not duplicate a frame when send reports libp2p backpressure', async () => {
  const [streamA, streamB] = createStreamPair()
  let attempts = 0
  let releaseDrain: (() => void) | undefined
  const drained = new Promise<void>((resolve) => {
    releaseDrain = resolve
  })
  const congested: Libp2pStreamLike = {
    ...streamA,
    send: (bytes) => {
      attempts++
      streamA.send(bytes) // libp2p accepts this chunk even when it returns false.
      return attempts !== 1
    },
    onDrain: () => drained,
  }
  const a = createLibp2pMessagePort(congested, textCodec, {
    maxMessageBytes: 64,
    maxPendingMessages: 4,
  })
  const b = createLibp2pMessagePort(streamB, textCodec, {
    maxMessageBytes: 64,
    maxPendingMessages: 4,
  })
  const first = b.port.receive.wait({ timeoutMs: 1_000 })
  a.port.send('alpha')
  assert.equal(await first, 'alpha')
  const second = b.port.receive.wait({ timeoutMs: 1_000 })
  a.port.send('beta')
  releaseDrain?.()
  assert.equal(await second, 'beta')
  assert.equal(attempts, 2)
  await a.close()
  await b.closed
})

void test('closes instead of growing an unbounded outgoing queue', async () => {
  const [streamA] = createStreamPair()
  let releaseWrite: (() => void) | undefined
  const blocked: Libp2pStreamLike = {
    ...streamA,
    send: () => false,
    onDrain: () => new Promise<void>((resolve) => (releaseWrite = resolve)),
  }
  const port = createLibp2pMessagePort(blocked, textCodec, {
    maxMessageBytes: 64,
    maxPendingMessages: 1,
  })

  port.port.send('one')
  port.port.send('two')

  assert.equal((await port.closed).reason, 'error')
  releaseWrite?.()
})

void test('reports peer loss without waiting for a blocked stream reader', async () => {
  const [stream] = createStreamPair()
  const loss = new AbortController()
  const port = createLibp2pMessagePort(
    stream,
    textCodec,
    { maxMessageBytes: 64, maxPendingMessages: 4 },
    loss.signal,
  )

  loss.abort()
  const result = await Promise.race([
    port.closed,
    new Promise<{ reason: 'timeout' }>((resolve) =>
      setTimeout(() => resolve({ reason: 'timeout' }), 250),
    ),
  ])
  assert.deepEqual(result, { reason: 'remote' })
})

void test('reports a connection lost before port construction', async () => {
  const [stream] = createStreamPair()
  const loss = new AbortController()
  loss.abort()
  const port = createLibp2pMessagePort(
    stream,
    textCodec,
    { maxMessageBytes: 64, maxPendingMessages: 4 },
    loss.signal,
  )

  assert.deepEqual(await port.closed, { reason: 'remote' })
})

void test('authenticated ingress gate denies hostile frames before any FRP handler', async () => {
  const [streamA, streamB] = createStreamPair()
  const a = createLibp2pMessagePort(streamA, textCodec, {
    maxMessageBytes: 64,
    maxPendingMessages: 4,
  })
  let dispatched = 0
  const b = createLibp2pMessagePort(
    streamB,
    textCodec,
    { maxMessageBytes: 64, maxPendingMessages: 4 },
    undefined,
    (value) => {
      if (value === 'hostile-request') throw new Error('Receiver denied unsolicited call')
    },
  )
  b.port.receive(() => {
    dispatched++
  })
  a.port.send('hostile-request')
  const closed = await b.closed
  assert.equal(closed.reason, 'error')
  assert.equal(dispatched, 0)
  await a.close()
})

void test('never acknowledges closeAfterFlush when a peer write remains backpressured', async () => {
  const [stream] = createStreamPair()
  const blocked: Libp2pStreamLike = {
    ...stream,
    send: () => false,
    onDrain: () => new Promise<void>(() => undefined),
  }
  const port = createLibp2pMessagePort(blocked, textCodec, {
    maxMessageBytes: 64,
    maxPendingMessages: 4,
  })
  port.port.send('signed-checkpoint-ack')
  await assert.rejects(port.closeAfterFlush(), /flush|timeout/i)
  const status = await port.closed
  assert.equal(status.reason, 'error')
})

void test('never acknowledges closeAfterFlush after peer loss interrupts pending writes', async () => {
  const [stream] = createStreamPair()
  const lost = new AbortController()
  const blocked: Libp2pStreamLike = {
    ...stream,
    send: () => false,
    onDrain: () => new Promise<void>(() => undefined),
  }
  const port = createLibp2pMessagePort(
    blocked,
    textCodec,
    { maxMessageBytes: 64, maxPendingMessages: 4 },
    lost.signal,
  )
  port.port.send('signed-checkpoint-ack')
  const flush = port.closeAfterFlush()
  lost.abort()
  await assert.rejects(flush, /closed|flush|remote/i)
  assert.deepEqual(await port.closed, { reason: 'remote' })
})

void test('closeAfterFlush waits for libp2p drain before reporting local closure', async () => {
  const [streamA, streamB] = createStreamPair()
  let releaseDrain: (() => void) | undefined
  const drained = new Promise<void>((resolve) => {
    releaseDrain = resolve
  })
  const congested: Libp2pStreamLike = {
    ...streamA,
    send: (data) => {
      streamA.send(data) // Accepted by libp2p, but buffer is now full.
      return false
    },
    onDrain: () => drained,
  }
  const a = createLibp2pMessagePort(congested, textCodec, {
    maxMessageBytes: 64,
    maxPendingMessages: 4,
  })
  const b = createLibp2pMessagePort(streamB, textCodec, {
    maxMessageBytes: 64,
    maxPendingMessages: 4,
  })
  const received = b.port.receive.wait({ timeoutMs: 1_000 })
  a.port.send('signed-ack')
  const closing = a.closeAfterFlush()
  let finished = false
  void closing.then(() => {
    finished = true
  })
  assert.equal(await received, 'signed-ack')
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(finished, false, 'queued but undrained bytes must not be marked flushed')
  releaseDrain?.()
  await closing
  assert.deepEqual(await a.closed, { reason: 'local' })
  assert.deepEqual(await b.closed, { reason: 'remote' })
})

void test('sink failure during closeAfterFlush cannot look like successful delivery', async () => {
  const [streamA] = createStreamPair()
  const broken: Libp2pStreamLike = {
    ...streamA,
    send: () => {
      throw new Error('synthetic send failure')
    },
  }
  const port = createLibp2pMessagePort(broken, textCodec, {
    maxMessageBytes: 64,
    maxPendingMessages: 4,
  })
  port.port.send('signed-ack')
  await assert.rejects(port.closeAfterFlush(), /closed|drain|failure/i)
  assert.equal((await port.closed).reason, 'error')
})
