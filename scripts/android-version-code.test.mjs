import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { androidTauriConfig, androidVersionCode } from './android-version-code.mjs'

test('Android version codes monotonically order alpha, RC and stable releases', () => {
  const versions = [
    '0.1.5-alpha.1',
    '0.1.5-alpha.99',
    '0.1.5-rc.1',
    '0.1.5-rc.3',
    '0.1.5-rc.4',
    '0.1.5',
    '0.1.6-alpha.1',
    '0.2.0-rc.1',
    '0.2.0',
    '1.0.0-alpha.1',
    '1.0.0',
  ]
  const codes = versions.map(androidVersionCode)
  assert.deepEqual(
    [...codes].sort((a, b) => a - b),
    codes,
  )
  assert.equal(new Set(codes).size, versions.length)
  assert.equal(androidVersionCode('0.1.5-rc.4'), 105504)
  assert.deepEqual(androidTauriConfig('0.1.5'), {
    bundle: { android: { versionCode: 105900 } },
  })
})

test('rejects unsupported prerelease and out-of-range Android codes', () => {
  for (const version of [
    '0.1.5-dev',
    '0.1.5-beta.1',
    '0.1.5-rc.0',
    '0.1.5-rc.100',
    '0.100.0',
    '0.1.100',
    '211.0.0',
    '1.2.3-rc.999',
  ]) {
    assert.throws(() => androidVersionCode(version))
  }
})

test('CLI emits a Tauri config override', () => {
  const output = execFileSync(
    process.execPath,
    ['scripts/android-version-code.mjs', '0.1.5-rc.4'],
    {
      encoding: 'utf8',
    },
  )
  assert.deepEqual(JSON.parse(output), androidTauriConfig('0.1.5-rc.4'))
})
