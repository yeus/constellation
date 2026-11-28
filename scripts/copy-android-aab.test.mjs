import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { androidAabCandidates, copyAndroidAab, verifyAndroidAab } from './copy-android-aab.mjs'

test('AAB signature check rejects unsigned archives even when jarsigner exits successfully', () => {
  assert.throws(() => verifyAndroidAab('/fixture.aab', () => 'jar is unsigned.'), /unsigned/)
  assert.throws(
    () =>
      verifyAndroidAab('/fixture.aab', () => {
        throw new Error('bad signature')
      }),
    /verification failed/,
  )
  assert.doesNotThrow(() => verifyAndroidAab('/fixture.aab', () => 'jar verified.'))
})

test('copies only a verified AAB and writes a matching checksum sidecar', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'constellation-aab-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const source = androidAabCandidates(root)[0]
  assert.throws(() => copyAndroidAab(root), /Could not find/)
  fs.mkdirSync(path.dirname(source), { recursive: true })
  fs.writeFileSync(source, 'synthetic signed AAB')
  assert.throws(
    () =>
      copyAndroidAab(root, () => {
        throw new Error('unsigned')
      }),
    /unsigned/,
  )
  assert.equal(fs.existsSync(path.join(root, 'dist')), false)
  const output = copyAndroidAab(root, () => {})
  const hash = createHash('sha256').update(fs.readFileSync(output)).digest('hex')
  assert.equal(fs.readFileSync(`${output}.sha256`, 'utf8'), `${hash}  ${path.basename(output)}\n`)
})
