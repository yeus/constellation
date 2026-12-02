import { decode, encode } from '@msgpack/msgpack'
import type { FrpProtocolDefinition, ProtocolMessage } from '@taskyon/protocol'
import type { z } from 'zod'

import type { Libp2pMessageCodec } from './messagePort'

export type ProtocolCodecFormat = 'msgpack' | 'json'

const decodeUtf8 = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes)

/**
 * Encode and validate one explicit peer protocol. The codec is chosen per
 * endpoint/version; messages are never sniffed for JSON vs MessagePack.
 * MessagePack is the peer default because it preserves Uint8Array payloads.
 */
export const createProtocolCodec = <
  TProtocol extends FrpProtocolDefinition<
    Record<string, unknown>,
    Record<string, unknown>,
    z.ZodType | undefined
  >,
>(options: {
  protocol: TProtocol
  format: ProtocolCodecFormat
  maxFrameBytes: number
}): Libp2pMessageCodec<ProtocolMessage<TProtocol>, ProtocolMessage<TProtocol>> => {
  if (!Number.isSafeInteger(options.maxFrameBytes) || options.maxFrameBytes < 1)
    throw new RangeError('Protocol codec maxFrameBytes must be a positive safe integer.')

  const encodeFrame = (value: ProtocolMessage<TProtocol>) => {
    const message = options.protocol.message.parse(value)
    const bytes =
      options.format === 'msgpack'
        ? encode(message, { ignoreUndefined: true })
        : new TextEncoder().encode(JSON.stringify(message))
    if (bytes.byteLength > options.maxFrameBytes)
      throw new RangeError('Protocol message exceeds the endpoint frame limit.')
    return bytes
  }

  const decodeFrame = (bytes: Uint8Array): ProtocolMessage<TProtocol> => {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > options.maxFrameBytes)
      throw new RangeError('Protocol frame exceeds the endpoint frame limit.')
    const value: unknown =
      options.format === 'msgpack' ? decode(bytes) : JSON.parse(decodeUtf8(bytes))
    return options.protocol.message.parse(value) as ProtocolMessage<TProtocol>
  }

  return {
    encode: (value) => encodeFrame(value),
    decode: (bytes) => decodeFrame(bytes),
  }
}
