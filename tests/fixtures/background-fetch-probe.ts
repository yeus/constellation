import { createSharingRuntime, type SharingRuntimeState } from '../../src/sharing/sharingRuntime.ts'
import { createBrowserLocationSource, type BrowserPosition } from '../../src/location/browser.ts'
import { createShareDraft } from '../../src/shareDraft.ts'
import type { PrivateState } from '../../src/sharing/privateStore.ts'
import type { FollowingMode } from '../../src/sharing/sharingContracts.ts'

const syntheticPosition = (timestamp: number): BrowserPosition => ({
  timestamp,
  coords: { latitude: 40, longitude: 20, accuracy: 12, altitude: null, heading: null, speed: null },
})

const createStore = () => {
  let saved: PrivateState | undefined
  return {
    load: async () => structuredClone(saved),
    save: async (state: PrivateState) => {
      saved = structuredClone(state)
    },
  }
}

const observeRuntime = (runtime: ReturnType<typeof createSharingRuntime>) => {
  let current!: SharingRuntimeState
  runtime.subscribe((state) => {
    current = state
  })
  const until = async (label: string, predicate: (state: SharingRuntimeState) => boolean) => {
    const deadline = Date.now() + 20_000
    while (!predicate(current)) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${label}`)
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    return current
  }
  return { runtime, state: () => current, until }
}

const createHiddenSource = () => {
  let refreshes = 0
  const location = createBrowserLocationSource({
    sourceId: 'synthetic-source',
    geolocation: {
      // A sleeping phone last knew its location ten minutes ago.
      watchPosition: (receive) => {
        receive(syntheticPosition(Date.now() - 600_000))
        return 1
      },
      clearWatch: () => undefined,
      getCurrentPosition: (receive) => {
        refreshes += 1
        setTimeout(() => receive(syntheticPosition(Date.now())), 500)
      },
    },
  })
  return {
    ...observeRuntime(createSharingRuntime(location, undefined, createStore())),
    refreshes: () => refreshes,
  }
}

const createViewer = (store: ReturnType<typeof createStore>, mode: FollowingMode) => {
  const location = createBrowserLocationSource({ sourceId: 'viewer', geolocation: undefined })
  const viewer = observeRuntime(createSharingRuntime(location, undefined, store, 'local', 'manual'))
  const dials: string[] = []
  viewer.runtime.subscribeFollowDials((outcome) => dials.push(outcome))
  viewer.runtime.setFollowingMode(mode)
  return { ...viewer, dials }
}

/** Exercises the production runtimes over the local relay, without a clock mock. */
export const probeBackgroundFetch = async () => {
  const source = createHiddenSource()
  const store = createStore()
  let viewer = createViewer(store, 'fetch')
  const viewers = () => source.state().shares[0]!.viewerCount
  try {
    const share = await source.runtime.createShare({
      ...createShareDraft(),
      publication: 'background',
      requireViewerApproval: false,
    })
    source.runtime.setVisible(false, false)
    // The first contact finds an outdated location, so it must wait for the refreshed one.
    await viewer.runtime.acceptShare(share.url, { saved: true })
    await source.until('fetching viewer left', () => viewers() === 0)
    const { following, received } = viewer.state()
    const observation = received[0]?.observation
    const fetch = {
      connected: following[0]!.connected,
      reachable: following[0]!.status !== 'unavailable',
      fresh: Boolean(observation && Date.now() - observation.capturedAt < 60_000),
      refreshes: source.refreshes(),
    }
    await viewer.runtime.stop()

    viewer = createViewer(store, 'fetch')
    await viewer.runtime.initialize()
    await viewer.until('saved follow fetched', () => viewer.dials.includes('succeeded'))
    await source.until('second fetch left', () => viewers() === 0)
    viewer.runtime.sweep()
    await new Promise((resolve) => setTimeout(resolve, 500))
    const idleAfterFetch = viewer.dials.filter((outcome) => outcome === 'started').length === 1

    viewer.runtime.setFollowingMode('live')
    await viewer.until('live stream', (state) => state.following[0]!.connected)
    const liveStream = await source.until('live viewer', () => viewers() === 1).then(() => true)
    viewer.runtime.setFollowingMode('fetch')
    await source.until('live viewer left', () => viewers() === 0)
    await viewer.runtime.stop()

    await source.runtime.setPaused(true)
    viewer = createViewer(store, 'fetch')
    const pausedAt = Date.now()
    await viewer.runtime.initialize()
    await viewer.until('paused fetch', () => viewer.dials.includes('succeeded'))
    const paused = {
      status: viewer.state().following[0]!.status,
      withoutWaiting: Date.now() - pausedAt < 15_000,
    }
    return { fetch, idleAfterFetch, liveStream, paused }
  } finally {
    await viewer.runtime.stop()
    await source.runtime.stop()
  }
}
