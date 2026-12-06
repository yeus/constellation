import type { BrowserLocationSource } from '../location/browser.ts'
import type { PrivateStateStore } from './privateStore.ts'
import {
  createSharingHelpers,
  heartbeatSweep,
  unsubscribeLocationObservation,
  unsubscribeLocationState,
  type SharingContext,
} from './sharingHelpers.ts'
import { createSharingState } from './sharingState.ts'

export type { SharingContext } from './sharingHelpers.ts'

export const createSharingContext = (
  locationSource: BrowserLocationSource,
  shareBaseUrl: string,
  store: PrivateStateStore | undefined,
  returnShareReceiver: 'local' | 'external',
  sweep: 'interval' | 'manual',
): SharingContext => {
  const state = createSharingState(locationSource, store)
  const ctx = {
    ...state,
    locationSource,
    shareBaseUrl,
    store,
    returnShareReceiver,
  } as SharingContext
  Object.assign(ctx, createSharingHelpers(ctx))
  // A background runtime is swept from the native five-minute tick instead of a
  // JavaScript interval that would wake the WebView between those ticks.
  ctx.heartbeatSweep = sweep === 'interval' ? heartbeatSweep(ctx) : 0
  ctx.unsubscribeLocationState = unsubscribeLocationState(ctx)
  ctx.unsubscribeLocationObservation = unsubscribeLocationObservation(ctx)
  return ctx
}
