import { getCiphers } from 'node:crypto'
import { noise, pureJsCrypto } from '@chainsafe/libp2p-noise'
import { circuitRelayTransport } from '@libp2p/circuit-relay-v2'
import { yamux } from '@chainsafe/libp2p-yamux'
import { identify } from '@libp2p/identify'
import { enable, prefixLogger } from '@libp2p/logger'
import { ping } from '@libp2p/ping'
import type { Ping } from '@libp2p/ping'
import { tcp } from '@libp2p/tcp'
import { webSockets } from '@libp2p/websockets'
import type { PeerId, PrivateKey } from '@libp2p/interface'
import type { Multiaddr } from '@multiformats/multiaddr'
import { multiaddr } from '@multiformats/multiaddr'
import { createLibp2p, type Libp2p } from 'libp2p'
import {
  PUBSUB_PEER_DISCOVERY,
  SUBNETWORK_PEER_DISCOVERY_EVENT,
  TOPIC_ROUTER_PROTOCOL,
} from './constants'
import {
  discoveryAddressPinsPeer,
  deriveDiscoveryTokens,
  parseDiscoveryAnnouncement,
  type DiscoverySecretInput,
  type DiscoveryAnnouncement,
} from './discovery'
import { topicRouter, type TopicRouterService } from './topic-router'

/**
 * libp2p-noise encrypts frames of 1200 bytes or more with the runtime's native
 * chacha20-poly1305. Runtimes without that cipher must use the library's pure-JS implementation; otherwise the first
 * large frame fails with "Unknown cipher" and resets the connection.
 */
export const noiseCryptoOptions = (availableCiphers: readonly string[]) =>
  availableCiphers.includes('chacha20-poly1305') ? {} : { crypto: pureJsCrypto }

export type NodePubsubMessage = {
  topic: string
  data: Uint8Array
  from?: PeerId | string
  type?: 'signed' | 'unsigned'
  sequenceNumber?: bigint
}

export type NodePubsubService = TopicRouterService

export type NodeLibp2pNode = Libp2p & {
  components?: { transportManager?: { listen: (addresses: Multiaddr[]) => Promise<void> } }
  services: Libp2p['services'] & {
    pubsub: NodePubsubService
    ping: Ping
  }
}

export type StartNodeLibp2pOptions = {
  privateKey?: PrivateKey
  listenAddrs?: string[]
  relayAddrs?: string[]
  logNamespaces?: string
  discoveryAnnouncementIntervalMs?: number
  subnetworkSecrets?: DiscoverySecretInput[]
  /** Pinned workers do not need public discovery or public address announcements. */
  publicDiscovery?: boolean
}

const logger = prefixLogger('p2p-core')
export const nodeLog = logger.forComponent('node')

function getNodeMultiaddrs(libp2p: NodeLibp2pNode): string[] {
  return libp2p.getMultiaddrs().map((addr) => addr.toString())
}

function createDiscoveryAnnouncement(
  libp2p: NodeLibp2pNode,
  subnetworkTokens: string[],
): DiscoveryAnnouncement {
  return {
    peerId: libp2p.peerId.toString(),
    multiaddrs: getNodeMultiaddrs(libp2p),
    publishedAt: Date.now(),
    subnetworkTokens,
  }
}

function encodeDiscoveryAnnouncement(announcement: DiscoveryAnnouncement): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(announcement))
}

function dispatchPeerDiscovery(
  libp2p: NodeLibp2pNode,
  peerId: string,
  multiaddrs: Multiaddr[],
  matchedToken?: string,
) {
  const detail = matchedToken
    ? { id: peerId, multiaddrs, matchedToken }
    : { id: peerId, multiaddrs }
  ;(
    libp2p as unknown as {
      dispatchEvent?: (
        event: CustomEvent<{ id: string; multiaddrs: Multiaddr[]; matchedToken?: string }>,
      ) => void
    }
  ).dispatchEvent?.(
    new CustomEvent(SUBNETWORK_PEER_DISCOVERY_EVENT, {
      detail,
    }),
  )
}

function registerPeerDiscoverySubscription(libp2p: NodeLibp2pNode, subnetworkTokens: Set<string>) {
  const onTopicRouterMessage = (event: CustomEvent<NodePubsubMessage>) => {
    if (event.detail.topic !== PUBSUB_PEER_DISCOVERY) {
      return
    }

    const announcement = parseDiscoveryAnnouncement(event.detail.data)
    if (announcement == null || announcement.peerId === libp2p.peerId.toString()) {
      return
    }

    const matchedToken =
      announcement.subnetworkTokens.find((token) => subnetworkTokens.has(token)) ?? null
    if (subnetworkTokens.size > 0 && matchedToken == null) {
      return
    }

    const addrs = announcement.multiaddrs
      .map((addr) => {
        try {
          const parsed = multiaddr(addr)
          // Gossip claims do not authenticate recipients; preserve only
          // addresses that pin the announced Noise peer ID.
          return discoveryAddressPinsPeer(parsed, announcement.peerId) ? parsed : null
        } catch {
          return null
        }
      })
      .filter((addr): addr is Multiaddr => addr != null)

    if (!addrs.length) return
    dispatchPeerDiscovery(libp2p, announcement.peerId, addrs, matchedToken ?? undefined)
  }

  libp2p.services.pubsub.addEventListener('message', onTopicRouterMessage)
  return () => libp2p.services.pubsub.removeEventListener('message', onTopicRouterMessage)
}

function registerAnnouncementTriggers(libp2p: NodeLibp2pNode, publish: () => Promise<void>) {
  const onSelfUpdate = () => {
    void publish()
  }
  const onConnectionOpen = () => {
    void publish()
  }

  libp2p.addEventListener('self:peer:update', onSelfUpdate)
  libp2p.addEventListener('connection:open', onConnectionOpen)

  return () => {
    libp2p.removeEventListener('self:peer:update', onSelfUpdate)
    libp2p.removeEventListener('connection:open', onConnectionOpen)
  }
}

export async function startNodeLibp2p(opts: StartNodeLibp2pOptions = {}): Promise<NodeLibp2pNode> {
  const {
    privateKey,
    listenAddrs = [],
    relayAddrs = [],
    logNamespaces = 'p2p-core:*,-*:trace',
    discoveryAnnouncementIntervalMs = 2_000,
    subnetworkSecrets = [],
    publicDiscovery = true,
  } = opts

  enable(logNamespaces)
  const subnetworkTokens = new Set(await deriveDiscoveryTokens(subnetworkSecrets))

  const libp2p = (await createLibp2p({
    ...(privateKey ? { privateKey } : {}),
    addresses: {
      listen: listenAddrs,
    },
    transports: [tcp(), webSockets(), circuitRelayTransport()],
    connectionEncrypters: [noise(noiseCryptoOptions(getCiphers()))],
    streamMuxers: [yamux()],
    connectionGater: {
      denyDialMultiaddr: () => false,
    },
    services: {
      pubsub: topicRouter({
        protocol: TOPIC_ROUTER_PROTOCOL,
        ...(publicDiscovery ? { discoveryTopic: PUBSUB_PEER_DISCOVERY } : {}),
      }) as unknown,
      identify: identify(),
      ping: ping(),
    },
  } as unknown as Parameters<typeof createLibp2p>[0])) as NodeLibp2pNode

  const publishSelfAnnouncement = async () => {
    await libp2p.services.pubsub.publish(
      PUBSUB_PEER_DISCOVERY,
      encodeDiscoveryAnnouncement(createDiscoveryAnnouncement(libp2p, [...subnetworkTokens])),
    )
  }

  let unregisterDiscovery: () => void = () => undefined
  let unregisterTriggers: () => void = () => undefined
  let announcementTimer: ReturnType<typeof setInterval> | undefined
  if (publicDiscovery) {
    unregisterDiscovery = registerPeerDiscoverySubscription(libp2p, subnetworkTokens)
    unregisterTriggers = registerAnnouncementTriggers(libp2p, publishSelfAnnouncement)
    announcementTimer = setInterval(() => {
      void publishSelfAnnouncement()
    }, discoveryAnnouncementIntervalMs)
  }

  const originalStop = libp2p.stop.bind(libp2p)
  libp2p.stop = async () => {
    if (announcementTimer) clearInterval(announcementTimer)
    unregisterDiscovery()
    unregisterTriggers()
    await originalStop()
  }

  try {
    for (const relayAddress of relayAddrs) {
      // A pinned relay may end in /p2p/<id>; dial the bare transport address so
      // libp2p resolves the peer through identify instead of rejecting the dial.
      const relay = multiaddr(relayAddress.replace(/\/p2p\/[A-Za-z0-9]+$/, ''))
      // Connectivity to a relay does not imply that the worker has reserved
      // an inbound circuit. Explicitly listen through the approved relay.
      await libp2p.dial(relay, { signal: AbortSignal.timeout(15_000) })
      const manager = libp2p.components?.transportManager
      if (!manager) throw new Error('Worker relay transport manager unavailable')
      await manager.listen([relay.encapsulate('/p2p-circuit')])
    }
    if (publicDiscovery) await publishSelfAnnouncement()
    return libp2p
  } catch (error) {
    try {
      await libp2p.stop()
    } catch {
      // Preserve the original relay startup error.
    }
    throw error
  }
}
