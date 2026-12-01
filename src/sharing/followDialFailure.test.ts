import assert from 'node:assert/strict'
import test from 'node:test'

import type { SharingContext } from './sharingHelpers.ts'
import { followDialFailureReason, recordFollowDialFailure } from './sharingHelpers.ts'

test('classifies saved-link dial failures into stable redacted reasons', () => {
  assert.equal(followDialFailureReason(new Error('No share address was reachable.')), 'unreachable')
  assert.equal(
    followDialFailureReason(new Error('The location connection was lost.')),
    'unreachable',
  )
  assert.equal(followDialFailureReason(new Error('This location link expired.')), 'expired')
  assert.equal(
    followDialFailureReason(new Error('The sender revoked this location link.')),
    'revoked',
  )
  assert.equal(followDialFailureReason(new Error('The share invitation is malformed.')), 'invalid')
  assert.equal(followDialFailureReason(new Error('unexpected failure')), 'other')
  assert.equal(followDialFailureReason(new Error('unexpected'), { terminal: 'revoked' }), 'revoked')
})

test('records only reason changes and never includes peer or share identifiers', () => {
  const events: string[] = []
  const ctx = {
    followDialFailures: new Map(),
    recordSessionEvent: (event: string) => events.push(event),
  } as unknown as SharingContext

  recordFollowDialFailure(ctx)('private-share-id', 'unreachable')
  recordFollowDialFailure(ctx)('private-share-id', 'unreachable')
  recordFollowDialFailure(ctx)('private-share-id', 'invalid')
  recordFollowDialFailure(ctx)('private-share-id', 'unreachable')

  assert.deepEqual(events, [
    'follow-dial-failed-unreachable',
    'follow-dial-failed-invalid',
    'follow-dial-failed-unreachable',
  ])
  assert.equal(JSON.stringify(events).includes('private-share-id'), false)
  assert.equal(JSON.stringify(events).includes('/ip4/'), false)
})
