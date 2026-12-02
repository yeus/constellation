import assert from 'node:assert/strict'
import test from 'node:test'
import { peerIdFromString } from '@libp2p/peer-id'

import {
  createPeerLinkCapability,
  createPeerLinkOfferRegistry,
  createPeerLinkUrl,
  decodePeerLinkFragment,
  encodePeerLinkFragment,
  parsePeerLinkUrl,
  PEER_LINK_MAX_FRAGMENT_LENGTH,
} from './peerLink.ts'

const peerId = peerIdFromString('12D3KooWFc4cbGfvd123MK8DqpXDMNdLhWCKbihty6kpStgx6tkz')
const address = `/ip4/127.0.0.1/tcp/4001/p2p/${peerId.toString()}`
const make = (overrides: Partial<Parameters<typeof createPeerLinkCapability>[0]> = {}) =>
  createPeerLinkCapability({
    kind: 'example/offered-payload',
    sourcePeerId: peerId.toString(),
    addresses: [address],
    expiresAt: Date.now() + 60_000,
    randomBytes: (length) => new Uint8Array(length).fill(7),
    ...overrides,
  })

void test('peer-link fragments round-trip through a URL', () => {
  const capability = make()
  const url = createPeerLinkUrl('https://app.example/preset/example?old=1', capability)
  assert.equal(url.includes('?old=1'), false)
  assert.deepEqual(parsePeerLinkUrl(url, Date.now()), capability)
})

void test('peer-link fragments reject malformed, oversized and expired values', () => {
  const capability = make()
  const fragment = encodePeerLinkFragment(capability)
  assert.throws(() => decodePeerLinkFragment(fragment.slice(0, -1)), /malformed|base64|Invalid/i)
  assert.throws(
    () => decodePeerLinkFragment('a'.repeat(PEER_LINK_MAX_FRAGMENT_LENGTH + 1)),
    /too large/i,
  )
  assert.throws(
    () => decodePeerLinkFragment(fragment, capability.expiresAt ?? Date.now()),
    /expired/i,
  )
})

void test('peer-link registry consumes each offer once and enforces the secret', () => {
  let now = 1_000
  const registry = createPeerLinkOfferRegistry<{ value: string }>({ now: () => now })
  const capability = make({ now })
  registry.register({ capability, payload: { value: 'signed template' } })
  assert.deepEqual(
    registry.redeem({
      linkId: capability.linkId,
      kind: capability.kind,
      secret: capability.secret,
      requesterPeerId: 'viewer',
    }),
    { value: 'signed template' },
  )
  assert.throws(
    () =>
      registry.redeem({
        linkId: capability.linkId,
        kind: capability.kind,
        secret: capability.secret,
        requesterPeerId: 'viewer',
      }),
    /already been used/i,
  )
  const second = make({ now, linkId: 'AAAAAAAAAAAAAAAAAAAAAA' })
  registry.register({ capability: second, payload: { value: 'second' } })
  assert.throws(
    () =>
      registry.redeem({
        linkId: second.linkId,
        kind: second.kind,
        secret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        requesterPeerId: 'viewer',
      }),
    /invalid/i,
  )
  now = second.expiresAt!
  assert.throws(
    () =>
      registry.redeem({
        linkId: second.linkId,
        kind: second.kind,
        secret: second.secret,
        requesterPeerId: 'viewer',
      }),
    /expired/i,
  )
})
