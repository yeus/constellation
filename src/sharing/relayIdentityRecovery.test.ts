import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { noise } from '@chainsafe/libp2p-noise'
import { yamux } from '@chainsafe/libp2p-yamux'
import { circuitRelayServer, circuitRelayTransport } from '@libp2p/circuit-relay-v2'
import { generateKeyPair } from '@libp2p/crypto/keys'
import { identify } from '@libp2p/identify'
import { disable } from '@libp2p/logger'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { tcp } from '@libp2p/tcp'
import { createLibp2p } from 'libp2p'

import { dialShareStream, shareDialAddresses } from './browserPeer.ts'

const PROTOCOL = '/constellation/relay-recovery-test/1.0.0'

const createRelay = async (port = 0) => {
  const relay = await createLibp2p({
    addresses: { listen: [`/ip4/127.0.0.1/tcp/${port}`] },
    transports: [tcp()],
    connectionEncrypters: [noise()],
    streamMuxers: [yamux()],
    services: {
      identify: identify(),
      relay: circuitRelayServer({
        reservations: { maxReservations: 50, reservationTtl: 60_000 },
        hopTimeout: 10_000,
      }),
    },
  })
  const address = relay.getMultiaddrs().find((entry) => entry.toString().includes('/tcp/'))
  if (!address) throw new Error('Relay has no TCP listen address.')
  return { relay, address: address.toString() }
}

const withoutRelayPeerId = (address: string): string => address.replace(/\/p2p\/[^/]+$/, '')

const createNode = async (
  privateKey: Awaited<ReturnType<typeof generateKeyPair>>,
  listen: readonly string[] = [],
) =>
  createLibp2p({
    privateKey,
    addresses: { listen: [...listen] },
    transports: [tcp(), circuitRelayTransport()],
    connectionEncrypters: [noise()],
    streamMuxers: [yamux()],
    services: { identify: identify() },
  })

test(
  'a saved link recovers through a current relay hint after the relay identity changes',
  { timeout: 20_000 },
  async (t) => {
    disable()
    t.mock.method(console, 'log', () => undefined)
    t.mock.method(console, 'warn', () => undefined)
    t.mock.method(console, 'error', () => undefined)

    const relayA = await createRelay()
    const sourceKey = await generateKeyPair('Ed25519')
    const sourcePeerId = peerIdFromPrivateKey(sourceKey).toString()

    let source: Awaited<ReturnType<typeof createNode>> | undefined
    let viewer: Awaited<ReturnType<typeof createNode>> | undefined
    let relayB: Awaited<ReturnType<typeof createRelay>> | undefined

    try {
      source = await createNode(sourceKey, [`${relayA.address}/p2p-circuit`])
      await source.handle(PROTOCOL, async (stream) => {
        await stream.close()
      })

      const oldAddress = `${relayA.address}/p2p-circuit/p2p/${sourcePeerId}`
      const relayPort = Number(relayA.address.match(/\/tcp\/(\d+)/)?.[1])
      if (!Number.isSafeInteger(relayPort) || relayPort < 1) throw new Error('Relay port missing.')
      await relayA.relay.stop()

      // Rebind the same host and port with a fresh relay identity.
      relayB = await createRelay(relayPort)
      const currentHint = withoutRelayPeerId(relayB.address)

      await source.stop()
      source = await createNode(sourceKey, [`${relayB.address}/p2p-circuit`])
      await source.handle(PROTOCOL, async (stream) => {
        await stream.close()
      })

      const reservationDeadline = Date.now() + 5_000
      while (!source.getMultiaddrs().some((entry) => entry.toString().includes('/p2p-circuit'))) {
        if (Date.now() >= reservationDeadline)
          throw new Error('Source relay reservation timed out.')
        await delay(50)
      }

      viewer = await createNode(await generateKeyPair('Ed25519'))
      await assert.rejects(
        dialShareStream(viewer, [oldAddress], PROTOCOL, [], undefined, 1_500, sourcePeerId),
      )

      const stream = await dialShareStream(
        viewer,
        shareDialAddresses([oldAddress], sourcePeerId, [currentHint]),
        PROTOCOL,
        [],
        undefined,
        5_000,
        sourcePeerId,
      )
      assert.equal(stream.protocol, PROTOCOL)
      await stream.close()
    } finally {
      await Promise.allSettled([viewer?.stop(), relayB?.relay.stop()])
      await Promise.allSettled([source?.stop()])
      await Promise.allSettled([relayA.relay.stop()])
    }
  },
)
