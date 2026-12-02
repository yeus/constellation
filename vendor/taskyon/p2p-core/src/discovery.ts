export type DiscoverySecretInput = string | Uint8Array

export type DeriveDiscoveryTokenOptions = {
  namespace?: string
}

function toBytes(input: DiscoverySecretInput): Uint8Array {
  return typeof input === 'string' ? new TextEncoder().encode(input) : input
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

export async function deriveDiscoveryToken(
  secret: DiscoverySecretInput,
  opts: DeriveDiscoveryTokenOptions = {},
): Promise<string> {
  const namespace = opts.namespace ?? 'taskyon-subnetwork-discovery-v1'
  const secretBytes = toBytes(secret)
  const namespaced = new Uint8Array(secretBytes.length + namespace.length + 1)
  namespaced.set(new TextEncoder().encode(`${namespace}:`), 0)
  namespaced.set(secretBytes, namespace.length + 1)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', namespaced))
  return `tydisc:${toHex(digest)}`
}

export async function deriveDiscoveryTokens(
  secrets: DiscoverySecretInput[],
  opts: DeriveDiscoveryTokenOptions = {},
): Promise<string[]> {
  const tokens = await Promise.all(secrets.map((secret) => deriveDiscoveryToken(secret, opts)))
  return [...new Set(tokens)].sort()
}

export async function deriveSubnetworkMessageTopic(secret: DiscoverySecretInput): Promise<string> {
  const token = await deriveDiscoveryToken(secret, {
    namespace: 'taskyon-subnetwork-topic-v1',
  })
  return token.replace(/^tydisc:/, 'tynet:')
}

/** Public P2P discovery data is untrusted gossip, not an owner-signed grant. */
export type DiscoveryAnnouncement = {
  peerId: string
  multiaddrs: string[]
  publishedAt: number
  subnetworkTokens: string[]
}

/** Parse before touching any array or attempting outbound network dial.
 * This does not authenticate the publisher; Noise identity must be pinned at dial. */
export function parseDiscoveryAnnouncement(
  bytes: Uint8Array,
  now = Date.now(),
): DiscoveryAnnouncement | null {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > 32 * 1024)
    return null
  try {
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const value = parsed as Record<string, unknown>
    const fields = ['peerId', 'multiaddrs', 'publishedAt', 'subnetworkTokens']
    if (
      Object.keys(value).length !== fields.length ||
      !Object.keys(value).every((key) => fields.includes(key))
    )
      return null
    if (typeof value.peerId !== 'string' || !/^[A-Za-z0-9]{12,128}$/.test(value.peerId)) return null
    if (
      !Number.isSafeInteger(value.publishedAt) ||
      Math.abs((value.publishedAt as number) - now) > 10 * 60_000
    )
      return null
    if (
      !Array.isArray(value.multiaddrs) ||
      value.multiaddrs.length > 24 ||
      !value.multiaddrs.every(
        (addr: unknown) => typeof addr === 'string' && addr.startsWith('/') && addr.length <= 512,
      )
    )
      return null
    if (
      !Array.isArray(value.subnetworkTokens) ||
      value.subnetworkTokens.length > 32 ||
      !value.subnetworkTokens.every(
        (token: unknown) => typeof token === 'string' && /^tydisc:[0-9a-f]{64}$/.test(token),
      )
    )
      return null
    return value as DiscoveryAnnouncement
  } catch {
    return null
  }
}
/** Multiaddr v13 has no getPeerId() method. Only accept a canonical
 * destination /p2p/<peerId> suffix; Noise verifies that transport identity. */
export const discoveryAddressPinsPeer = (
  address: { toString(): string },
  peerId: string,
): boolean => /^[A-Za-z0-9]{12,128}$/.test(peerId) && address.toString().endsWith(`/p2p/${peerId}`)
