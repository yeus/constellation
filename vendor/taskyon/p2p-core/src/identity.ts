import { generateKeyPairFromSeed } from '@libp2p/crypto/keys'
import type { PrivateKey } from '@libp2p/interface'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'

/** Stable transport identity from a persisted 32-byte seed. */
export async function transportKeyFromSeed(seed: Uint8Array): Promise<PrivateKey> {
  if (seed.byteLength !== 32) throw new RangeError('Transport seed must be 32 bytes')
  return generateKeyPairFromSeed('Ed25519', seed)
}

export function transportPeerId(key: PrivateKey): string {
  return peerIdFromPrivateKey(key).toString()
}
