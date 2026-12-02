import assert from 'node:assert/strict'
import test from 'node:test'

import { startNodeLibp2p, type NodeLibp2pNode } from './node.ts'
import { createPeerLinkCapability, createPeerLinkOfferRegistry } from './peerLink.ts'
import { createPeerLinkServer, redeemPeerLink } from './peerLinkTransport.ts'

const waitForAddress = async (node: NodeLibp2pNode): Promise<string> => {
  for (let attempt = 0; attempt < 100; attempt++) {
    const address = node
      .getMultiaddrs()
      .map((value) => value.toString())
      .find((value) => value.includes('/tcp/') && value.includes('/p2p/'))
    if (address) return address
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('Test peer did not expose a dialable address.')
}

void test('peer-link handoff carries one bounded payload over a real libp2p stream', async () => {
  const serverNode = await startNodeLibp2p({
    listenAddrs: ['/ip4/127.0.0.1/tcp/0'],
    publicDiscovery: false,
  })
  const clientNode = await startNodeLibp2p({
    listenAddrs: ['/ip4/127.0.0.1/tcp/0'],
    publicDiscovery: false,
  })
  const registry = createPeerLinkOfferRegistry<{ signedTemplate: string }>()
  const server = await createPeerLinkServer({ node: serverNode, registry })
  try {
    const address = await waitForAddress(serverNode)
    const capability = createPeerLinkCapability({
      kind: 'example/offered-payload',
      sourcePeerId: serverNode.peerId.toString(),
      addresses: [address],
      expiresAt: Date.now() + 60_000,
    })
    registry.register({ capability, payload: { signedTemplate: 'signed-json' } })
    const response = await redeemPeerLink<{ signedTemplate: string }>({
      node: clientNode,
      capability,
      timeoutMs: 10_000,
    })
    assert.deepEqual(response, {
      kind: 'example/offered-payload',
      payload: { signedTemplate: 'signed-json' },
    })
  } finally {
    await server.stop()
    await clientNode.stop()
    await serverNode.stop()
  }
})

void test('peer-link redemption fails closed when no address is reachable', async () => {
  const node = await startNodeLibp2p({
    listenAddrs: ['/ip4/127.0.0.1/tcp/0'],
    publicDiscovery: false,
  })
  try {
    const capability = createPeerLinkCapability({
      kind: 'example/offered-payload',
      sourcePeerId: node.peerId.toString(),
      addresses: ['/ip4/127.0.0.1/tcp/1/p2p/12D3KooWFc4cbGfvd123MK8DqpXDMNdLhWCKbihty6kpStgx6tkz'],
      expiresAt: Date.now() + 60_000,
    })
    await assert.rejects(redeemPeerLink({ node, capability, timeoutMs: 500 }))
  } finally {
    await node.stop()
  }
})
