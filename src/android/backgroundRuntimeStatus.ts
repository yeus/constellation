import type { AndroidBackgroundStatus } from './backgroundSharing.ts'
import type { BrowserLocationState } from '../location/browser.ts'
import type { NetworkDiagnostics, SharingRuntimeState } from '../sharing/sharingRuntime.ts'

export const backgroundRuntimeStatus = (
  state: SharingRuntimeState | undefined,
  diagnostics: NetworkDiagnostics,
  location: BrowserLocationState,
  failureMessage?: string,
): AndroidBackgroundStatus & { readonly endNotificationCount: number } => {
  const shares = state?.shares ?? []
  const endNotificationCount = state?.endNotifications.length ?? 0
  return {
    sharingBehavior: state?.sharingBehavior,
    paused: state?.paused ?? false,
    state:
      failureMessage !== undefined
        ? 'error'
        : shares.length
          ? 'sharing'
          : state?.peerStatus === 'error'
            ? 'error'
            : endNotificationCount
              ? 'stopped'
              : 'starting',
    endNotificationCount,
    peerStatus: state?.peerStatus ?? diagnostics.peerStatus,
    diagnostics,
    shares,
    returnOffers: state?.returnOffers ?? [],
    approvedReturnLinks: state?.approvedReturnLinks ?? [],
    peerNamePreferences: state?.peerNamePreferences ?? [],
    deviceComparisons: state?.deviceComparisons ?? [],
    pendingViewerApprovals: state?.pendingViewerApprovals ?? [],
    stoppedViewers: state?.stoppedViewers ?? [],
    oldSharing: (state?.oldSharing ?? []).filter(
      (record): record is typeof record & { reason: 'revoked' | 'expired' } =>
        record.reason !== 'stopped',
    ),
    location,
    message: failureMessage ?? state?.message ?? '',
  }
}

/**
 * Runtime sweeps publish every 10 seconds. Each native status message drives
 * policy, persistence and notification work, so unchanged messages are dropped.
 * Every sender of one message kind must share the same poster.
 */
export const createChangedOnlyPoster = (send: (encoded: string) => void) => {
  let lastEncoded: string | undefined
  return (message: unknown): boolean => {
    const encoded = JSON.stringify(message)
    if (encoded === lastEncoded) return false
    lastEncoded = encoded
    send(encoded)
    return true
  }
}
