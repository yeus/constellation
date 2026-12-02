import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const ci = () => fs.readFileSync('.github/workflows/ci.yml', 'utf8')
const release = () => fs.readFileSync('.github/workflows/release.yml', 'utf8')
const publisher = () => fs.readFileSync('scripts/publish-github-release.sh', 'utf8')

test('workflow names identify website deployment and application publishing', () => {
  assert.match(ci(), /^name: Checks and Deploy Website\n/)
  assert.match(release(), /^name: Build and Publish Apps\n/)
})

test('screenshots are previews in CI and required image assets in releases', () => {
  for (const workflow of [ci(), release()]) {
    const job = workflow.slice(
      workflow.indexOf('  screenshots:'),
      workflow.indexOf('  screenshots:') + 1800,
    )
    assert.match(job, /corepack yarn screenshots/)
    assert.match(job, /include-hidden-files: true/)
    assert.match(job, /path: \.screenshots\/\*\.png/)
    assert.match(job, /if-no-files-found: error/)
  }
  const pages = ci().slice(ci().indexOf('  pages-build:'))
  assert.doesNotMatch(pages, /- screenshots/)
  const publish = release().slice(release().indexOf('  publish:'))
  assert.match(publish, /- screenshots/)
  for (const name of ['welcome', 'share', 'following']) {
    assert.ok(publish.includes(`test -s "release-assets/constellation-${name}.png"`))
  }
  assert.match(publisher(), /image\/png/)
})

test('screenshot jobs verify the public basemap source before capture', () => {
  for (const workflow of [ci(), release()]) {
    const start = workflow.indexOf('  screenshots:')
    const job = workflow.slice(start, start + 2000)
    const sourceCheck = job.indexOf('corepack yarn check:map-source')
    const capture = job.indexOf('corepack yarn screenshots')
    assert.ok(start !== -1, 'workflow must define a screenshots job')
    assert.ok(sourceCheck !== -1, 'screenshots must verify the public basemap source')
    assert.ok(capture !== -1, 'screenshots must capture the app')
    assert.ok(sourceCheck < capture, 'basemap source must be verified before capture')
  }
})

test('GitHub Actions owns quality, browser regression, and Pages deployment', () => {
  assert.equal(fs.existsSync('.gitlab-ci.yml'), false)

  const workflow = ci()
  assert.doesNotMatch(workflow, /\\\$\{/)
  for (const command of [
    'corepack yarn format:check',
    'corepack yarn lint',
    'corepack yarn test',
    'corepack yarn test:android:config',
    'corepack yarn build',
    'corepack yarn playwright test tests/share-flow.spec.ts --workers=1',
    'corepack yarn playwright test tests/p2p-share.spec.ts --project=desktop --workers=1',
    'corepack yarn test:pages',
  ]) {
    assert.ok(workflow.includes(command), 'workflow must run ' + command)
  }
  assert.match(workflow, /actions\/configure-pages@v5/)
  assert.match(workflow, /actions\/upload-pages-artifact@v4/)
  assert.match(workflow, /actions\/deploy-pages@v4/)
  assert.match(workflow, /secrets\.ANDROID_APP_LINK_SHA256/)
})

test('browser regression builds vendor packages before starting Playwright', () => {
  const workflow = ci()
  const job = workflow.slice(
    workflow.indexOf('browser-regression:'),
    workflow.indexOf('pages-build:'),
  )
  const vendor = job.indexOf('corepack yarn build:vendor')
  const playwright = job.indexOf('corepack yarn playwright test tests/share-flow.spec.ts')
  assert.ok(vendor !== -1, 'browser regression must build the vendored packages')
  assert.ok(playwright !== -1, 'browser regression must run the share-flow spec')
  assert.ok(vendor < playwright, 'vendored packages must be built before Playwright starts')
})

test('quality job builds vendor packages before linting', () => {
  const workflow = ci()
  const job = workflow.slice(
    workflow.indexOf('  quality:'),
    workflow.indexOf('  browser-regression:'),
  )
  const vendor = job.indexOf('corepack yarn build:vendor')
  const lint = job.indexOf('corepack yarn lint')
  assert.ok(vendor !== -1, 'quality must build the vendored packages')
  assert.ok(lint !== -1, 'quality must run lint')
  assert.ok(vendor < lint, 'vendored packages must be built before lint runs')
})

test('tagged GitHub releases build Android and both Linux packages before publishing', () => {
  const workflow = release()
  assert.doesNotMatch(workflow, /\\\$\{/)
  const validateTag = workflow.slice(
    workflow.indexOf('  validate-tag:'),
    workflow.indexOf('  appimage:'),
  )
  const nodeSetup = validateTag.indexOf('actions/setup-node@v4')
  const releaseCheck = validateTag.indexOf('node scripts/release.mjs --check')
  assert.ok(nodeSetup !== -1, 'tag validation must select the project Node runtime')
  assert.ok(releaseCheck !== -1, 'tag validation must check synchronized release versions')
  assert.ok(nodeSetup < releaseCheck, 'Node must be set up before the release check runs')
  assert.match(workflow, /node scripts\/release\.mjs --check/)
  assert.match(workflow, /tags:\s*\n\s*- ['"]v\*['"]/)
  assert.match(workflow, /nix run \.#build-desktop-release-appimage/)
  assert.match(workflow, /corepack yarn build:desktop:release:flatpak/)
  assert.match(workflow, /corepack yarn build:android:release/)
  assert.match(workflow, /secrets\.ANDROID_KEYSTORE_BASE64/)
  assert.match(workflow, /SHA256SUMS/)
  assert.match(workflow, /scripts\/publish-github-release\.sh/)
  assert.doesNotMatch(publisher(), /\\\$\{/)
})

test('release publisher replaces existing assets using the GitHub release-asset DELETE endpoint', () => {
  assert.match(publisher(), /\$api_root\/releases\/assets\/\$existing_asset_id/)
  assert.doesNotMatch(
    publisher(),
    /\$api_root\/releases\/\$release_id\/assets\/\$existing_asset_id/,
  )
})

test('release jobs install dependencies before invoking repository build tools', () => {
  const workflow = release()
  const appimage = workflow.slice(workflow.indexOf('appimage:'), workflow.indexOf('flatpak:'))
  const install = appimage.indexOf('corepack yarn install --immutable')
  const build = appimage.indexOf('nix run .#build-desktop-release-appimage')
  assert.ok(install !== -1, 'the AppImage job must install dependencies')
  assert.ok(build !== -1, 'the AppImage job must run the flake builder')
  assert.ok(install < build, 'the AppImage job must install dependencies before nix run')
})

test('Flatpak release job installs elfutils for Flatpak debug-info processing', () => {
  const workflow = release()
  const flatpak = workflow.slice(workflow.indexOf('  flatpak:'), workflow.indexOf('  android:'))
  const installStart = flatpak.indexOf('sudo apt-get install')
  const installEnd = flatpak.indexOf('- name: Setup Node.js')
  const install = flatpak.slice(installStart, installEnd)
  const build = flatpak.indexOf('corepack yarn build:desktop:release:flatpak')
  assert.ok(installStart !== -1 && installEnd !== -1, 'the Flatpak job must install its tools')
  assert.match(install, /\belfutils\b/, 'the install step must include elfutils')
  assert.ok(build !== -1, 'the Flatpak job must build the package')
  assert.ok(installEnd < build, 'Flatpak build tools must be installed before building')
})

test('release jobs use the Android SDK action that skips the removed tools package', () => {
  const workflow = release()
  assert.match(workflow, /android-actions\/setup-android@v4/)
  assert.doesNotMatch(workflow, /android-actions\/setup-android@v3/)
})

test('receiver standby CI builds the independent browser sender before its smoke test', () => {
  const workflow = fs.readFileSync('.github/workflows/android-standby.yml', 'utf8')
  const receiverJob = workflow.slice(
    workflow.indexOf('  receiver-standby-emulator:'),
    workflow.indexOf('  two-android-standby-emulator:'),
  )
  assert.match(receiverJob, /corepack yarn build:tauri:frontend/)
  assert.match(receiverJob, /test:android:e2e --receiver-standby-smoke/)
  assert.match(receiverJob, /--receiver-standby-smoke --notification-stop-ui/)
})

test('receiver standby CI verifies process eviction and source restriction recovery', () => {
  const workflow = fs.readFileSync('.github/workflows/android-standby.yml', 'utf8')
  const receiverJob = workflow.slice(
    workflow.indexOf('  receiver-standby-emulator:'),
    workflow.indexOf('  two-android-standby-emulator:'),
  )
  assert.match(receiverJob, /--receiver-standby-smoke --receiver-process-restart/)
  assert.match(receiverJob, /--service-restart-smoke --local-relay/)
  assert.match(receiverJob, /--metered-policy-smoke/)
  assert.match(receiverJob, /--restricted-start-smoke/)
  assert.match(receiverJob, /--power-network-smoke/)
  assert.match(receiverJob, /--power-state-matrix/)
})

test('manual Android standby CI tests recovery of both independent P2P peers', () => {
  const workflow = fs.readFileSync('.github/workflows/android-standby.yml', 'utf8')
  const twoAndroid = workflow.slice(workflow.indexOf('  two-android-standby-emulator:'))
  assert.match(twoAndroid, /if: github\.event_name == 'workflow_dispatch'/)
  assert.match(twoAndroid, /needs: native-build/)
  assert.match(twoAndroid, /system-images;android-36;google_apis_playstore;x86_64/)
  assert.match(twoAndroid, /constellation-android-e2e-local-x86_64\.apk/)
  assert.match(
    twoAndroid,
    /test:android:managed --two-android-receiver-standby-smoke --network-location-fixture --skip-build/,
  )
  assert.match(
    twoAndroid,
    /--two-android-receiver-standby-smoke --dual-role-standby-smoke --network-location-fixture --skip-build/,
  )
  assert.match(
    twoAndroid,
    /--dual-role-permission-revocation-smoke --network-location-fixture --skip-build/,
  )
  assert.match(
    twoAndroid,
    /--two-android-receiver-standby-smoke --power-recovery-matrix --network-location-fixture --skip-build/,
  )
  assert.match(
    twoAndroid,
    /--two-android-receiver-standby-smoke --dual-role-standby-smoke --location-toggle-recovery --skip-build/,
  )
})
