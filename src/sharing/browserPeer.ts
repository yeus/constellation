import {
  ensureRelayReservation,
  startBrowserLibp2p,
  type BrowserLibp2pNode,
} from '@taskyon/p2p-core/browser'
import { PRIMARY_RELAY_WS_MULTIADDR } from '@taskyon/p2p-core/constants'
import { createLibp2pMessagePort } from '@taskyon/p2p-core/messagePort'
import type { Connection, PrivateKey, Stream } from '@libp2p/interface'
import { multiaddr } from '@multiformats/multiaddr'

export const createProtocolMessagePort = <Message>(
  stream: Stream,
  parse: (value: unknown) => Message,
) =>
  createLibp2pMessagePort<Message, Message>(
    stream,
    {
      encode: (message) => new TextEncoder().encode(JSON.stringify(message)),
      decode: (bytes) => parse(JSON.parse(new TextDecoder().decode(bytes))),
    },
    {
      maxMessageBytes: 8_192,
      maxPendingMessages: 32,
    },
  )

const configuredRelays = (): string[] => {
  const value = import.meta.env?.VITE_CONSTELLATION_RELAY_ADDRS
  const addresses = value
    ?.split(',')
    .map((address: string) => address.trim())
    .filter(Boolean)
  return addresses?.length ? addresses : [PRIMARY_RELAY_WS_MULTIADDR]
}

/**
 * A share link names the source's stable private peer ID and predictable
 * circuit addresses, not a transient reservation or currently connected socket.
 * Reachability is verified asynchronously after the link has been persisted.
 */
export const offlineShareAddresses = (
  sourcePeerId: string,
  relays: readonly string[] = configuredRelays(),
): string[] =>
  relays
    .filter((relay) => !relay.includes('/p2p-circuit'))
    .map((relay) =>
      /\/p2p\/[^/]+$/.test(relay) ? `${relay}/p2p-circuit/p2p/${sourcePeerId}` : relay,
    )
    .slice(0, 4)

/**
 * Saved capabilities can advertise a relay identity from an earlier relay
 * process. Keep those addresses as hints, but append the current configured
 * relay hints so a restarted relay does not permanently strand a saved link.
 */
export const shareDialAddresses = (
  addresses: readonly string[],
  sourcePeerId: string,
  relays: readonly string[] = configuredRelays(),
): string[] => [...new Set([...addresses, ...offlineShareAddresses(sourcePeerId, relays)])]

export const reachableRelayAddresses = (
  addresses: readonly string[],
  connectedRelayAddress: string,
): string[] =>
  addresses.filter(
    (address) =>
      (address.startsWith(`${connectedRelayAddress}/p2p-circuit/p2p/`) ||
        address.startsWith(`${connectedRelayAddress}/p2p-circuit/webrtc/p2p/`)) &&
      !address.includes('/p2p-circuit/p2p-circuit'),
  )

const waitForReachabilityAddresses = async (
  node: BrowserLibp2pNode,
  relayAddress: string | undefined,
): Promise<string[]> => {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const addresses = node.getMultiaddrs().map((address) => address.toString())
    const reachable = relayAddress ? reachableRelayAddresses(addresses, relayAddress) : []
    if (reachable.length > 0) return reachable.slice(0, 4)
    await new Promise((resolve) => window.setTimeout(resolve, 100))
  }
  return []
}

export class UnreachablePeerError extends Error {
  constructor() {
    super('No reachable P2P address is available.')
    this.name = 'UnreachablePeerError'
  }
}

// One transient relay reservation failure should not abort sharing. The
// failing attempt has already stopped its libp2p node before this is called;
// do not retry identity, permission, or protocol failures.
export const retryUnreachablePeerStart = async <Result>(
  start: () => Promise<Result>,
): Promise<Result> => {
  try {
    return await start()
  } catch (error) {
    if (!(error instanceof UnreachablePeerError)) throw error
  }
  await new Promise((resolve) => setTimeout(resolve, 250))
  return start()
}

export const requireReachablePeer = async <Node extends Pick<BrowserLibp2pNode, 'stop'>>(
  node: Node,
  addresses: string[],
): Promise<string[]> => {
  if (addresses.length > 0) return addresses
  await node.stop()
  throw new UnreachablePeerError()
}

/**
 * A socket can look open after Doze or a network change although the relay dropped it.
 * One ping is far cheaper than a new node, handshake and reservation for every link.
 */
export const relayStillReachable = async (
  node: Pick<BrowserLibp2pNode, 'getMultiaddrs' | 'getConnections' | 'services'>,
  timeoutMs = 5_000,
): Promise<boolean> => {
  const relays = new Set(
    node
      .getMultiaddrs()
      .map((address) => /\/p2p\/([^/]+)\/p2p-circuit/.exec(address.toString())?.[1]),
  )
  const connection = node
    .getConnections()
    .find(({ status, remotePeer }) => status === 'open' && relays.has(remotePeer.toString()))
  if (!connection) return false
  try {
    await node.services.ping.ping(connection.remotePeer, {
      signal: AbortSignal.timeout(timeoutMs),
    })
    return true
  } catch {
    return false
  }
}

const RELAY_CONNECT_TIMEOUT_MS = 10_000

/**
 * Private capability peers never join public discovery and choose relays themselves.
 * libp2p pings every connection each 10 s and yamux keeps its own 30 s keepalive by
 * default, which keeps mobile radios awake; authenticated sessions already detect loss
 * through their own heartbeat, so pings run every five minutes and yamux is quiet.
 */
export const privateBrowserPeerOptions = (privateKey: PrivateKey | undefined) => ({
  logNamespaces: '',
  privateKey,
  publicDiscovery: false,
  relayAddrs: [],
  connectionMonitor: { pingInterval: 300_000 },
  muxerKeepAliveIntervalMs: 0,
})

const startPrivateBrowserPeerOnce = async (
  privateKey?: PrivateKey,
): Promise<{
  node: BrowserLibp2pNode
  addresses: string[]
}> => {
  const node = await startBrowserLibp2p(privateBrowserPeerOptions(privateKey))
  let reservedRelay: string | undefined
  for (const address of configuredRelays()) {
    try {
      const connection = await node.dial(multiaddr(address), {
        signal: AbortSignal.timeout(RELAY_CONNECT_TIMEOUT_MS),
      })
      const connectedRelayAddress = connection.remoteAddr.toString()
      if (await ensureRelayReservation(node, multiaddr(connectedRelayAddress))) {
        reservedRelay = connectedRelayAddress
        break
      }
    } catch {
      // The next configured relay may still provide reachability.
    }
  }
  const addresses = await waitForReachabilityAddresses(node, reservedRelay)
  return { node, addresses: await requireReachablePeer(node, addresses) }
}
export const startPrivateBrowserPeer = (privateKey?: PrivateKey) =>
  retryUnreachablePeerStart(() => startPrivateBrowserPeerOnce(privateKey))

export const orderShareAddresses = (addresses: readonly string[]): string[] =>
  [...addresses].sort((left, right) => {
    const rank = (address: string) =>
      address.includes('/p2p-circuit/webrtc') ? 2 : address.includes('/p2p-circuit') ? 1 : 0
    return rank(left) - rank(right)
  })

// An overall deadline must not be consumed by one stalled connection before
// the remaining advertised paths are tried. Only callers requesting a per-attempt
// budget get a derived signal; other dials preserve their original signal.
const runDialAttempt = async (
  open: (signal?: AbortSignal) => Promise<Stream>,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<Stream> => {
  if (timeoutMs === undefined) return open(signal)
  const controller = new AbortController()
  const abort = () => controller.abort(signal?.reason)
  if (signal?.aborted) abort()
  else signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(
    () => controller.abort(new Error('Stream dial attempt timed out.')),
    timeoutMs,
  )
  try {
    return await open(controller.signal)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

export const dialShareStream = async (
  node: Pick<BrowserLibp2pNode, 'dialProtocol'> & Partial<Pick<BrowserLibp2pNode, 'dial'>>,
  addresses: readonly string[],
  protocol: string | string[],
  connections: readonly Connection[] = [],
  signal?: AbortSignal,
  attemptTimeoutMs?: number,
  expectedSourcePeerId?: string,
): Promise<Stream> => {
  const ordered = orderShareAddresses(addresses)
  let lastError: unknown
  for (const connection of [...connections].sort(
    (left, right) => Number(right.direct) - Number(left.direct),
  )) {
    try {
      return await runDialAttempt(
        (attemptSignal) =>
          connection.newStream(protocol, {
            runOnLimitedConnection: true,
            ...(attemptSignal ? { signal: attemptSignal } : {}),
          }),
        signal,
        attemptTimeoutMs,
      )
    } catch (error) {
      if (signal?.aborted) throw error
      lastError = error
    }
  }
  for (const address of ordered) {
    try {
      return await runDialAttempt(
        async (attemptSignal) => {
          let target = address
          // Offline-created links may contain a relay dial hint without its
          // peer ID. Resolve that identity at connection time, never at link creation.
          if (
            expectedSourcePeerId &&
            !address.includes('/p2p/') &&
            !address.includes('/p2p-circuit')
          ) {
            if (!node.dial) throw new Error('Relay dialing is unavailable.')
            const relay = await node.dial(multiaddr(address), {
              ...(attemptSignal ? { signal: attemptSignal } : {}),
            })
            const connected = relay.remoteAddr.toString()
            const relayAddress = /\/p2p\/[^/]+$/.test(connected)
              ? connected
              : `${connected}/p2p/${relay.remotePeer.toString()}`
            target = `${relayAddress}/p2p-circuit/p2p/${expectedSourcePeerId}`
          }
          return node.dialProtocol(multiaddr(target), protocol, {
            runOnLimitedConnection: true,
            ...(attemptSignal ? { signal: attemptSignal } : {}),
          })
        },
        signal,
        attemptTimeoutMs,
      )
    } catch (error) {
      if (signal?.aborted) throw error
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('No share address was reachable.')
}
