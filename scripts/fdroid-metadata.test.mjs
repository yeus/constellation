import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { androidVersionCode } from './android-version-code.mjs'

const metadataDir = fileURLToPath(new URL('../fastlane/metadata/android/en-US/', import.meta.url))
const readText = (relativePath) =>
  fs.readFileSync(path.join(metadataDir, relativePath), 'utf8').trim()

const readPngDimensions = (relativePath) => {
  const bytes = fs.readFileSync(path.join(metadataDir, relativePath))
  assert.ok(bytes.length > 24, `${relativePath} must not be empty`)
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

test('F-Droid English listing provides bounded title, summary and description', () => {
  const title = readText('title.txt')
  const summary = readText('short_description.txt')
  const description = readText('full_description.txt')
  assert.equal(title, 'Constellation')
  assert.ok(title.length <= 50)
  assert.ok(summary.length > 0 && summary.length <= 80)
  assert.ok(!summary.endsWith('.'), 'F-Droid summary should not end in a period')
  assert.ok(description.length > 100 && description.length <= 4000)
  assert.match(description, /end-to-end encrypted peer-to-peer/i)
  assert.match(description, /relay/i)
  assert.match(description, /map provider/i)
  assert.match(description, /location histories/i)
  assert.match(description, /MIT license/i)
  assert.match(description, /constellation\.taskyon\.space\/privacy\//i)
})

test('F-Droid artwork comes from an app icon and three vertical synthetic screenshots', () => {
  assert.deepEqual(readPngDimensions('images/icon.png'), { width: 512, height: 512 })
  assert.deepEqual(
    fs.readFileSync(path.join(metadataDir, 'images/icon.png')),
    fs.readFileSync(new URL('../src-tauri/icons/icon.png', import.meta.url)),
    'F-Droid and application icon should be identical',
  )
  const screenshotDir = path.join(metadataDir, 'images/phoneScreenshots')
  const screenshots = fs.readdirSync(screenshotDir).sort()
  assert.deepEqual(screenshots, ['1.png', '2.png', '3.png'])
  for (const name of screenshots) {
    const dimensions = readPngDimensions(`images/phoneScreenshots/${name}`)
    assert.ok(dimensions.width >= 320)
    assert.ok(dimensions.height > dimensions.width)
    assert.ok(dimensions.height <= dimensions.width * 3)
  }
})

test('F-Droid release notes are keyed by Android versionCode and at most 500 characters', () => {
  const changelogDir = path.join(metadataDir, 'changelogs')
  assert.ok(fs.existsSync(path.join(changelogDir, `${androidVersionCode('0.1.5-rc.3')}.txt`)))
  for (const name of fs.readdirSync(changelogDir)) {
    assert.match(name, /^[1-9]\d*\.txt$/, `invalid F-Droid versionCode file ${name}`)
    const contents = readText(`changelogs/${name}`)
    assert.ok(contents.length > 0 && contents.length <= 500, `${name} exceeds 500 chars`)
  }
})
