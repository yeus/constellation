import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { chromium } from '@playwright/test'

import { browserProcessEnvironment } from './browser-environment.mjs'
import { preparePages, tauriIdentifier } from './prepare-pages.mjs'

const distDir = path.resolve('dist')
const publicUrl = 'https://constellation.taskyon.space/'
const syntheticFingerprint = Array(32).fill('AB').join(':')
const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
}

const readDist = (file) => fs.readFileSync(path.join(distDir, file), 'utf8')

const assertStaticArtifact = () => {
  const index = readDist('index.html')
  const fallback = readDist('404.html')
  assert.equal(fallback, index, 'the SPA fallback must equal the built entry')

  const socialImage = index.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i)?.[1]
  assert.equal(
    socialImage,
    'https://constellation.taskyon.space/social-preview.png',
    'the built entry must expose the generic Constellation social preview',
  )
  assert.match(index, /<meta\s+name="twitter:card"\s+content="summary_large_image"/i)
  const socialImageFile = path.join(distDir, new URL(socialImage).pathname)
  assert.ok(fs.existsSync(socialImageFile), 'the social preview image must be shipped with Pages')
  const socialPng = fs.readFileSync(socialImageFile)
  assert.equal(socialPng.toString('hex', 0, 8), '89504e470d0a1a0a', 'social preview must be PNG')
  assert.equal(socialPng.readUInt32BE(16), 1_200, 'social preview width must be 1200 px')
  assert.equal(socialPng.readUInt32BE(20), 630, 'social preview height must be 630 px')

  const references = [...index.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1])
  assert.ok(references.length > 0, 'the built entry must reference its assets')
  for (const reference of references) {
    assert.ok(reference.startsWith('/'), `asset ${reference} must be root-host absolute`)
    assert.ok(!reference.includes('://'), `asset ${reference} must stay same-origin`)
    assert.ok(fs.existsSync(path.join(distDir, reference)), `asset ${reference} must exist`)
  }
  assert.doesNotMatch(index, /localhost|127\.0\.0\.1|file:\/\/|\/workspace\//)

  const appBundle = references.find(
    (reference) => reference.startsWith('/assets/') && reference.endsWith('.js'),
  )
  assert.ok(appBundle, 'the built entry must reference an application bundle')
  const bundle = fs.readFileSync(path.join(distDir, appBundle), 'utf8')
  assert.ok(bundle.includes(publicUrl), 'the configured public URL must be baked into the bundle')
  assert.ok(!bundle.includes('/ip4/127.0.0.1/tcp/9111/ws'), 'no local relay address')
  assert.ok(!bundle.includes('/workspace/'), 'no local workspace paths')

  const privacy = readDist('privacy/index.html')
  assert.match(privacy, /<title>Privacy Policy — Constellation<\/title>/)
  assert.match(privacy, /Xyntopia LLC/)
  assert.match(privacy, /info@xyntopia\.com/)
  assert.ok(fs.existsSync(path.join(distDir, 'legacy-compat.js')))
  assert.ok(fs.existsSync(path.join(distDir, 'map-assets', 'sprites', 'v4', 'light.json')))
}

const assertAppLinksConsistency = () => {
  const config = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8'))
  const deepLink = config.plugins?.['deep-link']?.mobile?.[0]
  assert.ok(deepLink, 'the Tauri deep-link configuration is required')
  assert.deepEqual(deepLink.scheme, ['https'])
  assert.equal(deepLink.host, 'constellation.taskyon.space')
  assert.equal(deepLink.appLink, true)

  const manifest = fs.readFileSync('src-tauri/gen/android/app/src/main/AndroidManifest.xml', 'utf8')
  assert.match(manifest, /android:scheme="https"/)
  assert.match(manifest, /android:host="constellation\.taskyon\.space"/)
  assert.match(manifest, /android:autoVerify="true"/)

  const buildGradle = fs.readFileSync('src-tauri/gen/android/app/build.gradle.kts', 'utf8')
  assert.match(
    buildGradle,
    new RegExp(`applicationId\\s*=\\s*"${tauriIdentifier().replaceAll('.', '\\.')}"`),
  )

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'constellation-applinks-'))
  try {
    fs.copyFileSync(path.join(distDir, 'index.html'), path.join(tempDir, 'index.html'))
    const { assetLinks } = preparePages({
      distDir: tempDir,
      fingerprint: syntheticFingerprint,
      packageName: tauriIdentifier(),
      warn: () => undefined,
    })
    const written = JSON.parse(
      fs.readFileSync(path.join(tempDir, '.well-known', 'assetlinks.json'), 'utf8'),
    )
    assert.deepEqual(written, assetLinks)
    assert.equal(written[0].target.package_name, tauriIdentifier())
    assert.deepEqual(written[0].relation, ['delegate_permission/common.handle_all_urls'])
    assert.deepEqual(written[0].target.sha256_cert_fingerprints, [syntheticFingerprint])
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
}

const stableReleaseUrl = 'https://github.com/yeus/constellation/releases/latest'
const stableAndroidApkUrl = `${stableReleaseUrl}/download/constellation-android-release-arm64-v8a.apk`

const assertTopRow = async (page, withIntroControl) => {
  const actions = page.locator('.top-bar__actions')
  const downloads = page.getByRole('navigation', { name: 'Download Constellation' })
  await actions.waitFor({ state: 'visible', timeout: 30_000 })

  const release = downloads.getByRole('link', {
    name: 'Get app, latest stable release',
  })
  const apk = downloads.getByRole('link', { name: 'Get Android app, latest stable version' })
  assert.equal(await release.getAttribute('href'), stableReleaseUrl)
  assert.equal(await apk.getAttribute('href'), stableAndroidApkUrl)
  assert.equal((await release.textContent()).trim(), 'Get app')
  assert.equal((await apk.textContent()).trim(), 'Get Android app')
  for (const link of [release, apk]) {
    assert.equal(await link.getAttribute('target'), '_blank')
    assert.match(await link.getAttribute('rel'), /\bnoopener\b/)
    assert.match(await link.getAttribute('rel'), /\bnoreferrer\b/)
  }

  const releaseIcon = release.locator('img.app-download__icon--app')
  await releaseIcon.waitFor({ state: 'visible' })
  assert.ok(
    await releaseIcon.evaluate((icon) => icon.complete && icon.naturalWidth > 0),
    'the stable-release shortcut must show the Constellation app icon',
  )
  const androidIcon = apk.locator('svg.app-download__icon--android')
  await androidIcon.waitFor({ state: 'visible' })
  assert.equal(
    await androidIcon.evaluate((icon) => getComputedStyle(icon).color),
    'rgb(61, 220, 132)',
    'the Android shortcut icon must use Android green',
  )

  const boxes = await Promise.all([
    actions.boundingBox(),
    page.getByRole('button', { name: 'Open menu' }).boundingBox(),
    page.getByRole('button', { name: 'Center on my location' }).boundingBox(),
    page.locator('.brand-wordmark').boundingBox(),
  ])
  if (boxes.some((box) => !box)) throw new Error('Expected the complete top row.')
  const [actionsBox, menuBox, recenterBox, wordmarkBox] = boxes
  const viewport = page.viewportSize()
  if (!viewport) throw new Error('Expected a viewport for the top-row layout check.')
  assert.ok(
    Math.abs(actionsBox.x + actionsBox.width / 2 - viewport.width / 2) <= 1,
    'the download shortcuts and introduction control must be horizontally centered',
  )
  const overlaps = (first, second) =>
    first.x < second.x + second.width &&
    first.x + first.width > second.x &&
    first.y < second.y + second.height &&
    first.y + first.height > second.y
  assert.equal(overlaps(actionsBox, menuBox), false, 'downloads must clear the menu button')
  assert.equal(
    overlaps(actionsBox, recenterBox),
    false,
    'downloads must clear the recenter control',
  )
  assert.equal(overlaps(actionsBox, wordmarkBox), false, 'downloads must clear the wordmark')

  const introControl = page.locator('.top-bar__intro')
  if (withIntroControl) {
    const buttonBox = await page
      .getByRole('button', { name: 'What is Constellation?' })
      .boundingBox()
    if (!buttonBox) throw new Error('Expected the introduction control in the top row.')
    assert.ok(
      buttonBox.x >= actionsBox.x &&
        buttonBox.x + buttonBox.width <= actionsBox.x + actionsBox.width + 1,
      'the introduction control must stay inside the centered group',
    )
  } else {
    assert.equal(
      await introControl.count(),
      1,
      'the introduction control stays in the markup when the row is too narrow',
    )
    assert.equal(
      await introControl.boundingBox(),
      null,
      'the introduction control must be hidden on the narrowest row',
    )
  }

  await page.getByRole('button', { name: 'Open menu' }).click()
  await actions.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Close menu' }).click()
  await actions.waitFor({ state: 'visible' })
}

const assertFirstVisitIntroduction = async (page) => {
  const introduction = page.getByRole('region', { name: 'Constellation introduction' })
  const introButton = page.getByRole('button', { name: 'What is Constellation?' })
  await introduction.waitFor({ state: 'visible', timeout: 30_000 })
  const copy = await introduction.textContent()
  assert.match(copy ?? '', /Share a live location with the people you choose/)
  assert.match(copy ?? '', /no account needed/)
  assert.match(copy ?? '', /stop any link at any time/)
  assert.match(copy ?? '', /end-to-end encrypted/)
  assert.match(copy ?? '', /no central location history/)

  // The introduction offers the same stable install shortcuts as the top row.
  const introRelease = introduction.getByRole('link', {
    name: 'Get app, latest stable release',
  })
  const introApk = introduction.getByRole('link', {
    name: 'Get Android app, latest stable version',
  })
  await introRelease.waitFor({ state: 'visible' })
  assert.equal(await introRelease.getAttribute('href'), stableReleaseUrl)
  assert.equal(await introApk.getAttribute('href'), stableAndroidApkUrl)
  assert.equal((await introRelease.textContent()).trim(), 'Get app')
  assert.equal((await introApk.textContent()).trim(), 'Get Android app')

  const gotIt = introduction.getByRole('button', { name: 'Got it' })
  await gotIt.click()
  await introduction.waitFor({ state: 'hidden' })

  await introButton.click()
  await introduction.waitFor({ state: 'visible' })
  await gotIt.click()
  await introduction.waitFor({ state: 'hidden' })
}

const startStaticServer = async () => {
  const requests = []
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    requests.push(`${request.method ?? 'GET'} ${url.pathname}${url.search}`)
    const relative = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '')
    const candidate = path.resolve(distDir, relative)
    if (
      candidate.startsWith(distDir) &&
      fs.existsSync(candidate) &&
      fs.statSync(candidate).isFile()
    ) {
      response.writeHead(200, {
        'Content-Type': contentTypes[path.extname(candidate)] ?? 'application/octet-stream',
      })
      fs.createReadStream(candidate).pipe(response)
      return
    }
    response.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' })
    fs.createReadStream(path.join(distDir, '404.html')).pipe(response)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return { server, requests, origin: `http://127.0.0.1:${address.port}` }
}

const assertBuiltApp = async (browser, origin, requests) => {
  const context = await browser.newContext()
  const page = await context.newPage()
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  await page.routeWebSocket(/.*/, (socket) =>
    socket.close({ code: 1000, reason: 'Pages preflight disables peer connections' }),
  )

  const waitForInvitationHandling = async (fragment) => {
    // Incoming links must display consent before a P2P dial. Waiting for the
    // old connection-dock state is invalid: the receiver has not consented yet.
    await page
      .getByRole('dialog', { name: 'Location link introduction' })
      .waitFor({ state: 'visible', timeout: 30_000 })
    assert.equal(await page.getByRole('region', { name: 'Location preview' }).count(), 0)
    assert.equal(
      await page.getByRole('region', { name: 'Constellation introduction' }).count(),
      0,
      'an incoming link must not open the first-visit introduction',
    )
    assert.equal(await page.getByRole('button', { name: 'See location' }).count(), 1)
    assert.equal(await page.evaluate(() => location.hash), `#share=${fragment}`)
    const body = await page.textContent('body')
    assert.equal(body?.includes('invalid or expired'), false)
  }

  const boot = async (url) => {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90_000 })
    try {
      await page.locator('.dock-peers').waitFor({ timeout: 60_000 })
    } catch (error) {
      const body = await page.textContent('body').catch(() => '')
      throw new Error(
        `the built app did not boot at ${url}: ${JSON.stringify({ pageErrors, body: body?.slice(0, 400) })}`,
        { cause: error },
      )
    }
    return response
  }

  const rootResponse = await boot(`${origin}/`)
  assert.equal(rootResponse.status(), 200)
  await page.waitForFunction(
    () =>
      Boolean(document.querySelector('.maplibregl-canvas')) ||
      Boolean(document.querySelector('.location-map__notice')),
    undefined,
    { timeout: 30_000 },
  )

  const desktopViewport = page.viewportSize()
  await assertFirstVisitIntroduction(page)
  await assertTopRow(page, true)
  await page.setViewportSize({ width: 320, height: 640 })
  await assertTopRow(page, false)
  await page.setViewportSize({ width: 360, height: 640 })
  await assertTopRow(page, true)
  if (desktopViewport) await page.setViewportSize(desktopViewport)

  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.dock-peers').waitFor({ timeout: 60_000 })
  assert.equal(
    await page.getByRole('region', { name: 'Constellation introduction' }).count(),
    0,
    'the first-visit introduction must stay dismissed after a reload',
  )

  const unknownResponse = await boot(`${origin}/synthetic/unknown/path`)
  assert.equal(unknownResponse.status(), 404, 'unknown paths use the Pages 404 fallback')

  const sourcePeerId = '12D3KooWHdsAgRqDXk1pyA6Stc2pXf1VFUpvuLDUXKq2mdLWT81B'
  const capability = {
    v: 1,
    shareId: randomBytes(16).toString('base64url'),
    secret: randomBytes(32).toString('base64url'),
    sourcePeerId,
    addresses: [`/ip4/192.0.2.10/tcp/4001/ws/p2p/${sourcePeerId}`],
    expiresAt: Date.now() + 3_600_000,
  }
  const fragment = Buffer.from(JSON.stringify(capability)).toString('base64url')
  const fragmentUrl = `${origin}/#share=${fragment}`
  const fragmentResponse = await boot(fragmentUrl)
  assert.equal(fragmentResponse.status(), 200)
  await waitForInvitationHandling(fragment)

  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.dock-peers').waitFor({ timeout: 60_000 })
  await waitForInvitationHandling(fragment)
  assert.ok(
    requests.every((request) => !request.includes('#') && !request.includes('share=')),
    'the static server must never receive the share fragment',
  )
  assert.deepEqual(pageErrors, [], 'the built app must not raise uncaught errors')

  await context.close()
}

assertStaticArtifact()
assertAppLinksConsistency()

const { server, requests, origin } = await startStaticServer()
let browser
try {
  browser = await chromium.launch({ env: browserProcessEnvironment(process.env) })
  await assertBuiltApp(browser, origin, requests)
} finally {
  await browser?.close()
  await new Promise((resolve) => server.close(resolve))
}

console.log('Pages preflight passed.')
