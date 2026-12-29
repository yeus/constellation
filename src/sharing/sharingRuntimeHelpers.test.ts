import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BACKGROUND_FOLLOW_RETRY,
  followFetchDue,
  followReachable,
  BACKGROUND_HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_INTERVAL_MS,
  followHeartbeatDelayMs,
  heartbeatTimeoutMs,
  retryBackoffMs,
  sessionHeartbeatIntervalMs,
  sessionSweepReason,
  shouldSendInitialViewingHeartbeat,
  sourceHeartbeatIntervalMs,
  subscribeShouldRefresh,
} from './sharingRuntimeHelpers.ts'

const policy = { baseMs: 10_000, maxMs: 300_000 }

test('retry backoff doubles from the base delay and stops at the cap', () => {
  const middle = 0.5 // no jitter at the midpoint
  assert.equal(retryBackoffMs({ ...policy, failures: 1, random: middle }), 10_000)
  assert.equal(retryBackoffMs({ ...policy, failures: 2, random: middle }), 20_000)
  assert.equal(retryBackoffMs({ ...policy, failures: 5, random: middle }), 160_000)
  assert.equal(retryBackoffMs({ ...policy, failures: 6, random: middle }), 300_000)
  assert.equal(retryBackoffMs({ ...policy, failures: 60, random: middle }), 300_000)
})

test('retry backoff spreads devices by at most twenty percent', () => {
  assert.equal(retryBackoffMs({ ...policy, failures: 1, random: 0 }), 8_000)
  assert.equal(retryBackoffMs({ ...policy, failures: 1, random: 1 }), 12_000)
  assert.equal(retryBackoffMs({ ...policy, failures: 60, random: 1 }), 360_000)
})

test('a first attempt without failures uses the base delay', () => {
  assert.equal(retryBackoffMs({ ...policy, failures: 0, random: 0.5 }), 10_000)
})

const heartbeatNow = 1_000

test('a hidden source slows background follows unless a viewer is actively viewing', () => {
  const visible = { visible: true, sessions: [], now: heartbeatNow }
  const hidden = { ...visible, visible: false }
  assert.equal(sourceHeartbeatIntervalMs(visible), HEARTBEAT_INTERVAL_MS)
  assert.equal(sourceHeartbeatIntervalMs(hidden), BACKGROUND_HEARTBEAT_INTERVAL_MS)
  assert.equal(
    sourceHeartbeatIntervalMs({
      ...hidden,
      sessions: [{ activeViewingUntil: heartbeatNow + 1 }],
    }),
    HEARTBEAT_INTERVAL_MS,
  )
  assert.equal(
    sourceHeartbeatIntervalMs({
      ...hidden,
      sessions: [{ activeViewingUntil: heartbeatNow }],
    }),
    BACKGROUND_HEARTBEAT_INTERVAL_MS,
  )
})

test('session timeout scales with the negotiated heartbeat instead of the 10 s default', () => {
  assert.equal(heartbeatTimeoutMs(HEARTBEAT_INTERVAL_MS), 35_000)
  assert.equal(heartbeatTimeoutMs(BACKGROUND_HEARTBEAT_INTERVAL_MS), 210_000)
  assert.equal(sessionSweepReason(null, 0, 35_000), undefined)
  assert.equal(sessionSweepReason(null, 0, 35_001), 'heartbeat-timeout')
  assert.equal(sessionSweepReason(null, 0, 210_000, BACKGROUND_HEARTBEAT_INTERVAL_MS), undefined)
  assert.equal(
    sessionSweepReason(null, 0, 210_001, BACKGROUND_HEARTBEAT_INTERVAL_MS),
    'heartbeat-timeout',
  )
})

test('a v4 follow uses 60 s unless the viewer is actively viewing, whatever the redemption hint', () => {
  assert.equal(followHeartbeatDelayMs(BACKGROUND_HEARTBEAT_INTERVAL_MS, false, true), 60_000)
  // A source that was visible at redemption returns 10 s; a background viewer still slows down.
  assert.equal(followHeartbeatDelayMs(HEARTBEAT_INTERVAL_MS, false, true), 60_000)
  assert.equal(
    followHeartbeatDelayMs(BACKGROUND_HEARTBEAT_INTERVAL_MS, true, true),
    HEARTBEAT_INTERVAL_MS,
  )
  assert.equal(followHeartbeatDelayMs(HEARTBEAT_INTERVAL_MS, true, true), HEARTBEAT_INTERVAL_MS)
})

test('a follow never outlasts the 35 s timeout of a source released before protocol 4', () => {
  // v0.1.5 and v0.1.6-alpha.3 advertise 10 s and drop a viewer after 35 s of silence.
  const delay = followHeartbeatDelayMs(HEARTBEAT_INTERVAL_MS, false, false)
  assert.equal(delay, HEARTBEAT_INTERVAL_MS)
  assert.ok(delay < heartbeatTimeoutMs(HEARTBEAT_INTERVAL_MS))
  // A hidden v0.1.6-alpha.4 source advertises that it accepts 60 s itself.
  assert.equal(followHeartbeatDelayMs(BACKGROUND_HEARTBEAT_INTERVAL_MS, false, false), 60_000)
})

test('a background fetch runs every second five-minute tick and failures back off', () => {
  const now = 10_000_000
  const minutes = (count: number) => count * 60_000
  assert.equal(followFetchDue({ now }), true, 'a follow never fetched is due')
  assert.equal(followFetchDue({ now, fetchedAt: now - minutes(5) }), false)
  // The previous fetch finished some seconds after its own tick.
  assert.equal(followFetchDue({ now, fetchedAt: now - minutes(10) + 25_000 }), true)
  assert.equal(followFetchDue({ now, retryAt: now + minutes(5) }), false)
  const delays = [1, 2, 3, 9].map((failures) =>
    retryBackoffMs({ ...BACKGROUND_FOLLOW_RETRY, failures, random: 0.5 }),
  )
  assert.deepEqual(delays, [minutes(5), minutes(10), minutes(15), minutes(15)])
  // Jitter must never push the first retry past the next native tick.
  const latest = retryBackoffMs({ ...BACKGROUND_FOLLOW_RETRY, failures: 1, random: 1 })
  assert.equal(followFetchDue({ now: now + minutes(5), retryAt: now + 20_000 + latest }), true)
})

test('a finished fetch keeps a follow reachable until two later fetches were missed', () => {
  const now = 10_000_000
  assert.equal(followReachable({ connected: true }, now), true)
  assert.equal(followReachable({ connected: false }, now), false)
  assert.equal(followReachable({ connected: false, fetchedAt: now - 20 * 60_000 }, now), true)
  assert.equal(followReachable({ connected: false, fetchedAt: now - 26 * 60_000 }, now), false)
})

test('the source tolerance follows the latest authenticated viewing signal', () => {
  assert.equal(sessionHeartbeatIntervalMs(true), HEARTBEAT_INTERVAL_MS)
  assert.equal(sessionHeartbeatIntervalMs(false), BACKGROUND_HEARTBEAT_INTERVAL_MS)
  assert.equal(sessionHeartbeatIntervalMs(undefined), BACKGROUND_HEARTBEAT_INTERVAL_MS)
  // A viewing lease keeps 35 s detection; every other session tolerates the slow cadence.
  assert.equal(sessionSweepReason(null, 0, 35_000, sessionHeartbeatIntervalMs(true)), undefined)
  assert.equal(
    sessionSweepReason(null, 0, 35_001, sessionHeartbeatIntervalMs(true)),
    'heartbeat-timeout',
  )
  assert.equal(
    sessionSweepReason(null, 0, 210_001, sessionHeartbeatIntervalMs(false)),
    'heartbeat-timeout',
  )
})

test('only a v3 follow that is already actively viewing declares the initial heartbeat', () => {
  assert.equal(shouldSendInitialViewingHeartbeat(true, 'share-a', 'share-a'), true)
  assert.equal(shouldSendInitialViewingHeartbeat(false, 'share-a', 'share-a'), false)
  assert.equal(shouldSendInitialViewingHeartbeat(true, 'share-b', 'share-a'), false)
  assert.equal(shouldSendInitialViewingHeartbeat(true, null, 'share-a'), false)
})

test('a background subscribe refreshes an outdated location but reuses a recent one', () => {
  const now = 10_000_000
  const background = { visible: false, paused: false, now }
  assert.equal(subscribeShouldRefresh(background), true, 'no location was captured yet')
  assert.equal(subscribeShouldRefresh({ ...background, latestCapturedAt: now - 60_000 }), false)
  assert.equal(subscribeShouldRefresh({ ...background, latestCapturedAt: now - 300_000 }), true)
  assert.equal(subscribeShouldRefresh({ ...background, paused: true }), false)
})

test('a recent background location refreshes only for an actively viewing viewer', () => {
  const background = {
    visible: false,
    paused: false,
    now: heartbeatNow,
    latestCapturedAt: heartbeatNow,
  }
  assert.equal(subscribeShouldRefresh({ ...background, visible: true }), true)
  assert.equal(subscribeShouldRefresh(background), false)
  assert.equal(
    subscribeShouldRefresh({ ...background, activeViewingUntil: heartbeatNow + 1 }),
    true,
  )
  assert.equal(subscribeShouldRefresh({ ...background, activeViewingUntil: heartbeatNow }), false)
  assert.equal(subscribeShouldRefresh({ ...background, visible: true, paused: true }), false)
})

test('the initial viewing heartbeat qualifies the first subscription for a fresh fix', () => {
  const now = 100_000
  const background = { visible: false, paused: false, now, latestCapturedAt: now }
  assert.equal(subscribeShouldRefresh({ ...background, viewingRequestedAt: now - 1_000 }), true)
  assert.equal(subscribeShouldRefresh({ ...background, viewingRequestedAt: now - 25_000 }), false)
  assert.equal(subscribeShouldRefresh({ ...background, viewingRequestedAt: now + 1_000 }), false)
})
