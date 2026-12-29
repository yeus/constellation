import type { LocationPrecision } from '../shareDraft.ts'
import type { FollowStatus, PeerStatus, ShareSummary } from './sharingContracts.ts'
import type { FollowTraceEvent } from './followTrace.ts'

// Display labels only: persisted keys, filter values and wire values keep their codes.
export const precisionLabel = (precision: LocationPrecision): string =>
  ({ exact: 'Exact', approximate: 'Neighbourhood', 'very-coarse': 'City' })[precision]

export const endedReasonLabel = (
  reason: 'stopped' | Extract<FollowTraceEvent, { type: 'closed' }>['reason'],
): string =>
  ({
    stopped: 'Stopped on this device',
    revoked: 'Revoked',
    expired: 'Expired',
    disconnected: 'Disconnected',
    error: 'Connection error',
    cancelled: 'Cancelled',
  })[reason]

export const followStatusLabel = (status: FollowStatus): string =>
  ({
    live: 'Live',
    delayed: 'Delayed',
    stale: 'Stale',
    expired: 'Expired',
    revoked: 'Revoked',
    unavailable: 'Not connected',
    paused: 'Paused by sender',
    'approval-pending': 'Waiting for sender approval',
    denied: 'Access not approved',
  })[status]

export const connectionStateLabel = (status: PeerStatus): string =>
  ({
    offline: 'P2P idle',
    connecting: 'Connecting',
    online: 'P2P online',
    error: 'Connection error',
  })[status]

// Android service presence is authoritative when a source share is handed over.
export const mergeShareSummaries = (
  foreground: readonly ShareSummary[],
  background: readonly ShareSummary[],
): ShareSummary[] => [
  ...new Map([...foreground, ...background].map((share) => [share.shareId, share])).values(),
]

export interface ShareContactState {
  readonly shares: readonly Pick<ShareSummary, 'shareId' | 'viewerCount' | 'viewers'>[]
  readonly pendingViewerApprovals?: readonly { shareId: string; peerId: string }[]
}

export const hasNewShareRecipient = (
  shareId: string,
  previous: ShareContactState,
  next: ShareContactState,
): boolean => {
  const newRequest = next.pendingViewerApprovals?.some(
    (request) =>
      request.shareId === shareId &&
      !previous.pendingViewerApprovals?.some(
        (old) => old.shareId === shareId && old.peerId === request.peerId,
      ),
  )
  if (newRequest) return true
  const currentShare = next.shares.find((share) => share.shareId === shareId)
  if (!currentShare || currentShare.viewerCount === 0) return false
  const previousShare = previous.shares.find((share) => share.shareId === shareId)
  if (currentShare.viewerCount > (previousShare?.viewerCount ?? 0)) return true
  return (
    currentShare.viewers?.some(
      (viewer) =>
        !previousShare?.viewers?.some(
          (old) => old.peerId === viewer.peerId && old.fingerprint === viewer.fingerprint,
        ),
    ) ?? false
  )
}
