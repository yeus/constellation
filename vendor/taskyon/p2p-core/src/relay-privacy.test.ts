import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { describeRelayConnection } from './relay.ts'

test('relay connection diagnostics omit remote address, peer and connection identifiers', () => {
  const connection = {
    id: 'connection-secret',
    direction: 'inbound',
    status: 'open',
    remotePeer: { toString: () => 'peer-secret' },
    remoteAddr: { toString: () => '/ip4/192.0.2.123/tcp/42042' },
    timeline: { open: 100 },
  }
  const diagnostics = JSON.stringify(describeRelayConnection(connection))
  assert.deepEqual(JSON.parse(diagnostics), { direction: 'inbound', status: 'open' })
  for (const secret of ['192.0.2.123', 'peer-secret', 'connection-secret', '100']) {
    assert.ok(!diagnostics.includes(secret))
  }
})

test('public relay does not enable verbose libp2p or log IP addresses on inbound attempts', () => {
  const source = readFileSync(new URL('./relay.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /enable\('libp2p:\*'\)/)
  assert.doesNotMatch(source, /log\.warn\(`Inbound connect attempt from \$\{host\}`\)/)
  assert.doesNotMatch(source, /log\.warn\(`Blocking reservation from banned peer \$\{str\}`\)/)
})
