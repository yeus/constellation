import type { Stream } from '@libp2p/interface'
import { lpStream } from 'it-length-prefixed-stream'
import type { Duplex, Source } from 'it-stream-types'
import type { Uint8ArrayList } from 'uint8arraylist'

type StreamChunk = Uint8Array | Uint8ArrayList

export type Libp2pStreamLike = AsyncIterable<StreamChunk> &
  Pick<Stream, 'send' | 'onDrain' | 'close'>

export type Libp2pStreamDuplex = Duplex<
  AsyncIterable<StreamChunk>,
  Source<StreamChunk>,
  Promise<void>
>

export function streamToDuplex(
  stream: Libp2pStreamLike,
  hooks?: { onChunkDrained?: () => void; onSinkError?: (error: unknown) => void },
): Libp2pStreamDuplex {
  return {
    source: stream,
    sink: async (source) => {
      try {
        for await (const chunk of source) {
          // send(false) means this chunk was queued but the buffer is now full.
          // Resending it after drain corrupts length-prefixed RPC frames.
          if (!stream.send(chunk)) await stream.onDrain()
          // A write pushed into it-byte-stream is NOT necessarily drained;
          // report completion only after libp2p accepted and drained it.
          hooks?.onChunkDrained?.()
        }
        await stream.close()
      } catch (error) {
        hooks?.onSinkError?.(error)
        throw error
      }
    },
  }
}

export type JsonFrameStream = {
  send(frame: unknown, signal?: AbortSignal): Promise<void>
  receive(signal?: AbortSignal): Promise<unknown>
  close(): Promise<void>
}

const jsonEncoder = new TextEncoder()
const jsonDecoder = new TextDecoder('utf-8', { fatal: true })

/** Length-prefixed JSON frames for one bounded protocol stream. */
export function jsonFrameStream(stream: Libp2pStreamLike, maxFrameBytes: number): JsonFrameStream {
  if (!Number.isSafeInteger(maxFrameBytes) || maxFrameBytes < 1)
    throw new RangeError('JSON frame limit must be a positive safe integer')
  const io = lpStream(streamToDuplex(stream), { maxDataLength: maxFrameBytes })
  return {
    async send(frame, signal) {
      signal?.throwIfAborted()
      const bytes = jsonEncoder.encode(JSON.stringify(frame))
      if (bytes.byteLength > maxFrameBytes) throw new RangeError('JSON frame is oversized')
      await io.write(bytes)
      signal?.throwIfAborted()
    },
    async receive(signal) {
      signal?.throwIfAborted()
      const frame = await io.read(signal ? { signal } : {})
      if (frame.byteLength > maxFrameBytes) throw new RangeError('JSON frame is oversized')
      signal?.throwIfAborted()
      return JSON.parse(jsonDecoder.decode(frame.subarray()))
    },
    async close() {
      try {
        await stream.close({ signal: AbortSignal.timeout(2_000) })
      } catch {
        // closing an already-closed or failed stream is not a protocol error
      }
    },
  }
}
