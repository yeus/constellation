import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'

// Lockfile gate for the open JavaScript Dependabot advisories recorded on 2026-11-29.
// This covers every resolved version, including transitive workspace dependencies.
const lock = fs.readFileSync('yarn.lock', 'utf8')
const installed = [...lock.matchAll(/^"([^"\n]+)":\n {2}version: ([^\n]+)/gm)].flatMap(
  ([, descriptors, version]) =>
    descriptors.split(', ').map((descriptor) => ({
      name: descriptor.slice(0, descriptor.lastIndexOf('@npm:')),
      version,
    })),
)

const compare = (left, right) => {
  const a = left.split('.').map(Number)
  const b = right.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return Math.sign(a[i] - b[i])
  }
  return 0
}

for (const { name, lower, fixed } of [
  { name: 'minimatch', lower: '7.0.0', fixed: '11.0.1' },
  { name: 'undici', lower: '8.0.0', fixed: '8.12.2' },
  { name: 'postcss-selector-parser', lower: '0.0.0', fixed: '6.1.5' },
  { name: 'source-map-js', lower: '1.0.0', fixed: '1.2.2' },
  { name: '@vue/server-renderer', lower: '0.0.0', fixed: '3.5.42' },
  { name: 'zod', lower: '0.0.0', fixed: '4.6.6' },
  { name: 'esbuild', lower: '0.27.3', fixed: '0.28.1' },
]) {
  test(`${name} resolves outside the Dependabot vulnerable range`, () => {
    const entries = installed.filter((entry) => entry.name === name)
    assert.ok(entries.length, `${name} must be represented in yarn.lock`)
    for (const entry of entries) {
      assert.ok(
        compare(entry.version, lower) < 0 || compare(entry.version, fixed) >= 0,
        `${name}@${entry.version} remains vulnerable (fixed: ${fixed})`,
      )
    }
  })
}
