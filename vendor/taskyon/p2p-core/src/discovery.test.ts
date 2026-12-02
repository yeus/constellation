import assert from 'node:assert/strict'
import test from 'node:test'

import { multiaddr } from '@multiformats/multiaddr'
import { discoveryAddressPinsPeer, parseDiscoveryAnnouncement } from './discovery.ts'

const now = 1_800_000_000_000
const peerId = '12D3KooWAcceptedRelayClaimRequiresNoiseDialPin'
const valid = {
  peerId,
  multiaddrs: ['/ip4/127.0.0.1/tcp/4001'],
  publishedAt: now,
  subnetworkTokens: ['tydisc:' + 'a'.repeat(64)],
}
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))

void test('untrusted discovery announcements are strictly bounded and validated', () => {
  assert.deepEqual(parseDiscoveryAnnouncement(encode(valid), now), valid)
  const malformed = [
    null,
    {},
    { ...valid, peerId: '' },
    { ...valid, peerId: '../private/path' },
    { ...valid, publishedAt: now - 86400000 },
    { ...valid, publishedAt: now + 86400000 },
    { ...valid, publishedAt: 'now' },
    { ...valid, multiaddrs: 'not-an-array' },
    { ...valid, multiaddrs: Array(100).fill('/ip4/127.0.0.1/tcp/4001') },
    { ...valid, multiaddrs: ['http://untrusted.example'] },
    { ...valid, subnetworkTokens: null },
    { ...valid, subnetworkTokens: [42] },
    { ...valid, subnetworkTokens: ['owner-grant'] },
    { ...valid, authority: { role: 'controller' } },
  ]
  for (const candidate of malformed) {
    assert.equal(parseDiscoveryAnnouncement(encode(candidate), now), null)
  }
  assert.equal(parseDiscoveryAnnouncement(new Uint8Array(100_000), now), null)
  assert.equal(parseDiscoveryAnnouncement(new Uint8Array([0xff]), now), null)
})
void test('only canonical destination-pinned multiaddrs may be auto-dialed', () => {
  const pinned = '12D3KooWHixmmWebFT8V1y6B9PBPbcQgY3sTj8KNEgvVY8V6Ckc3'
  const matching = multiaddr(`/ip4/127.0.0.1/tcp/37053/p2p/${pinned}`)
  assert.equal(discoveryAddressPinsPeer(matching, pinned), true)
  assert.equal(discoveryAddressPinsPeer(matching, '12D3KooWOtherPeer'), false)
  assert.equal(discoveryAddressPinsPeer(multiaddr('/ip4/127.0.0.1/tcp/37053'), pinned), false)
})
