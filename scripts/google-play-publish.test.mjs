import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'

const workflow = fs.readFileSync('.github/workflows/release.yml', 'utf8')
const releaseBuilder = fs.readFileSync('scripts/build-android-release.sh', 'utf8')
const playJob = workflow.slice(workflow.indexOf('  google-play-open-testing:'))

test('signed Android releases produce both AAB and APK with an explicit version code', () => {
  assert.match(releaseBuilder, /--apk\s*\\\s*\n\s*--aab/)
  assert.match(releaseBuilder, /--config "\$\(node scripts\/android-version-code\.mjs\)"/)
  assert.match(releaseBuilder, /node scripts\/copy-android-aab\.mjs/)
  assert.match(workflow, /dist\/constellation-android-release-arm64-v8a\.aab\.sha256/)
  assert.match(workflow, /"\$\(basename "\$aab"\)"/)
})

test('Play publishing is opt-in, environment protected, limited to the beta track', () => {
  assert.ok(playJob.length > 0, 'Google Play release job must exist')
  assert.match(playJob, /needs: publish/)
  assert.match(playJob, /vars\.GOOGLE_PLAY_OPEN_TESTING_ENABLED == 'true'/)
  for (const version of ['v0.1.5', 'v0.1.6', 'v0.1.7']) {
    assert.ok(playJob.includes(`!startsWith(github.ref_name, '${version}')`))
  }
  assert.match(playJob, /environment: google-play-open-testing/)
  assert.match(playJob, /name: release-android/)
  assert.match(playJob, /sha256sum --check constellation-android-release-arm64-v8a\.aab\.sha256/)
  assert.match(playJob, /secrets\.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON/)
  assert.match(playJob, /fastlane supply/)
  assert.match(playJob, /--track beta/)
  assert.doesNotMatch(playJob, /--track production|--track_promote_to/)
  assert.match(playJob, /--skip_upload_metadata true/)
  assert.match(playJob, /--release_status completed/)
})
