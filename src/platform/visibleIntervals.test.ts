import assert from 'node:assert/strict'
import test from 'node:test'

import { createVisibleIntervals } from './visibleIntervals.ts'

const fakeTimers = () => {
  let nextId = 1
  const active = new Map<number, { run: () => void; periodMs: number }>()
  return {
    active,
    timers: {
      setInterval: (run: () => void, periodMs: number) => {
        const id = nextId++
        active.set(id, { run, periodMs })
        return id
      },
      clearInterval: (id: number) => void active.delete(id),
    },
  }
}

test('visible intervals repeat only while started', () => {
  const { active, timers } = fakeTimers()
  const calls: string[] = []
  const intervals = createVisibleIntervals(timers, [
    { run: () => calls.push('fast'), periodMs: 1_000 },
    { run: () => calls.push('slow'), periodMs: 5_000 },
  ])
  intervals.start()
  assert.deepEqual(calls, [])
  ;[...active.values()].forEach((entry) => entry.run())
  assert.deepEqual(calls, ['fast', 'slow'])
  assert.deepEqual(
    [...active.values()].map((entry) => entry.periodMs),
    [1_000, 5_000],
  )
  intervals.stop()
  assert.equal(active.size, 0)
})

test('starting twice does not duplicate timers and stopping is idempotent', () => {
  const { active, timers } = fakeTimers()
  const intervals = createVisibleIntervals(timers, [{ run: () => undefined, periodMs: 1_000 }])
  intervals.start()
  intervals.start()
  assert.equal(active.size, 1)
  intervals.stop()
  intervals.stop()
  assert.equal(active.size, 0)
})

test('a disposed controller never starts timers again', () => {
  const { active, timers } = fakeTimers()
  let calls = 0
  const intervals = createVisibleIntervals(timers, [{ run: () => calls++, periodMs: 1_000 }])
  intervals.dispose()
  intervals.start()
  assert.equal(active.size, 0)
  assert.equal(calls, 0)
})
