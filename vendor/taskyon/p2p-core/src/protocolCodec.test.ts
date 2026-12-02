import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'

import { defineFrpServiceProtocol } from '@taskyon/protocol'

import { createProtocolCodec } from './protocolCodec.ts'

const binaryProtocol = defineFrpServiceProtocol({
  service: 'codecFixture',
  version: '1',
  commands: {
    echo: {
      request: z.object({
        bytes: z.instanceof(Uint8Array),
        label: z.string().optional(),
      }),
      response: z.object({
        bytes: z.instanceof(Uint8Array),
        label: z.string().optional(),
      }),
    },
  },
})

void test('MessagePack preserves binary fields and omits undefined optionals', () => {
  const codec = createProtocolCodec({
    protocol: binaryProtocol,
    format: 'msgpack',
    maxFrameBytes: 4096,
  })
  const request = {
    type: 'codecFixture.echoRequest',
    requestId: 'request-1',
    bytes: new Uint8Array([0, 1, 2, 255]),
    label: undefined,
  }
  const decoded = codec.decode(codec.encode(request))
  assert.deepEqual(decoded, {
    type: 'codecFixture.echoRequest',
    requestId: 'request-1',
    bytes: new Uint8Array([0, 1, 2, 255]),
  })
})

void test('JSON is not a valid codec for protocols carrying binary fields', () => {
  const codec = createProtocolCodec({
    protocol: binaryProtocol,
    format: 'json',
    maxFrameBytes: 4096,
  })
  const request = {
    type: 'codecFixture.echoRequest',
    requestId: 'request-1',
    bytes: new Uint8Array([0, 1, 2, 255]),
  }
  assert.throws(() => codec.decode(codec.encode(request)), /Invalid input|array|Uint8Array/i)
})

void test('protocol codecs reject frames above their explicit byte budget', () => {
  const codec = createProtocolCodec({
    protocol: binaryProtocol,
    format: 'msgpack',
    maxFrameBytes: 32,
  })
  assert.throws(
    () =>
      codec.encode({
        type: 'codecFixture.echoRequest',
        requestId: 'request-1',
        bytes: new Uint8Array(128),
      }),
    /frame limit/i,
  )
})
