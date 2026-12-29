import type { PeerStatus, ShareSummary } from '../sharing/sharingContracts.ts'

export const hasStalledDelivery = (
  shares: readonly {
    publication?: ShareSummary['publication']
    viewers?: readonly Pick<
      NonNullable<ShareSummary['viewers']>[number],
      'deliveryVerification' | 'pendingObservations' | 'pendingSince'
    >[]
  }[],
  now: number,
): boolean =>
  shares.some(
    (share) =>
      share.publication === 'background' &&
      share.viewers?.some(
        (viewer) =>
          viewer.deliveryVerification === 'supported' &&
          (viewer.pendingObservations ?? 0) > 0 &&
          viewer.pendingSince !== undefined &&
          now - viewer.pendingSince >= 90_000,
      ),
  )

export const shouldSignalIdleAfterShareUpdate = (
  previousShareCount: number,
  currentShareCount: number,
): boolean => previousShareCount > 0 && currentShareCount === 0

export const hasRecentAuthenticatedViewer = (
  shares: readonly {
    publication?: ShareSummary['publication']
    viewers?: readonly Pick<NonNullable<ShareSummary['viewers']>[number], 'lastSeenAt'>[]
  }[],
  now: number,
): boolean =>
  shares.some(
    (share) =>
      share.publication === 'background' &&
      share.viewers?.some(
        (viewer) =>
          viewer.lastSeenAt !== undefined &&
          now >= viewer.lastSeenAt &&
          now - viewer.lastSeenAt < 45_000,
      ),
  )

export const shouldAttemptTransportRecovery = (options: {
  readonly online: boolean
  readonly paused?: boolean
  readonly backgroundSources: number
  readonly now: number
  readonly stalled?: boolean
  readonly recentlyActive?: boolean
  readonly lastRecoveryAt: number | null
}): boolean =>
  options.online &&
  !options.paused &&
  options.backgroundSources > 0 &&
  (!options.recentlyActive || options.stalled === true) &&
  (options.lastRecoveryAt === null ||
    options.now - options.lastRecoveryAt >= (options.stalled ? 300_000 : 15_000))

export const receiverRecoveryOutcome = (
  follows: readonly { readonly connected: boolean }[],
): 'connected' | 'pending' =>
  follows.length > 0 && follows.every(({ connected }) => connected) ? 'connected' : 'pending'

type StallShare = Parameters<typeof hasStalledDelivery>[0][number]

export type BackgroundTickCommand = {
  readonly type: 'recover-background-sources'
  readonly online: true
  readonly stalled: true
}

/**
 * The native journal heartbeat drives every periodic background recovery, so the
 * runtime keeps no wake-up timer of its own between those five-minute ticks. Saved
 * follows are not listed here: the sweep on the same tick already contacts due ones.
 */
export const backgroundTickCommands = (options: {
  readonly online: boolean | undefined
  readonly shares: readonly StallShare[]
  readonly paused: boolean
  readonly peerStatus: PeerStatus | undefined
  readonly now: number
}): readonly BackgroundTickCommand[] => {
  if (!options.online || options.paused) return []
  const failed =
    options.peerStatus === 'error' &&
    options.shares.some((share) => share.publication === 'background')
  return failed || hasStalledDelivery(options.shares, options.now)
    ? [{ type: 'recover-background-sources', online: true, stalled: true }]
    : []
}

// Native reports a confirmed handoff or Doze exit. The radio is awake and earlier
// failures are outdated, so contact saved follows again, but not on every flap.
export const shouldAttemptReceiverRecovery = (options: {
  readonly online: boolean
  readonly savedFollows: number
  readonly now: number
  readonly lastRecoveryAt: number | null
}): boolean =>
  options.online &&
  options.savedFollows > 0 &&
  (options.lastRecoveryAt === null || options.now - options.lastRecoveryAt >= 120_000)
