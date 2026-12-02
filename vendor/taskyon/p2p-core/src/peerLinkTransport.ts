import type { Stream } from '@libp2p/interface'
import { multiaddr } from '@multiformats/multiaddr'
import type { Libp2p } from 'libp2p'
import { createPortClient, createPortServer } from '@taskyon/protocol'

import { createLibp2pMessagePort } from './messagePort'
import {
  PEER_LINK_HANDOFF_PROTOCOL,
  peerLinkHandoffProtocol,
  type PeerLinkCapability,
  type PeerLinkOffer,
  type createPeerLinkOfferRegistry,
} from './peerLink'
import { createProtocolCodec } from './protocolCodec'

const MAX_FRAME_BYTES = 16_384
const MAX_PENDING_MESSAGES = 4

const codec = createProtocolCodec({
  protocol: peerLinkHandoffProtocol,
  format: 'msgpack',
  maxFrameBytes: MAX_FRAME_BYTES,
})

const toError = (value: unknown): Error =>
  value instanceof Error ? value : new Error('Peer link exchange failed.')

/** Install an explicit one-shot peer-link handoff endpoint on a libp2p node. */
export const createPeerLinkServer = async <T>(options: {
  node: Libp2p
  registry: ReturnType<typeof createPeerLinkOfferRegistry<T>>
  protocol?: string
  onError?: (error: unknown) => void
}) => {
  const protocol = options.protocol ?? PEER_LINK_HANDOFF_PROTOCOL
  const handler = async (stream: Stream, connection: { remotePeer: { toString(): string } }) => {
    const remotePeerId = connection.remotePeer.toString()
    const connectionLost = new AbortController()
    const port = createLibp2pMessagePort(
      stream,
      codec,
      { maxMessageBytes: MAX_FRAME_BYTES, maxPendingMessages: MAX_PENDING_MESSAGES },
      connectionLost.signal,
    )
    const unsubscribe = createPortServer(port.port, peerLinkHandoffProtocol, {
      peerLinkHandoff: {
        redeem: (request) => {
          if (request.requesterPeerId !== remotePeerId)
            throw new Error('Peer link requester does not match the connected peer.')
          const payload = options.registry.redeem({
            linkId: request.linkId,
            kind: request.kind,
            secret: request.secret,
            requesterPeerId: request.requesterPeerId,
          })
          return { kind: request.kind, payload }
        },
      },
    })
    try {
      await port.closed
    } catch (error) {
      options.onError?.(error)
    } finally {
      connectionLost.abort()
      unsubscribe()
      await port.close()
    }
  }
  await options.node.handle(protocol, handler)
  return {
    protocol,
    stop: async () => {
      await options.node.unhandle(protocol)
    },
  }
}

export const redeemPeerLink = async <T>(options: {
  node: Pick<Libp2p, 'peerId' | 'dialProtocol'>
  capability: PeerLinkCapability
  timeoutMs?: number
  protocol?: string
}): Promise<{ kind: string; payload: T }> => {
  const protocol = options.protocol ?? PEER_LINK_HANDOFF_PROTOCOL
  const timeoutMs = options.timeoutMs ?? 20_000
  let lastError: unknown
  let stream: Stream | undefined
  for (const address of options.capability.addresses) {
    try {
      stream = await options.node.dialProtocol(multiaddr(address), protocol, {
        signal: AbortSignal.timeout(timeoutMs),
      })
      break
    } catch (error) {
      lastError = error
    }
  }
  if (!stream) throw toError(lastError ?? new Error('No peer-link address is reachable.'))
  const port = createLibp2pMessagePort(stream, codec, {
    maxMessageBytes: MAX_FRAME_BYTES,
    maxPendingMessages: MAX_PENDING_MESSAGES,
  })
  try {
    const client = createPortClient(port.port, peerLinkHandoffProtocol)
    return (await client.peerLinkHandoff.redeem({
      linkId: options.capability.linkId,
      kind: options.capability.kind,
      secret: options.capability.secret,
      requesterPeerId: options.node.peerId.toString(),
      timeoutMs,
    })) as { kind: string; payload: T }
  } finally {
    await port.close()
  }
}

export type { PeerLinkOffer }
