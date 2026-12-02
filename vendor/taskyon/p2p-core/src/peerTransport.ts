import type { PeerEndpointTransport } from '@taskyon/protocol'

import { createLibp2pMessagePort, type Libp2pMessageCodec } from './messagePort'
import type { Libp2pStreamLike } from './stream'

/** Build the transport-neutral endpoint adapter around one libp2p stream. */
export const createLibp2pPeerTransport =
  <T>(options: {
    stream: Libp2pStreamLike
    codec: Libp2pMessageCodec<T, T>
    limits: { maxMessageBytes: number; maxPendingMessages: number }
    connectionLost?: AbortSignal
  }) =>
  (admit: (frame: T, frameBytes: number) => void): PeerEndpointTransport<T> => {
    const transport = createLibp2pMessagePort(
      options.stream,
      options.codec,
      options.limits,
      options.connectionLost,
      admit,
    )
    return {
      port: transport.port,
      closed: transport.closed,
      close: () => transport.close(),
      closeAfterFlush: () => transport.closeAfterFlush(),
    }
  }
