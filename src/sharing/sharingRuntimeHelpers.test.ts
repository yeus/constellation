import assert from 'node:assert/strict'
import test from 'node:test'

import {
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

test('a follow uses 60 s unless the viewer is actively viewing, whatever the redemption hint', () => {
  assert.equal(followHeartbeatDelayMs(BACKGROUND_HEARTBEAT_INTERVAL_MS, false), 60_000)
  // A source that was visible at redemption returns 10 s; a background viewer still slows down.
  assert.equal(followHeartbeatDelayMs(HEARTBEAT_INTERVAL_MS, false), 60_000)
  assert.equal(
    followHeartbeatDelayMs(BACKGROUND_HEARTBEAT_INTERVAL_MS, true),
    HEARTBEAT_INTERVAL_MS,
  )
  assert.equal(followHeartbeatDelayMs(HEARTBEAT_INTERVAL_MS, true), HEARTBEAT_INTERVAL_MS)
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

test('a background subscribe refreshes only for an actively viewing viewer', () => {
  const background = { visible: false, paused: false, now: heartbeatNow }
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
  const background = { visible: false, paused: false, now }
  assert.equal(subscribeShouldRefresh({ ...background, viewingRequestedAt: now - 1_000 }), true)
  assert.equal(subscribeShouldRefresh({ ...background, viewingRequestedAt: now - 25_000 }), false)
  assert.equal(subscribeShouldRefresh({ ...background, viewingRequestedAt: now + 1_000 }), false)
})
