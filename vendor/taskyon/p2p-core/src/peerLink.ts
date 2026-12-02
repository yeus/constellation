import { decode as decodeMsgpack, encode as encodeMsgpack } from '@msgpack/msgpack'
import { peerIdFromString } from '@libp2p/peer-id'
import { multiaddr } from '@multiformats/multiaddr'
import { defineFrpServiceProtocol } from '@taskyon/protocol'
import { z } from 'zod'

/** A peer-link capability is a bearer invitation to request one bounded payload. */
export const PEER_LINK_VERSION = 1 as const
export const PEER_LINK_MAX_FRAGMENT_LENGTH = 2_048
export const PEER_LINK_FRAGMENT_PREFIX = 'peer-link='
export const PEER_LINK_HANDOFF_PROTOCOL = '/taskyon/peer-link-handoff/1.0.0' as const

const MAX_PACKED_BYTES = 1_536
const MAX_ADDRESSES = 4
const linkIdPattern = /^[A-Za-z0-9_-]{22}$/
const secretPattern = /^[A-Za-z0-9_-]{43}$/

const bytesToBase64Url = (value: Uint8Array): string => {
  let binary = ''
  for (const byte of value) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
}

const base64UrlToBytes = (value: string): Uint8Array => {
  if (!/^[A-Za-z0-9_-]*$/u.test(value)) throw new TypeError('Peer link is not canonical base64url.')
  const padding = '='.repeat((4 - (value.length % 4)) % 4)
  const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/') + padding)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

export const peerLinkCapabilitySchema = z
  .strictObject({
    version: z.literal(PEER_LINK_VERSION),
    kind: z.string().trim().min(1).max(64),
    linkId: z.string().regex(linkIdPattern),
    secret: z.string().regex(secretPattern),
    sourcePeerId: z.string().min(1).max(256),
    addresses: z.array(z.string().min(1).max(512)).min(1).max(MAX_ADDRESSES),
    expiresAt: z.number().int().positive().safe().nullable(),
    payloadHash: z
      .string()
      .regex(/^sha256:[A-Za-z0-9_-]{43}$/u)
      .nullable(),
  })
  .describe('A generic peer-to-peer link capability.')

export type PeerLinkCapability = z.infer<typeof peerLinkCapabilitySchema>

const assertPeerAddress = (address: string, sourcePeerId: string): void => {
  try {
    peerIdFromString(sourcePeerId)
  } catch {
    throw new TypeError('Peer link source peer ID is invalid.')
  }
  try {
    multiaddr(address)
  } catch {
    throw new TypeError('Peer link address is invalid.')
  }
}

export const validatePeerLinkCapability = (
  value: unknown,
  now = Date.now(),
): PeerLinkCapability => {
  const capability = peerLinkCapabilitySchema.parse(value)
  assertPeerAddress(capability.addresses[0]!, capability.sourcePeerId)
  if (capability.expiresAt !== null && now >= capability.expiresAt)
    throw new Error('Peer link has expired.')
  return capability
}

const randomBytes = (length: number): Uint8Array => {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  return bytes
}

export const createPeerLinkCapability = (input: {
  kind: string
  sourcePeerId: string
  addresses: readonly string[]
  expiresAt: number | null
  payloadHash?: string | null
  now?: number
  linkId?: string
  secret?: string
  randomBytes?: (length: number) => Uint8Array
}): PeerLinkCapability => {
  const generator = input.randomBytes ?? randomBytes
  const capability = peerLinkCapabilitySchema.parse({
    version: PEER_LINK_VERSION,
    kind: input.kind,
    linkId: input.linkId ?? bytesToBase64Url(generator(16)),
    secret: input.secret ?? bytesToBase64Url(generator(32)),
    sourcePeerId: input.sourcePeerId,
    addresses: [...input.addresses],
    expiresAt: input.expiresAt,
    payloadHash: input.payloadHash ?? null,
  })
  return validatePeerLinkCapability(capability, input.now ?? Date.now())
}

const packCapability = (capability: PeerLinkCapability): Uint8Array => {
  const bytes = encodeMsgpack([
    capability.version,
    capability.kind,
    capability.linkId,
    base64UrlToBytes(capability.secret),
    capability.sourcePeerId,
    capability.addresses,
    capability.expiresAt,
    capability.payloadHash,
  ])
  if (bytes.byteLength > MAX_PACKED_BYTES)
    throw new RangeError('Peer link capability is too large.')
  return bytes
}

const unpackCapability = (bytes: Uint8Array): unknown => {
  if (bytes.byteLength > MAX_PACKED_BYTES)
    throw new RangeError('Peer link capability is too large.')
  let value: unknown
  try {
    value = decodeMsgpack(bytes)
  } catch {
    throw new TypeError('Peer link capability is malformed.')
  }
  if (!Array.isArray(value) || value.length !== 8)
    throw new TypeError('Peer link capability is malformed.')
  const [version, kind, linkId, secret, sourcePeerId, addresses, expiresAt, payloadHash] = value
  if (!(secret instanceof Uint8Array)) throw new TypeError('Peer link capability is malformed.')
  return {
    version,
    kind,
    linkId,
    secret: bytesToBase64Url(secret),
    sourcePeerId,
    addresses,
    expiresAt,
    payloadHash,
  }
}

export const encodePeerLinkFragment = (capability: PeerLinkCapability): string => {
  const parsed = validatePeerLinkCapability(capability)
  const fragment = bytesToBase64Url(packCapability(parsed))
  if (fragment.length > PEER_LINK_MAX_FRAGMENT_LENGTH)
    throw new RangeError('Peer link is too large for a shareable fragment.')
  return fragment
}

export const decodePeerLinkFragment = (fragment: string, now = Date.now()): PeerLinkCapability => {
  if (fragment.length > PEER_LINK_MAX_FRAGMENT_LENGTH)
    throw new RangeError('Peer link is too large for a shareable fragment.')
  return validatePeerLinkCapability(unpackCapability(base64UrlToBytes(fragment)), now)
}

export const createPeerLinkUrl = (baseUrl: string, capability: PeerLinkCapability): string => {
  const url = new URL(baseUrl)
  url.search = ''
  url.hash = PEER_LINK_FRAGMENT_PREFIX + encodePeerLinkFragment(capability)
  return url.href
}

export const parsePeerLinkUrl = (value: string, now = Date.now()): PeerLinkCapability => {
  const url = new URL(value)
  const fragment = url.hash.startsWith(`#${PEER_LINK_FRAGMENT_PREFIX}`)
    ? url.hash.slice(`#${PEER_LINK_FRAGMENT_PREFIX}`.length)
    : ''
  if (!fragment) throw new TypeError('URL does not contain a peer link.')
  return decodePeerLinkFragment(decodeURIComponent(fragment), now)
}

export const peerLinkRedemptionSchema = z.strictObject({
  linkId: z.string().regex(linkIdPattern),
  kind: z.string().trim().min(1).max(64),
  secret: z.string().regex(secretPattern),
  requesterPeerId: z.string().min(1).max(256),
})

export const peerLinkHandoffProtocol = defineFrpServiceProtocol({
  service: 'peerLinkHandoff',
  id: 'dev.taskyon.peer-link-handoff',
  version: '1',
  commands: {
    redeem: {
      request: peerLinkRedemptionSchema,
      response: z.strictObject({
        kind: z.string().trim().min(1).max(64),
        payload: z.unknown(),
      }),
      defaultTimeoutMs: 15_000,
    },
  },
})

export type PeerLinkRedemptionRequest = z.input<typeof peerLinkRedemptionSchema>

export type PeerLinkOffer<T> = {
  capability: PeerLinkCapability
  payload: T
}

/** In-memory one-use offer registry. A caller owns persistence and transport. */
export const createPeerLinkOfferRegistry = <T>(
  options: {
    now?: () => number
    maxOffers?: number
  } = {},
) => {
  const now = options.now ?? Date.now
  const maxOffers = options.maxOffers ?? 32
  const offers = new Map<string, PeerLinkOffer<T>>()
  const used = new Set<string>()

  const register = (offer: PeerLinkOffer<T>): void => {
    const capability = validatePeerLinkCapability(offer.capability, now())
    if (offers.size + used.size >= maxOffers)
      throw new Error('Too many peer-link offers are pending.')
    if (offers.has(capability.linkId) || used.has(capability.linkId))
      throw new Error('Peer link is already registered or used.')
    offers.set(capability.linkId, { ...offer, capability })
  }

  const redeem = (request: PeerLinkRedemptionRequest): T => {
    const parsed = peerLinkRedemptionSchema.parse(request)
    if (used.has(parsed.linkId)) throw new Error('Peer link has already been used.')
    const offer = offers.get(parsed.linkId)
    if (
      !offer ||
      offer.capability.kind !== parsed.kind ||
      offer.capability.secret !== parsed.secret
    )
      throw new Error('Peer link is invalid or no longer available.')
    if (offer.capability.expiresAt !== null && now() >= offer.capability.expiresAt) {
      offers.delete(parsed.linkId)
      throw new Error('Peer link has expired.')
    }
    used.add(parsed.linkId)
    offers.delete(parsed.linkId)
    return offer.payload
  }

  const revoke = (linkId: string): boolean => offers.delete(linkId)
  const clear = (): void => {
    offers.clear()
    used.clear()
  }
  const pending = (): readonly PeerLinkCapability[] =>
    [...offers.values()].map((offer) => offer.capability)

  return { register, redeem, revoke, clear, pending }
}
