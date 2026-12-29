import { createBrowserLocationSource } from '../location/browser.ts'
import {
  createSharingRuntime,
  type SharingRuntime,
  type SharingRuntimeState,
} from '../sharing/sharingRuntime.ts'
import type { PrivateState, PrivateStateStore } from '../sharing/privateStore.ts'
import { pruneFollowTrace, type FollowTraceEvent } from '../sharing/followTrace.ts'
import {
  FOLLOW_DIAL_FAILURE_REASONS,
  type FollowDialFailure,
  type FollowDialOutcome,
} from '../sharing/sharingContracts.ts'
import { HEARTBEAT_INTERVAL_MS } from '../sharing/sharingRuntimeHelpers.ts'

export interface BackgroundViewerSnapshot {
  readonly generation: number
  readonly dialFailures?: readonly {
    readonly sequence: number
    readonly reason: FollowDialFailure
  }[]
  readonly following: readonly {
    readonly shareId: string
    readonly status: SharingRuntimeState['following'][number]['status']
    readonly connected: boolean
    readonly lastLocationAt?: number
    readonly updatesReceived: number
    readonly traceEnabled?: boolean
    readonly trace?: readonly FollowTraceEvent[]
  }[]
  readonly received: SharingRuntimeState['received']
}

// The native ownership fence merges only these receiver-owned fields back
// into the full encrypted state. Never initialize outgoing shares in the
// unattended viewer, even when this device is also a location source.
export const viewerPrivateState = (stored: PrivateState): PrivateState => ({
  version: stored.version,
  privateKey: stored.privateKey,
  shares: [],
  followed: stored.followed,
  ...(stored.oldSeeing ? { oldSeeing: stored.oldSeeing } : {}),
  ...(stored.pendingStopNotices ? { pendingStopNotices: stored.pendingStopNotices } : {}),
  ...(stored.pendingReturns ? { pendingReturns: stored.pendingReturns } : {}),
})

export const backgroundViewerSnapshot = (
  generation: number,
  state: SharingRuntimeState,
  dialFailures: readonly {
    readonly sequence: number
    readonly reason: FollowDialFailure
  }[] = [],
): BackgroundViewerSnapshot => ({
  generation,
  ...(dialFailures.length ? { dialFailures } : {}),
  following: state.following
    .filter(
      ({ saved, status }) =>
        saved && status !== 'expired' && status !== 'revoked' && status !== 'denied',
    )
    .map(
      ({ shareId, status, connected, lastLocationAt, updatesReceived, traceEnabled, trace }) => ({
        shareId,
        status,
        connected,
        ...(lastLocationAt ? { lastLocationAt } : {}),
        updatesReceived,
        ...(traceEnabled ? { traceEnabled: true, trace: pruneFollowTrace(trace ?? []) } : {}),
      }),
    ),
  received: state.received.filter(({ shareId }) =>
    state.following.some(
      (entry) =>
        entry.saved &&
        entry.status !== 'expired' &&
        entry.status !== 'revoked' &&
        entry.status !== 'denied' &&
        entry.shareId === shareId,
    ),
  ),
})

export const createBackgroundViewer = (options: {
  readonly generation: number
  readonly store: PrivateStateStore
  readonly onState: (status: BackgroundViewerSnapshot) => void
  readonly onDial: (outcome: FollowDialOutcome) => void
  readonly visible: boolean
}): {
  setVisible: (visible: boolean) => void
  start: () => Promise<void>
  recover: () => Promise<void>
  stop: () => Promise<void>
  runtime: SharingRuntime
} => {
  const location = createBrowserLocationSource({
    sourceId: 'unattended-viewer-no-location-sensor',
    geolocation: undefined,
  })
  const restrictedStore: PrivateStateStore = {
    load: async () => {
      const stored = await options.store.load()
      if (!stored) throw new Error('A protected viewer identity is required.')
      return viewerPrivateState(stored)
    },
    save: async (state) => options.store.save(viewerPrivateState(state)),
  }
  const runtime = createSharingRuntime(location, undefined, restrictedStore, 'local', 'manual')
  runtime.setVisible(false, false)
  // The relay ends every stream after about two minutes. Only an open app needs a prompt
  // reconnect, so this timer never runs in the background.
  let liveSweep: number | undefined
  const setVisible = (visible: boolean) => {
    if (liveSweep !== undefined) window.clearInterval(liveSweep)
    liveSweep = visible
      ? window.setInterval(() => runtime.sweep(), HEARTBEAT_INTERVAL_MS)
      : undefined
    runtime.setFollowingMode(visible ? 'live' : 'fetch')
  }
  setVisible(options.visible)
  const unsubscribeDials = runtime.subscribeFollowDials(options.onDial)
  const unsubscribe = runtime.subscribe((state) => {
    const dialFailures = runtime
      .networkDiagnostics()
      .sessionEvents.flatMap(({ sequence, event }) => {
        const reason = FOLLOW_DIAL_FAILURE_REASONS.find(
          (candidate) => event === `follow-dial-failed-${candidate}`,
        )
        return reason ? [{ sequence, reason }] : []
      })
    options.onState(backgroundViewerSnapshot(options.generation, state, dialFailures))
  })
  return {
    runtime,
    start: () => runtime.initialize(),
    recover: () => runtime.recoverFollowing(),
    setVisible,
    stop: async () => {
      if (liveSweep !== undefined) window.clearInterval(liveSweep)
      unsubscribeDials()
      unsubscribe()
      await runtime.stop({ requireDurableState: true })
    },
  }
}
