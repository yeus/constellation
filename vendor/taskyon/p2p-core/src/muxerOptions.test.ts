import assert from 'node:assert/strict'
import test from 'node:test'

import { yamuxKeepAliveOptions } from './muxerOptions.ts'

void test('yamux keeps the library keepalive default unless a caller sets an interval', () => {
  assert.deepEqual(yamuxKeepAliveOptions(), {})
  assert.deepEqual(yamuxKeepAliveOptions(45_000), { keepAliveInterval: 45_000 })
})

void test('a zero keepalive interval disables the yamux keepalive instead of pinging twice a second', () => {
  assert.deepEqual(yamuxKeepAliveOptions(0), { enableKeepAlive: false })
})
