import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'

// Lockfile gate for the Dependabot advisories recorded on 2026-11-29 and 2026-12-29.
// This covers every resolved version, including transitive workspace dependencies.
const lock = fs.readFileSync('yarn.lock', 'utf8')
const installed = [...lock.matchAll(/^"([^"\n]+)":\n {2}version: ([^\n]+)/gm)].flatMap(
  ([, descriptors, version]) =>
    descriptors.split(', ').map((descriptor) => ({
      name: descriptor.slice(0, descriptor.lastIndexOf('@npm:')),
      version,
    })),
)

const cargoLock = fs.readFileSync('src-tauri/Cargo.lock', 'utf8')
const installedCrates = [...cargoLock.matchAll(/^name = "([^"\n]+)"\nversion = "([^"\n]+)"/gm)].map(
  ([, name, version]) => ({ name, version }),
)

const compare = (left, right) => {
  const a = left.split('.').map(Number)
  const b = right.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return Math.sign(a[i] - b[i])
  }
  return 0
}

for (const { name, lower, fixed, source = installed } of [
  { name: 'tar', lower: '0.0.0', fixed: '8.0.2' },
  { name: 'cross-spawn', lower: '7.0.0', fixed: '7.1.1' },
  { name: 'ws', lower: '8.0.0', fixed: '8.23.0' },
  { name: 'vite', lower: '7.0.0', fixed: '7.3.8' },
  { name: 'minimatch', lower: '7.0.0', fixed: '11.0.8' },
  { name: 'undici', lower: '8.0.0', fixed: '8.12.2' },
  { name: 'postcss-selector-parser', lower: '0.0.0', fixed: '6.1.5' },
  { name: 'source-map-js', lower: '1.0.0', fixed: '1.2.2' },
  { name: '@vue/server-renderer', lower: '0.0.0', fixed: '3.5.42' },
  { name: 'zod', lower: '0.0.0', fixed: '4.6.6' },
  { name: 'esbuild', lower: '0.27.3', fixed: '0.28.1' },
  { name: 'cookie', lower: '0.14.0', fixed: '0.18.3', source: installedCrates },
  { name: 'glib', lower: '0.15.0', fixed: '0.20.0', source: installedCrates },
]) {
  test(`${name} resolves outside the Dependabot vulnerable range`, () => {
    const entries = source.filter((entry) => entry.name === name)
    assert.ok(entries.length, `${name} must be represented in its lockfile`)
    for (const entry of entries) {
      assert.ok(
        compare(entry.version, lower) < 0 || compare(entry.version, fixed) >= 0,
        `${name}@${entry.version} remains vulnerable (fixed: ${fixed})`,
      )
    }
  })
}
