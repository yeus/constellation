import type { ShareDraft } from '../shareDraft.ts'
import { bytesToBase64Url } from './encoding.ts'
import type { SessionEvent, SourceSession, SourceShare } from './sharingContracts.ts'

export const LOCATION_SENSOR_ID = 'location'
export const DESCRIPTOR_REVISION = 'constellation-location-v1'
export const HEARTBEAT_INTERVAL_MS = 10_000
// A hidden source keeps a background follow on one liveness message per minute;
// its own 5-minute tick and the admission heartbeat keep the NAT mapping alive.
export const BACKGROUND_HEARTBEAT_INTERVAL_MS = 60_000
// Three and a half missed heartbeats mean the viewer is gone.
export const HEARTBEAT_TIMEOUT_FACTOR = 3.5
export const MAX_ACTIVE_SESSIONS = 128
export const MAX_REMEMBERED_VIEWER_PEERS = MAX_ACTIVE_SESSIONS
export const MAX_REDEEMED_NONCES_PER_SHARE = 1_024
export const MAX_PENDING_VIEWER_APPROVALS_PER_SHARE = 128

/**
 * Delay before the next attempt after consecutive failures: doubling from the
 * base delay, capped, with +/-20% jitter so devices do not retry in lockstep.
 */
export const retryBackoffMs = (options: {
  failures: number
  baseMs: number
  maxMs: number
  random: number
}): number => {
  const exponent = Math.max(0, Math.min(options.failures - 1, 30))
  const delay = Math.min(options.maxMs, options.baseMs * 2 ** exponent)
  return Math.round(delay * (0.8 + 0.4 * options.random))
}

export const sessionSweepReason = (
  expiresAt: number | null,
  lastHeartbeatAt: number,
  now: number,
  heartbeatIntervalMs = HEARTBEAT_INTERVAL_MS,
): 'expired' | 'heartbeat-timeout' | undefined => {
  if (expiresAt !== null && now >= expiresAt) return 'expired'
  if (now - lastHeartbeatAt > heartbeatTimeoutMs(heartbeatIntervalMs)) return 'heartbeat-timeout'
  return undefined
}

export const heartbeatTimeoutMs = (heartbeatIntervalMs: number): number =>
  Math.round(heartbeatIntervalMs * HEARTBEAT_TIMEOUT_FACTOR)

/**
 * A hidden source serves background follows at the slow cadence until a viewer holds
 * an active-viewing lease; a visible source always uses the responsive interval.
 */
export const sourceHeartbeatIntervalMs = (options: {
  readonly visible: boolean
  readonly sessions: Iterable<{ readonly activeViewingUntil?: number }>
  readonly now: number
}): number =>
  options.visible ||
  [...options.sessions].some((session) => (session.activeViewingUntil ?? 0) > options.now)
    ? HEARTBEAT_INTERVAL_MS
    : BACKGROUND_HEARTBEAT_INTERVAL_MS

/**
 * A viewer heartbeats fast enough to renew its lease while it is actively viewing. Every
 * other follow uses the slow cadence when the source promised to accept it (protocol 4).
 * Older sources may drop a viewer after 35 s, so their advertised interval is binding.
 */
export const followHeartbeatDelayMs = (
  heartbeatIntervalMs: number,
  activelyViewing: boolean,
  acceptsSlowHeartbeat: boolean,
): number => {
  if (activelyViewing) return Math.min(heartbeatIntervalMs, HEARTBEAT_INTERVAL_MS)
  return acceptsSlowHeartbeat ? BACKGROUND_HEARTBEAT_INTERVAL_MS : heartbeatIntervalMs
}

/** Hidden viewers fetch at the default location cadence, on every second native tick. */
export const BACKGROUND_FETCH_INTERVAL_MS = 600_000
/** Retries grow from one five-minute tick to three while a sender stays unreachable. */
export const BACKGROUND_FOLLOW_RETRY = { baseMs: 300_000, maxMs: 900_000 }
/** A tick this close to the due time counts as due; otherwise the wait doubles. */
const FETCH_TICK_SLACK_MS = 120_000
/** A source refreshes a location older than this; a fetching viewer waits for the result. */
export const FETCH_MAX_LOCATION_AGE_MS = 300_000
/** Slightly longer than the native 20 s one-shot location timeout. */
export const FETCH_WAIT_MS = 25_000

export const followFetchDue = (options: {
  readonly now: number
  readonly fetchedAt?: number
  readonly retryAt?: number
}): boolean =>
  options.now + FETCH_TICK_SLACK_MS >=
  Math.max(
    options.retryAt ?? 0,
    options.fetchedAt === undefined ? 0 : options.fetchedAt + BACKGROUND_FETCH_INTERVAL_MS,
  )

/** A follow between two background fetches is healthy although it holds no stream. */
export const followReachable = (
  follow: { readonly connected: boolean; readonly fetchedAt?: number },
  now: number,
): boolean =>
  follow.connected ||
  (follow.fetchedAt !== undefined && now - follow.fetchedAt < BACKGROUND_FETCH_INTERVAL_MS * 2.5)

/**
 * The source tolerates the slow cadence for a session unless its latest authenticated
 * heartbeat says the viewer is actively viewing. The rate is re-evaluated on every
 * heartbeat, so a source and viewer that change visibility never inherit a stale value.
 */
export const sessionHeartbeatIntervalMs = (viewing: boolean | undefined): number =>
  viewing === true ? HEARTBEAT_INTERVAL_MS : BACKGROUND_HEARTBEAT_INTERVAL_MS

/** The initial subscription is the only place the viewer can declare viewing in advance. */
export const shouldSendInitialViewingHeartbeat = (
  isV3: boolean,
  activeViewingShareId: string | null,
  shareId: string,
): boolean => isV3 && activeViewingShareId === shareId

/**
 * Subscribing sends the last known observation either way. A visible source or an actively
 * viewing viewer also asks for a fresh fix; a background fetch does so only when the last
 * observation is outdated, because a hidden source does not sample between fetches.
 */
export const subscribeShouldRefresh = (options: {
  readonly visible: boolean
  readonly paused: boolean
  readonly activeViewingUntil?: number
  /** Set by the initial viewing heartbeat that precedes the first subscription. */
  readonly viewingRequestedAt?: number
  readonly latestCapturedAt?: number
  readonly now: number
}): boolean =>
  !options.paused &&
  (options.visible ||
    options.latestCapturedAt === undefined ||
    options.now - options.latestCapturedAt >= FETCH_MAX_LOCATION_AGE_MS ||
    (options.activeViewingUntil ?? 0) > options.now ||
    (options.viewingRequestedAt !== undefined &&
      options.viewingRequestedAt <= options.now &&
      options.now - options.viewingRequestedAt < 25_000))

export const appendSessionEvent = (
  events: readonly SessionEvent[],
  event: SessionEvent,
): readonly SessionEvent[] => [...events, event].slice(-32)

// After cryptographic redemption, replace only sessions from the same
// authenticated peer. A reconnect must not consume an extra viewer slot,
// and no other identity may displace an existing recipient.
export const admitAuthenticatedSession = <Session extends { peerId: string }>(
  sessions: Set<Session>,
  incoming: Session,
  capacity: number,
): { accepted: boolean; replaced: Session[] } => {
  const replaced = [...sessions].filter(
    (existing) => existing !== incoming && existing.peerId === incoming.peerId,
  )
  if (!sessions.has(incoming) && !replaced.length && sessions.size >= capacity)
    return { accepted: false, replaced: [] }
  replaced.forEach((existing) => sessions.delete(existing))
  sessions.add(incoming)
  return { accepted: true, replaced }
}

export const claimSingleRecipient = async (
  share: { approvedPeerId?: string; claimPending?: boolean },
  peerId: string,
  persistClaim: () => Promise<void>,
): Promise<'claimed' | 'pending' | 'denied'> => {
  if (share.approvedPeerId && share.approvedPeerId !== peerId) return 'denied'
  if (share.claimPending) return 'pending'
  if (share.approvedPeerId === peerId) return 'claimed'
  share.approvedPeerId = peerId
  share.claimPending = true
  try {
    await persistClaim()
    return 'claimed'
  } catch (error) {
    share.approvedPeerId = undefined
    throw error
  } finally {
    share.claimPending = false
  }
}

export const viewerFingerprint = async (shareId: string, peerId: string): Promise<string> => {
  const input = new TextEncoder().encode(`${shareId}:${peerId}`)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input))
  return bytesToBase64Url(digest.slice(0, 6))
}

export const randomToken = (bytes = 16): string =>
  bytesToBase64Url(crypto.getRandomValues(new Uint8Array(bytes)))

export const capacityFor = (draft: ShareDraft): number =>
  Math.min(
    draft.viewerCapacity === 'unlimited' ? MAX_ACTIVE_SESSIONS : draft.viewerCapacity,
    MAX_ACTIVE_SESSIONS,
  )

export const rememberRedeemedNonce = (
  nonces: Set<string>,
  nonce: string,
  maximum = MAX_REDEEMED_NONCES_PER_SHARE,
): void => {
  nonces.add(nonce)
  while (nonces.size > maximum) {
    const oldest = nonces.values().next().value
    if (oldest === undefined) return
    nonces.delete(oldest)
  }
}

export const requireAuthorized = (
  session: SourceSession,
  share: SourceShare | undefined,
): SourceShare => {
  if (!share || !session.sessionId) throw new Error('Share access denied.')
  if (share.capability.expiresAt !== null && Date.now() >= share.capability.expiresAt) {
    throw new Error('Share access denied.')
  }
  return share
}
