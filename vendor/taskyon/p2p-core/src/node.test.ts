import assert from 'node:assert/strict'
import test from 'node:test'
import { pureJsCrypto } from '@chainsafe/libp2p-noise'
import { noiseCryptoOptions } from './node'

void test('noise keeps its native cipher path when the runtime provides chacha20-poly1305', () => {
  assert.deepEqual(noiseCryptoOptions(['aes-256-gcm', 'chacha20-poly1305']), {})
})

void test('noise uses pure-JS crypto when the runtime lacks chacha20-poly1305', () => {
  // Without that cipher libp2p-noise would otherwise fail
  // with "Unknown cipher" on the first frame of 1200 bytes or more.
  assert.equal(noiseCryptoOptions(['aes-256-gcm']).crypto, pureJsCrypto)
})
