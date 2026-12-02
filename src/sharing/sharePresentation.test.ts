import assert from 'node:assert/strict'
import test from 'node:test'
import {
  connectionStateLabel,
  endedReasonLabel,
  followStatusLabel,
  hasNewShareRecipient,
  mergeShareSummaries,
  precisionLabel,
} from './sharePresentation.ts'
import type { ShareSummary } from './sharingContracts.ts'

test('background presence replaces duplicate foreground summaries without hiding distinct shares', () => {
  const share: ShareSummary = {
    shareId: 'synthetic-return-share',
    url: 'https://example.test/',
    precision: 'approximate',
    battery: 'balanced',
    network: 'always',
    expiresAt: null,
    viewerCount: 0,
  }
  const background = { ...share, viewerCount: 1, recipientPeerId: 'synthetic-original-peer' }
  assert.deepEqual(
    mergeShareSummaries([share, { ...share, shareId: 'synthetic-other' }], [background]),
    [background, { ...share, shareId: 'synthetic-other' }],
  )
})

test('QR dismissal follows a new approval request for its own link only', () => {
  const previous = { shares: [], pendingViewerApprovals: [] }
  const next = {
    shares: [],
    pendingViewerApprovals: [{ shareId: 'synthetic-link-a', peerId: 'synthetic-viewer' }],
  }
  assert.equal(hasNewShareRecipient('synthetic-link-a', previous, next), true)
  assert.equal(hasNewShareRecipient('synthetic-link-b', previous, next), false)
  assert.equal(hasNewShareRecipient('synthetic-link-a', next, next), false)
})

test('QR dismissal detects automatic admission and ignores routine presence updates', () => {
  const previous = { shares: [{ shareId: 'synthetic-link-a', viewerCount: 0 }] }
  const admitted = { shares: [{ shareId: 'synthetic-link-a', viewerCount: 1 }] }
  assert.equal(hasNewShareRecipient('synthetic-link-a', previous, admitted), true)
  assert.equal(hasNewShareRecipient('synthetic-link-b', previous, admitted), false)
  assert.equal(hasNewShareRecipient('synthetic-link-a', admitted, admitted), false)
  assert.equal(hasNewShareRecipient('synthetic-link-a', admitted, previous), false)
})

test('QR dismissal detects a new peer even when a polled viewer count stays the same', () => {
  const previous = {
    shares: [
      {
        shareId: 'synthetic-link',
        viewerCount: 1,
        viewers: [{ peerId: 'synthetic-old', fingerprint: 'synthetic-old', lastSeenAt: 1 }],
      },
    ],
  }
  const next = {
    shares: [
      {
        shareId: 'synthetic-link',
        viewerCount: 1,
        viewers: [{ peerId: 'synthetic-new', fingerprint: 'synthetic-new', lastSeenAt: 2 }],
      },
    ],
  }
  assert.equal(hasNewShareRecipient('synthetic-link', previous, next), true)
  assert.equal(
    hasNewShareRecipient('synthetic-link', next, {
      ...next,
      shares: [
        { ...next.shares[0]!, viewers: [{ ...next.shares[0]!.viewers[0]!, lastSeenAt: 3 }] },
      ],
    }),
    false,
  )
})

test('precision labels name the chosen area without changing the wire values', () => {
  assert.equal(precisionLabel('exact'), 'Exact')
  assert.equal(precisionLabel('approximate'), 'Neighbourhood')
  assert.equal(precisionLabel('very-coarse'), 'City')
})

test('ended reasons read as sentences instead of raw codes', () => {
  assert.equal(endedReasonLabel('stopped'), 'Stopped on this device')
  assert.equal(endedReasonLabel('revoked'), 'Revoked')
  assert.equal(endedReasonLabel('expired'), 'Expired')
  assert.equal(endedReasonLabel('disconnected'), 'Disconnected')
  assert.equal(endedReasonLabel('error'), 'Connection error')
  assert.equal(endedReasonLabel('cancelled'), 'Cancelled')
})

test('follow and connection states have one display label each', () => {
  assert.equal(followStatusLabel('live'), 'Live')
  assert.equal(followStatusLabel('unavailable'), 'Not connected')
  assert.equal(followStatusLabel('approval-pending'), 'Waiting for sender approval')
  assert.equal(followStatusLabel('denied'), 'Access not approved')
  assert.equal(connectionStateLabel('offline'), 'P2P idle')
  assert.equal(connectionStateLabel('connecting'), 'Connecting')
  assert.equal(connectionStateLabel('online'), 'P2P online')
  assert.equal(connectionStateLabel('error'), 'Connection error')
})
