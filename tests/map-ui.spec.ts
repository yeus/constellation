import { expect, test, type Locator } from '@playwright/test'
import type * as Vue from 'vue'
import type { MapLocation } from '../src/location/mapModel.ts'
import { withTwoSources } from './fixtures/two-sources.ts'
import { serveSyntheticPmtiles } from './fixtures/pmtiles-archive.ts'
import { openPeerList, openShareCreator, saveLocationPreview } from './fixtures/peer-navigation.ts'

const expectSameSize = async (first: Locator, second: Locator) => {
  const [a, b] = [await first.boundingBox(), await second.boundingBox()]
  if (!a || !b) throw new Error('Expected both markers to be laid out.')
  expect(a.width).toBeCloseTo(b.width, 1)
  expect(a.height).toBeCloseTo(b.height, 1)
}

test('uses local browser fonts for labeled map layers', async ({ page }) => {
  await page.goto('/')
  const style = await page.evaluate(async () => {
    const { createWorldStyle, DEFAULT_WORLD_PMTILES_URL } = await import('../src/map/pmtiles.ts')
    return createWorldStyle(DEFAULT_WORLD_PMTILES_URL, 'default', 'light')
  })

  expect(style.glyphs).toBeUndefined()
  expect(style.layers.some((layer) => layer.type === 'symbol')).toBe(true)
})

test('keeps map zoom controls outside the compact peer navigation dock', async ({ page }) => {
  await page.setViewportSize({ width: 430, height: 860 })
  await page.goto('/')

  const navigation = page.locator('.maplibregl-ctrl-bottom-right > .maplibregl-ctrl-group')
  const overlays = [page.locator('.dock-peers'), page.locator('.connection-dock')]
  await expect(navigation).toBeVisible()
  const [navigationBox, ...overlayBoxes] = await Promise.all([
    navigation.boundingBox(),
    ...overlays.map((overlay) => overlay.boundingBox()),
  ])

  if (!navigationBox || overlayBoxes.some((box) => !box)) {
    throw new Error('Expected map controls and share button to be laid out.')
  }
  overlayBoxes.forEach((box) => {
    if (!box) return
    const overlaps =
      navigationBox.x < box.x + box.width &&
      navigationBox.x + navigationBox.width > box.x &&
      navigationBox.y < box.y + box.height &&
      navigationBox.y + navigationBox.height > box.y
    expect(overlaps).toBe(false)
  })
})

test('preserves the map viewport when the compact peer list opens and closes', async ({ page }) => {
  await page.setViewportSize({ width: 430, height: 860 })
  await page.goto('/')
  const canvas = page.locator('.maplibregl-canvas')
  const surface = page.locator('.map-surface')
  await expect(canvas).toBeVisible()
  const initial = await surface.boundingBox()
  await page.locator('.dock-peers').click()
  const peers = page.getByRole('dialog', { name: 'Peers' })
  await expect(peers).toBeVisible()
  await peers.getByRole('button', { name: 'Close' }).click()
  await expect
    .poll(async () => {
      const bounds = await surface.boundingBox()
      return bounds?.height ?? 0
    })
    .toBe(initial?.height ?? 0)
  await expect
    .poll(async () => {
      const bounds = await canvas.boundingBox()
      return Math.round(bounds?.height ?? 0)
    })
    .toBe(Math.round((await surface.boundingBox())?.height ?? 0))
})

test('keeps all dialogs below the Android status bar and inside the safe viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 480 })
  await page.goto('/')

  const assertSafeDialog = async (selector: string, expectedTopPadding: number) => {
    const dialog = page.locator(selector)
    await expect(dialog).toBeVisible()
    const bounds = await dialog.boundingBox()
    const padding = await dialog.locator('xpath=..').evaluate((backdrop) => {
      const styles = getComputedStyle(backdrop)
      return {
        top: Number.parseFloat(styles.paddingTop),
        bottom: Number.parseFloat(styles.paddingBottom),
      }
    })
    expect(padding.top).toBeGreaterThanOrEqual(expectedTopPadding)
    expect(bounds).not.toBeNull()
    expect(bounds!.y).toBeGreaterThanOrEqual(padding.top - 1)
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(480 - padding.bottom + 1)
  }

  await page.getByRole('button', { name: 'Open menu' }).click()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  // Simulate Android after Vue has applied the dialog's reactive class update.
  await page.locator('.map-screen').evaluate((element) => {
    element.classList.add('map-screen--android')
  })
  await assertSafeDialog('.settings-sheet', 40)

  // A larger inset (for example, a display cutout) must reduce the available dialog height.
  await page.locator('.map-screen').evaluate((element) => {
    ;(element as HTMLElement).style.setProperty('--sheet-safe-top', '48px')
  })
  await assertSafeDialog('.settings-sheet', 64)
  await page.getByRole('button', { name: 'Close settings' }).click()

  await openShareCreator(page)
  await page.locator('.map-screen').evaluate((element) => {
    element.classList.add('map-screen--android')
  })
  await assertSafeDialog('.share-sheet--create', 56)
})

test('keeps map attribution clear of the peer dock at the lower-right', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/')

  const attribution = page.locator('.maplibregl-ctrl-attrib')
  await expect(attribution).toBeVisible()
  const bounds = await attribution.boundingBox()
  const mapBounds = await page.locator('.map-surface').boundingBox()
  const viewport = page.viewportSize()
  if (!bounds || !viewport || !mapBounds) throw new Error('Expected map attribution and surface.')

  expect(viewport.width - bounds.x - bounds.width).toBeLessThanOrEqual(24)

  const shareBounds = await page.locator('.dock-peers').boundingBox()
  if (!shareBounds) throw new Error('Expected the sharing button to be laid out.')
  const overlapsShare =
    bounds.x < shareBounds.x + shareBounds.width &&
    bounds.x + bounds.width > shareBounds.x &&
    bounds.y < shareBounds.y + shareBounds.height &&
    bounds.y + bounds.height > shareBounds.y
  expect(overlapsShare).toBe(false)
  await expect(page.locator('.dock-peers')).toBeVisible()
  const foldedBounds = await attribution.boundingBox()
  if (!foldedBounds) throw new Error('Expected attribution after folding sharing actions.')
  expect(mapBounds.y + mapBounds.height - foldedBounds.y - foldedBounds.height).toBeLessThanOrEqual(
    24,
  )
  await expect(attribution).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  const fontSize = Number.parseFloat(
    await attribution.evaluate((element) => getComputedStyle(element).fontSize),
  )
  expect(fontSize).toBeGreaterThanOrEqual(10)
  expect(fontSize).toBeLessThanOrEqual(11)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(attribution.getByRole('link', { name: '© OpenStreetMap contributors' })).toHaveCSS(
    'color',
    'rgb(243, 245, 248)',
  )
})

test('keeps the wordmark high at the right above the menu and recenter row', async ({ page }) => {
  await page.setViewportSize({ width: 430, height: 860 })
  await page.goto('/')
  const title = await page.getByText('Constellation', { exact: true }).boundingBox()
  const menu = await page.getByRole('button', { name: 'Open menu' }).boundingBox()
  const recenter = await page.getByRole('button', { name: 'Centre on my location' }).boundingBox()
  if (!title || !menu || !recenter) throw new Error('Expected the complete top row.')
  expect(title.x + title.width).toBeGreaterThan(400)
  expect(title.y + title.height).toBeLessThanOrEqual(menu.y)
  expect(Math.abs(menu.y - recenter.y)).toBeLessThan(2)
})

test('frames the first acquired accuracy area without following later updates', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const testWindow = window as typeof window & {
      deliverPosition?: PositionCallback
      cameraCalls?: Array<{ bounds: [[number, number], [number, number]] }>
    }
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        watchPosition(success: PositionCallback) {
          testWindow.deliverPosition = success
          return 1
        },
        clearWatch() {},
      },
    })
  })
  await page.goto('/')
  await page.waitForFunction(() => 'deliverPosition' in window)
  await page.getByRole('button', { name: 'Centre on my location' }).click()
  await expect(page.getByRole('status').last()).toContainText('Waiting for your location')

  await page.evaluate(async () => {
    const testWindow = window as typeof window & {
      deliverPosition: PositionCallback
      cameraCalls: Array<{ bounds: [[number, number], [number, number]] }>
    }
    const moduleUrl = performance
      .getEntriesByType('resource')
      .find((entry) => entry.name.includes('/node_modules/.vite/deps/maplibre-gl.js'))?.name
    if (!moduleUrl) throw new Error('MapLibre module was not loaded.')
    const maplibre = await import(/* @vite-ignore */ moduleUrl)
    const originalFitBounds = maplibre.Map.prototype.fitBounds
    testWindow.cameraCalls = []
    maplibre.Map.prototype.fitBounds = function (bounds: [[number, number], [number, number]]) {
      testWindow.cameraCalls.push({ bounds })
      return originalFitBounds.call(this, bounds)
    }
    testWindow.deliverPosition({
      timestamp: Date.now(),
      coords: {
        latitude: 41.5,
        longitude: 12.5,
        accuracy: 20,
        altitude: null,
        heading: null,
        speed: null,
      },
    } as GeolocationPosition)
  })

  await expect
    .poll(() =>
      page.evaluate(
        () => (window as typeof window & { cameraCalls: unknown[] }).cameraCalls.length,
      ),
    )
    .toBe(1)
  await expect(page.getByRole('status').last()).not.toContainText('Waiting for your location')
  const first = await page.evaluate(
    () =>
      (
        window as typeof window & {
          cameraCalls: Array<{ bounds: [[number, number], [number, number]] }>
        }
      ).cameraCalls[0],
  )
  if (!first) throw new Error('Expected an initial camera move.')
  expect(first.bounds[0][0]).toBeLessThan(12.5)
  expect(first.bounds[0][1]).toBeLessThan(41.5)
  expect(first.bounds[1][0]).toBeGreaterThan(12.5)
  expect(first.bounds[1][1]).toBeGreaterThan(41.5)

  await page.evaluate(() => {
    ;(window as typeof window & { deliverPosition: PositionCallback }).deliverPosition({
      timestamp: Date.now(),
      coords: {
        latitude: 42,
        longitude: 13,
        accuracy: 20,
        altitude: null,
        heading: null,
        speed: null,
      },
    } as GeolocationPosition)
  })
  await expect(page.getByRole('button', { name: 'Centre on my location' })).toBeVisible()
  expect(
    await page.evaluate(
      () => (window as typeof window & { cameraCalls: unknown[] }).cameraCalls.length,
    ),
  ).toBe(1)
})

test('shows a useful message when the desktop browser cannot initialize WebGL', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.addInitScript(() => {
    const canvasPrototype = HTMLCanvasElement.prototype as unknown as {
      getContext: (contextId: string, ...args: unknown[]) => unknown
    }
    const originalGetContext = canvasPrototype.getContext
    canvasPrototype.getContext = function (contextId, ...args) {
      if (contextId === 'webgl' || contextId === 'webgl2' || contextId === 'experimental-webgl') {
        return null
      }
      return originalGetContext.call(this, contextId, ...args)
    }
  })

  await page.goto('/')

  const error = page.getByRole('alert')
  await expect(error).toContainText(
    'WebGL unavailable: this browser could not create a rendering context.',
  )
  await expect(error).toHaveCSS('color', 'rgb(132, 36, 46)')
})

test('persists independent local map grouping controls', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Open menu' }).click()
  const settings = page.locator('.map-decluttering-settings')
  await settings.locator('summary').click()
  const markerGrouping = settings.getByLabel('Group colliding markers')
  const areaGrouping = settings.getByLabel('Group overlapping areas')
  const groupEnabled = settings.getByLabel('Group nearby peers')
  await groupEnabled.uncheck()
  await expect(markerGrouping).toBeEnabled()
  await expect(areaGrouping).toBeEnabled()
  await expect(settings.locator('input[type="range"]').first()).toBeEnabled()
  await expect(settings).toContainText('fallback: individual markers')
  await expect(markerGrouping).toBeChecked()
  await expect(areaGrouping).toBeChecked()
  await markerGrouping.uncheck()
  await settings
    .locator('input[type="range"]')
    .first()
    .evaluate((input) => {
      const slider = input as HTMLInputElement
      slider.value = '0.75'
      slider.dispatchEvent(new Event('input', { bubbles: true }))
    })
  await expect(settings).toContainText('Area overlap: 75%')

  await expect
    .poll(() =>
      page.evaluate(() =>
        JSON.parse(localStorage.getItem('constellation.map-decluttering') ?? '{}'),
      ),
    )
    .toMatchObject({ enabled: false, groupMarkerCollisions: false, groupUncertaintyOverlap: true })
  await page.reload()
  await page.getByRole('button', { name: 'Open menu' }).click()
  const restoredSettings = page.locator('.map-decluttering-settings')
  await restoredSettings.locator('summary').click()
  await expect(restoredSettings.getByLabel('Group nearby peers')).not.toBeChecked()
  await expect(restoredSettings.getByLabel('Group colliding markers')).toBeEnabled()
  await expect(restoredSettings.getByLabel('Group colliding markers')).not.toBeChecked()
  await expect(restoredSettings.getByLabel('Group overlapping areas')).toBeChecked()
  await expect(restoredSettings).toContainText('Area overlap: 75%')
})

test('explains when the PMTiles archive cannot be downloaded', async ({ page }) => {
  await page.route('**/*.pmtiles*', (route) => route.abort())
  await page.goto('/')

  await expect(page.getByRole('alert')).toContainText(
    /(Basemap|Map) error \(network\): (Failed to fetch|Load failed)/,
  )
})

test('uses the shared Taskyon light and dark theme neutrals', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')
  const readThemeColors = () => {
    const styles = getComputedStyle(document.documentElement)
    return {
      background: styles.getPropertyValue('--page-background').trim(),
      text: styles.getPropertyValue('--text').trim(),
      map: styles.getPropertyValue('--map-background').trim(),
    }
  }

  await expect
    .poll(() => page.evaluate(readThemeColors))
    .toEqual({
      background: '#f5f6f8',
      text: '#202632',
      map: '#edf1f4',
    })
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect
    .poll(() => page.evaluate(readThemeColors))
    .toEqual({
      background: '#0d1117',
      text: '#f3f5f8',
      map: '#0e1116',
    })
})

test('centers the close icon inside sheet close buttons', async ({ page }) => {
  await page.setViewportSize({ width: 430, height: 860 })
  await page.goto('/')
  await page.getByRole('button', { name: 'Open menu' }).click()
  await page.getByRole('button', { name: 'Privacy and licences' }).click()

  const button = page.getByRole('dialog', { name: 'Constellation' }).getByRole('button', {
    name: 'Close',
  })
  const icon = button.locator('svg')
  await expect(button).toBeVisible()
  const [buttonBox, iconBox] = await Promise.all([button.boundingBox(), icon.boundingBox()])
  if (!buttonBox || !iconBox) throw new Error('Expected the close button and icon to be laid out.')
  const centerDelta = {
    x: Math.abs(buttonBox.x + buttonBox.width / 2 - (iconBox.x + iconBox.width / 2)),
    y: Math.abs(buttonBox.y + buttonBox.height / 2 - (iconBox.y + iconBox.height / 2)),
  }
  expect(centerDelta.x).toBeLessThanOrEqual(0.5)
  expect(centerDelta.y).toBeLessThanOrEqual(0.5)
})

test('uses centered SVG icons for icon buttons', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Open menu' }).click()
  await page.getByRole('button', { name: 'Privacy and licences' }).click()
  const buttons = page.locator('.top-bar button, .dock-add, .icon-button')
  const count = await buttons.count()
  expect(count).toBeGreaterThanOrEqual(2)
  for (let index = 0; index < count; index += 1) {
    const button = buttons.nth(index)
    await expect(button.locator('svg')).toHaveCount(1)
    const [buttonBox, iconBox] = await Promise.all([
      button.boundingBox(),
      button.locator('svg').boundingBox(),
    ])
    if (!buttonBox || !iconBox) throw new Error('Expected each icon button to be laid out.')
    expect(
      Math.abs(buttonBox.x + buttonBox.width / 2 - (iconBox.x + iconBox.width / 2)),
    ).toBeLessThanOrEqual(0.5)
    expect(
      Math.abs(buttonBox.y + buttonBox.height / 2 - (iconBox.y + iconBox.height / 2)),
    ).toBeLessThanOrEqual(0.5)
  }
})

test('keeps status notes near the screen edge and hides them after six seconds', async ({
  page,
}) => {
  await page.goto('/#share=invalid')
  const notice = page.locator('.toast')
  await expect(notice).toBeVisible()
  const bounds = await notice.boundingBox()
  const viewport = page.viewportSize()
  if (!bounds || !viewport) throw new Error('Expected the status note to be laid out.')
  expect(bounds.y + bounds.height / 2).toBeLessThan(viewport.height / 3)
  expect(bounds.x + bounds.width / 2).toBeGreaterThan(viewport.width / 2)
  await expect(notice).toBeHidden({ timeout: 8_000 })
})

test('hides the menu button border only while the app menu is open', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  const menuButton = page.getByRole('button', { name: 'Open menu' })
  await expect(menuButton).not.toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)')

  await menuButton.click()
  await expect(page.getByRole('region', { name: 'App menu' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Close menu' })).toHaveCSS(
    'border-top-color',
    'rgba(0, 0, 0, 0)',
  )

  await page.getByRole('button', { name: 'Close menu' }).click()
  await expect(menuButton).not.toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)')
})

test('keeps map credit visible and persists the selected basemap family', async ({ page }) => {
  await page.route('**/*.pmtiles*', (route) => route.abort())
  await page.goto('/')

  await expect(page.getByText('© OpenStreetMap contributors')).toBeVisible()
  await page.getByRole('button', { name: 'Open menu' }).click()
  await page.getByRole('button', { name: 'Minimalist map' }).click()
  await expect(page.getByRole('region', { name: 'App menu' })).toBeHidden()
  await page.getByRole('button', { name: 'Open menu' }).click()
  await expect(page.getByRole('button', { name: 'Minimalist map' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )

  await page.reload()
  await page.getByRole('button', { name: 'Open menu' }).click()
  await expect(page.getByRole('button', { name: 'Minimalist map' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(page.getByText('© OpenStreetMap contributors')).toBeVisible()
})

test('shows oversized uncertainty avatars in the unified rail and preserves peer selection', async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(180_000)
  if (!baseURL) throw new Error('The area workflow requires the local relay.')
  await page.setViewportSize({ width: 320, height: 640 })
  await page.route('**/*.pmtiles*', (route) => route.abort())
  await page.goto('/')

  await page.evaluate(async () => {
    const vueModuleUrl = performance
      .getEntriesByType('resource')
      .find((entry) => entry.name.includes('/node_modules/.vite/deps/vue.js'))?.name
    const maplibreModuleUrl = performance
      .getEntriesByType('resource')
      .find((entry) => entry.name.includes('/node_modules/.vite/deps/maplibre-gl.js'))?.name
    if (!vueModuleUrl || !maplibreModuleUrl)
      throw new Error('The map browser modules were not loaded.')
    const { createApp, h } = await import(/* @vite-ignore */ vueModuleUrl)
    const { default: LocationMap } = await import('../src/components/LocationMap.vue')
    const labels = ['Ada North', 'Ben South', 'Cora East', 'Drew West', 'Eli Center', 'Faye Coast']
    const locations = labels.map((label, index) => ({
      id: `synthetic-peer-${index}`,
      latitude: 20,
      longitude: 0,
      precision: 'approximate' as const,
      radiusMeters: 8_000_000,
      label,
    }))
    const container = document.createElement('div')
    container.id = 'area-stack-test'
    Object.assign(container.style, {
      position: 'fixed',
      inset: '0 auto auto 0',
      width: '320px',
      height: '360px',
      zIndex: '9999',
    })
    document.body.append(container)
    const selections: string[] = []
    const app = createApp({
      render: () =>
        h(LocationMap, {
          locations,
          decluttering: {
            enabled: true,
            groupMarkerCollisions: true,
            groupUncertaintyOverlap: true,
            uncertaintyOverlapThreshold: 0.45,
            markerCollisionDistancePx: 48,
          },
          onSelect: (id: string) => selections.push(id),
        }),
    })
    app.mount(container)
    const testWindow = window as typeof window & {
      areaStackTest?: {
        app: { unmount: () => void }
        container: HTMLElement
        selections: string[]
      }
    }
    testWindow.areaStackTest = {
      app,
      container,
      selections,
    }
  })

  const mapRoot = page.locator('#area-stack-test')
  const stack = mapRoot.locator('.location-map__peer-rail')
  await expect(stack.getByRole('button')).toHaveCount(5, { timeout: 30_000 })
  await expect(mapRoot.locator('.location-map__large-peers')).toHaveCount(0)
  await expect(stack).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(stack).toHaveCSS('border-width', '0px')
  await expect(stack.locator('h1, h2, h3, h4, p')).toHaveCount(0)
  expect(await stack.locator('.peer-avatar').allTextContents()).toEqual([
    'AN',
    'BS',
    'CE',
    'DW',
    'EC',
  ])

  const stackBounds = await stack.boundingBox()
  const mapBounds = await mapRoot.boundingBox()
  if (!stackBounds || !mapBounds) throw new Error('Expected the avatar stack to fit the map area.')
  expect(stackBounds.x).toBeGreaterThanOrEqual(mapBounds.x)
  expect(stackBounds.x + stackBounds.width).toBeLessThanOrEqual(mapBounds.x + mapBounds.width)
  expect(stackBounds.y + stackBounds.height).toBeLessThanOrEqual(mapBounds.y + mapBounds.height)
  expect(stackBounds.x - mapBounds.x).toBeLessThanOrEqual(16)
  expect(mapBounds.y + mapBounds.height - stackBounds.y - stackBounds.height).toBeCloseTo(20, 0)
  for (const control of [
    mapRoot.locator('.maplibregl-ctrl-bottom-right > .maplibregl-ctrl-group'),
    mapRoot.locator('.maplibregl-ctrl-attrib'),
  ]) {
    const controlBounds = await control.boundingBox()
    if (!controlBounds) throw new Error('Expected map controls and attribution to be laid out.')
    for (const button of await stack.getByRole('button').all()) {
      const avatarBounds = await button.boundingBox()
      if (!avatarBounds) throw new Error('Expected peer avatar to be laid out.')
      const overlaps =
        avatarBounds.x < controlBounds.x + controlBounds.width &&
        avatarBounds.x + avatarBounds.width > controlBounds.x &&
        avatarBounds.y < controlBounds.y + controlBounds.height &&
        avatarBounds.y + avatarBounds.height > controlBounds.y
      expect(
        overlaps,
        `Avatar ${JSON.stringify(avatarBounds)} vs control ${JSON.stringify(controlBounds)}`,
      ).toBe(false)
    }
  }

  await expect(stack.getByRole('button', { name: 'Show Faye Coast details' })).toHaveCount(0)
  // The hidden, lowest-ranked peer remains available from the normal peer list.

  await stack.getByRole('button', { name: 'Show Ada North details' }).click()
  expect(
    await page.evaluate(
      () =>
        (window as typeof window & { areaStackTest: { selections: string[] } }).areaStackTest
          .selections,
    ),
  ).toEqual(['synthetic-peer-0'])

  await page.evaluate(() => {
    const testWindow = window as typeof window & {
      areaStackTest?: {
        app: { unmount: () => void }
        container: HTMLElement
      }
    }
    const fixture = testWindow.areaStackTest
    if (!fixture) return
    fixture.app.unmount()
    fixture.container.remove()
    delete testWindow.areaStackTest
  })

  // Component geometry runs in both projects; real transport integration runs once.
  if (testInfo.project.name !== 'desktop') return
  await withTwoSources(
    browser,
    baseURL,
    { viewport: { width: 320, height: 640 } },
    async ({ viewer }) => {
      await saveLocationPreview(viewer)
      await openShareCreator(viewer)
      await viewer.getByRole('button', { name: 'Create location link' }).click()
      await expect(viewer.getByLabel('Share link')).toBeVisible({ timeout: 30_000 })
      await viewer.getByRole('dialog').getByRole('button', { name: 'Close' }).click()
      const allPeers = await openPeerList(viewer)
      await expect(allPeers.locator('details.peer-list__item')).toHaveCount(3)
      await allPeers.getByRole('button', { name: 'Close' }).click()
      const introduction = viewer.getByRole('region', { name: 'Constellation introduction' })
      if (await introduction.isVisible())
        await introduction.getByRole('button', { name: 'Got it' }).click()
      // Control the actual map surface geometry to exercise overflow with two real peers.
      // The screen's minimum height otherwise keeps enough stack slots for both.
      await viewer.locator('.map-surface').evaluate((surface) => {
        const element = surface as HTMLElement
        element.style.height = '250px'
        element.style.bottom = 'auto'
      })
      const rail = viewer.locator('.location-map__peer-rail')
      await expect(rail.getByRole('button')).toHaveCount(2, { timeout: 30_000 })
      const restored = await openPeerList(viewer)
      await expect(restored.locator('details.peer-list__item')).toHaveCount(3)
      await restored.locator('.peer-list__filter-menu > summary').click()
      await expect(restored.getByRole('button', { name: 'All', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
    },
    { afterFirstFollow: saveLocationPreview, sourceAccuracyMeters: 8_000_000 },
  )
})

test('fills the bottom dock and uses smaller translucent navigation in both themes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 800 })
  await page.goto('/')
  const dock = page.locator('.connection-dock')
  const button = page.locator('.dock-peers')
  await expect(button).toBeVisible()
  const dockBox = await dock.boundingBox()
  const buttonBox = await button.boundingBox()
  if (!dockBox || !buttonBox) throw new Error('Expected dock layout')
  expect(buttonBox.width).toBeCloseTo(dockBox.width - 24, 0)
  expect(buttonBox.x + buttonBox.width / 2).toBeCloseTo(dockBox.x + dockBox.width / 2, 0)
  const navigation = page.locator('.maplibregl-ctrl-group')
  const zoom = navigation.locator('button').first()
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await expect(zoom).toHaveCSS('width', '44px')
    await expect(zoom).toHaveCSS('height', '44px')
    await expect(navigation).toHaveCSS(
      'background-color',
      colorScheme === 'dark' ? 'rgba(22, 29, 39, 0.65)' : 'rgba(255, 255, 255, 0.72)',
    )
    await expect(zoom.locator('.maplibregl-ctrl-icon')).toHaveCSS(
      'filter',
      colorScheme === 'dark' ? 'invert(1)' : 'none',
    )
  }
})

test('indicates an oversized own area and restores it through recentering', async ({ page }) => {
  await page.clock.install()
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        watchPosition(success: PositionCallback) {
          ;(window as typeof window & { deliverPosition: PositionCallback }).deliverPosition =
            success
          return 1
        },
        clearWatch() {},
      },
    })
  })
  const mapModule = page.waitForResponse((response) =>
    response.url().includes('/node_modules/.vite/deps/maplibre-gl.js'),
  )
  await page.goto('/')
  await page.waitForFunction(() => 'deliverPosition' in window)
  await page.evaluate(
    async (url) => {
      const { Map } = await import(/* @vite-ignore */ url)
      const original = Map.prototype.project
      Map.prototype.project = function (...args: unknown[]) {
        ;(window as typeof window & { ownAreaMap: unknown }).ownAreaMap = this
        return original.apply(this, args)
      }
      ;(window as typeof window & { deliverPosition: PositionCallback }).deliverPosition({
        timestamp: Date.now(),
        coords: {
          latitude: 20,
          longitude: 0,
          accuracy: 10000,
          altitude: null,
          heading: null,
          speed: null,
        },
      } as GeolocationPosition)
    },
    (await mapModule).url(),
  )
  const recenter = page.locator('.recenter-button')
  await expect(recenter).toHaveClass(/recenter-button--live/)
  await page.waitForFunction(() => 'ownAreaMap' in window)
  await page.evaluate(() => {
    const map = (
      window as typeof window & { ownAreaMap: { stop(): void; setZoom(zoom: number): void } }
    ).ownAreaMap
    map.stop()
    map.setZoom(17)
  })
  await expect(page.locator('.recenter-button__area-badge')).toBeVisible()
  await expect(recenter).toHaveAttribute('aria-label', /area is hidden at this zoom/)
  await recenter.click()
  await expect(page.locator('.recenter-button__area-badge')).toHaveCount(0)
  await expect(recenter).toHaveAttribute('aria-label', /Live location/)
  await page.clock.fastForward(15_001)
  await expect(recenter).toHaveClass(/recenter-button--muted/)
  await expect(recenter).toHaveAttribute('aria-label', /Delayed location/)
  await page.clock.fastForward(45_001)
  await expect(recenter).toHaveClass(/recenter-button--muted/)
  await expect(recenter).toHaveAttribute('aria-label', /Last known location/)
})

test('routes grouped map selections to the peer list and keeps individual settings', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')
  await page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource')
    const vueUrl = resources.find((entry) =>
      entry.name.includes('/node_modules/.vite/deps/vue.js'),
    )?.name
    const mapUrl = resources.find((entry) =>
      entry.name.includes('/node_modules/.vite/deps/maplibre-gl.js'),
    )?.name
    if (!vueUrl || !mapUrl) throw new Error('Browser map modules missing')
    const { createApp, h, ref } = (await import(/* @vite-ignore */ vueUrl)) as typeof Vue
    const { Map } = await import(/* @vite-ignore */ mapUrl)
    const { default: LocationMap } = await import('../src/components/LocationMap.vue')
    const locations = ref<MapLocation[]>([
      {
        id: 'synthetic-self',
        isOwn: true,
        latitude: 20,
        longitude: 0,
        precision: 'exact',
        color: '#f78f3b',
      },
      { id: 'synthetic-peer', latitude: 20, longitude: 0, precision: 'exact', label: 'River' },
      { id: 'synthetic-zoe', latitude: 20, longitude: 0, precision: 'exact', label: 'Zoe West' },
    ])
    const container = document.createElement('div')
    container.id = 'self-group-test'
    Object.assign(container.style, { position: 'fixed', inset: '0', zIndex: '9999' })
    document.body.append(container)
    const selections: string[] = []
    const groupSelections: string[][] = []
    const original = Map.prototype.project
    let pointFilter = (): unknown => undefined
    Map.prototype.project = function (...args: unknown[]) {
      if (this.getContainer().closest('#self-group-test'))
        pointFilter = () => this.getFilter('constellation-locations-points')
      return original.apply(this, args)
    }
    const app = createApp({
      render: () =>
        h(LocationMap, {
          locations: locations.value,
          decluttering: {
            enabled: true,
            groupMarkerCollisions: true,
            groupUncertaintyOverlap: true,
            uncertaintyOverlapThreshold: 0.9,
            markerCollisionDistancePx: 18,
          },
          onSelectOwn: () => selections.push('own'),
          onSelect: (id: string) => selections.push(id),
          onSelectGroup: (ids: string[]) => groupSelections.push(ids),
        }),
    })
    app.mount(container)
    ;(window as typeof window & { selfGroupTest: unknown }).selfGroupTest = {
      selections,
      groupSelections,
      separate: () => {
        locations.value = locations.value
          .filter((location) => location.id !== 'synthetic-zoe')
          .map((location) => (location.isOwn ? location : { ...location, longitude: 30 }))
      },
      pointFilter: () => pointFilter(),
      dispose: () => {
        app.unmount()
        container.remove()
        Map.prototype.project = original
      },
    }
  })
  const root = page.locator('#self-group-test')
  const groupControl = root.getByRole('button', { name: /Show all 3 peers in this group/ })
  const self = root.locator('.location-map__group-member:has(.own-position-marker)')
  const peer = root.locator('.location-map__group-member:has(.peer-avatar)').first()
  await expect(groupControl).toHaveAttribute('tabindex', '0')
  await expect(self).toBeVisible()
  await expect(self).toHaveText('me')
  await expect(self).toHaveAttribute('aria-hidden', 'true')
  await expect(peer).toHaveAttribute('aria-hidden', 'true')
  await expect(self).not.toHaveAttribute('tabindex')
  await expect(peer).not.toHaveAttribute('tabindex')
  await expect(root.locator('.location-map__group-area')).toHaveAttribute('tabindex', '0')
  await expect(root.locator('.location-map__group')).toHaveAttribute('aria-hidden', 'true')
  await expect(root.locator('.location-map__group')).not.toHaveAttribute('tabindex')
  const marker = self.locator('.own-position-marker')
  const peerAvatar = peer.locator('.peer-avatar')
  // The marker, including everything drawn inside it, must not reach into a neighbouring cell.
  const escapesCell = await self.evaluate((cell) => {
    const cellBox = cell.getBoundingClientRect()
    const own = cell.querySelector('.own-position-marker')!
    const boxes = [own, ...own.querySelectorAll('*')].map((part) => part.getBoundingClientRect())
    return boxes.some(
      (box) =>
        box.left < cellBox.left - 0.5 ||
        box.top < cellBox.top - 0.5 ||
        box.right > cellBox.right + 0.5 ||
        box.bottom > cellBox.bottom + 0.5,
    )
  })
  expect(escapesCell).toBe(false)
  await expectSameSize(marker, peerAvatar)
  // Solid disc versus outlined peers: recognisable without relying on colour.
  await expect(peerAvatar).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(marker).toHaveCSS('background-color', 'rgb(42, 53, 72)')
  await expect(marker).toHaveCSS('color', 'rgb(247, 143, 59)')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(marker).toHaveCSS('background-color', 'rgb(247, 143, 59)')
  await expect(marker).toHaveCSS('color', 'rgb(42, 53, 72)')
  await self.click()
  await peer.click()
  expect(
    await page.evaluate(
      () =>
        (window as typeof window & { selfGroupTest: { selections: string[] } }).selfGroupTest
          .selections,
    ),
  ).toEqual([])
  expect(
    await page.evaluate(
      () =>
        (window as typeof window & { selfGroupTest: { groupSelections: string[][] } }).selfGroupTest
          .groupSelections,
    ),
  ).toEqual([
    expect.arrayContaining(['synthetic-self', 'synthetic-peer', 'synthetic-zoe']),
    expect.arrayContaining(['synthetic-self', 'synthetic-peer', 'synthetic-zoe']),
  ])
  const groupArea = root.locator('.location-map__group-area')
  const areaBox = await groupArea.boundingBox()
  if (!areaBox) throw new Error('Group area was not rendered.')
  await page.mouse.click(areaBox.x + 6, areaBox.y + areaBox.height / 2)
  expect(
    await page.evaluate(
      () =>
        (window as typeof window & { selfGroupTest: { groupSelections: string[][] } }).selfGroupTest
          .groupSelections,
    ),
  ).toHaveLength(3)
  await groupControl.press('Enter')
  await groupControl.press('Space')
  expect(
    await page.evaluate(
      () =>
        (window as typeof window & { selfGroupTest: { groupSelections: string[][] } }).selfGroupTest
          .groupSelections,
    ),
  ).toHaveLength(5)
  expect(
    await page.evaluate(() =>
      (
        window as typeof window & { selfGroupTest: { pointFilter(): unknown } }
      ).selfGroupTest.pointFilter(),
    ),
  ).toEqual(['all', ['==', ['geometry-type'], 'Point'], ['==', ['get', 'isOwn'], true]])
  await page.evaluate(() =>
    (window as typeof window & { selfGroupTest: { separate(): void } }).selfGroupTest.separate(),
  )
  await expect(root.locator('.location-map__group')).toHaveCount(0)
  await expect(root.locator('.location-map__single-avatar')).toHaveCount(1)
  const ownMarker = root.locator('.location-map__own-marker')
  await expect(ownMarker).toBeVisible()
  await expect(ownMarker).toHaveText('me')
  await expectSameSize(
    ownMarker.locator('.own-position-marker'),
    root.locator('.location-map__single-avatar .peer-avatar'),
  )
  await ownMarker.click()
  await root.locator('.location-map__single-avatar').click()
  expect(
    await page.evaluate(
      () =>
        (window as typeof window & { selfGroupTest: { selections: string[] } }).selfGroupTest
          .selections,
    ),
  ).toEqual(['own', 'synthetic-peer'])
  await page.evaluate(() =>
    (window as typeof window & { selfGroupTest: { dispose(): void } }).selfGroupTest.dispose(),
  )
})

test('offers multi-gigabyte map cache limits without downloading them upfront', async ({
  page,
}) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Open menu' }).click()
  await page.locator('.map-cache-settings summary').click()
  const cache = page.locator('.map-cache-settings')
  await expect(cache.getByRole('button', { name: '8 GB' })).toBeVisible()
  await cache.getByRole('button', { name: '2 GB' }).click()
  expect(await page.evaluate(() => localStorage.getItem('constellation.map-cache-bytes'))).toBe(
    String(2 * 1024 * 1024 * 1024),
  )
  await page.reload()
  await page.getByRole('button', { name: 'Open menu' }).click()
  const restoredCache = page.locator('.map-cache-settings')
  if (!(await restoredCache.evaluate((details) => (details as HTMLDetailsElement).open))) {
    await restoredCache.locator('summary').click()
  }
  await expect(restoredCache.getByRole('button', { name: '2 GB' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
})

test('caches public basemap tiles, reports usage and clears the offline cache', async ({
  page,
}) => {
  test.setTimeout(90_000)
  const tileRequests = await serveSyntheticPmtiles(page)
  await page.goto('/')
  await expect.poll(tileRequests).toBeGreaterThan(0)
  await expect(page.locator('.maplibregl-canvas')).toBeVisible({ timeout: 30_000 })
  const cacheEntries = () =>
    page.evaluate(async () => {
      if (!navigator.storage?.getDirectory) return -1
      try {
        const root = await navigator.storage.getDirectory()
        const directory = (await root.getDirectoryHandle(
          'constellation-pmtiles-cache-v2',
        )) as FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemHandle> }
        type WalkableDirectory = FileSystemDirectoryHandle & {
          values(): AsyncIterable<FileSystemHandle>
        }
        const countFiles = async (handle: WalkableDirectory): Promise<number> => {
          let count = 0
          for await (const entry of handle.values()) {
            count += entry.kind === 'file' ? 1 : await countFiles(entry as WalkableDirectory)
          }
          return count
        }
        return await countFiles(directory)
      } catch {
        return 0
      }
    })
  await expect.poll(cacheEntries, { timeout: 90_000 }).toBeGreaterThan(0)

  await page.getByRole('button', { name: 'Open menu' }).click()
  await page.locator('.map-cache-settings summary').click()
  const section = page.locator('.map-cache-settings')
  await expect(section).toContainText('opfs')
  await expect(section).toContainText('packs')
  await section.getByRole('button', { name: '128 MB' }).click()
  await expect(section.getByRole('button', { name: '128 MB' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  expect(await page.evaluate(() => localStorage.getItem('constellation.map-cache-bytes'))).toBe(
    String(128 * 1024 * 1024),
  )

  await section.getByRole('button', { name: '2 GB' }).click()
  await expect(section.getByRole('button', { name: '2 GB' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  expect(await page.evaluate(() => localStorage.getItem('constellation.map-cache-bytes'))).toBe(
    String(2 * 1024 * 1024 * 1024),
  )
  await expect(section.getByRole('button', { name: '8 GB' })).toBeVisible()
  await section.getByRole('button', { name: 'Clear map cache' }).click()
  await expect.poll(cacheEntries).toBe(0)
  await expect(section).toContainText('0.0 MB')
})

test('keeps the online map usable when cache storage is unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'storage', { configurable: true, value: {} })
    Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined })
  })
  await page.goto('/')
  await expect(page.locator('.maplibregl-canvas')).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Open menu' }).click()
  await page.locator('.map-cache-settings summary').click()
  await expect(page.locator('.map-cache-settings')).toContainText('0.0 MB')
  await expect(page.locator('.map-cache-settings')).not.toContainText('opfs')
})

test('shows status notes above an open sheet without intercepting its clicks', async ({ page }) => {
  await page.goto('/#share=invalid')
  const notice = page.locator('.toast')
  await expect(notice).toBeVisible()
  await page.getByRole('button', { name: 'Open menu' }).click()
  await page.getByRole('button', { name: 'Privacy and licences' }).click()
  await expect(page.getByRole('dialog', { name: 'Constellation' })).toBeVisible()
  await expect(notice).toBeVisible()

  const layering = await notice.evaluate((toast) => {
    const backdrop = document.querySelector('.sheet-backdrop')
    const bounds = toast.getBoundingClientRect()
    const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
    return {
      toast: Number(getComputedStyle(toast).zIndex),
      backdrop: Number(backdrop ? getComputedStyle(backdrop).zIndex : Number.NaN),
      pointerEvents: getComputedStyle(toast).pointerEvents,
      passesThrough: Boolean(hit && backdrop?.contains(hit)),
    }
  })
  expect(layering.toast).toBeGreaterThan(layering.backdrop)
  expect(layering.pointerEvents).toBe('none')
  expect(layering.passesThrough).toBe(true)
})

test('stacks precision cards at 320 px and keeps three columns on phone widths', async ({
  page,
}) => {
  const precisionColumns = async () =>
    page
      .getByRole('dialog', { name: 'Share your location' })
      .locator('fieldset')
      .first()
      .locator('.choice-grid--three > *')
      .evaluateAll(
        (cards) => new Set(cards.map((card) => Math.round(card.getBoundingClientRect().x))).size,
      )

  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto('/')
  await openShareCreator(page)
  await expect.poll(precisionColumns).toBe(1)

  for (const width of [393, 500]) {
    await page.setViewportSize({ width, height: 720 })
    await expect.poll(precisionColumns).toBe(3)
  }
})

test('lets content reach display cutouts so safe-area insets apply', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
    'content',
    /viewport-fit=cover/,
  )
})

test('gives compact controls at least a 40 px touch target', async ({ page }) => {
  await page.setViewportSize({ width: 430, height: 860 })
  await page.goto('/')

  const reachesTarget = (locator: ReturnType<typeof page.locator>) =>
    locator.evaluate((element) => {
      const bounds = element.getBoundingClientRect()
      const centerX = bounds.x + bounds.width / 2
      const centerY = bounds.y + bounds.height / 2
      return [
        [centerX - 19, centerY],
        [centerX + 19, centerY],
        [centerX, centerY - 19],
        [centerX, centerY + 19],
      ].every(([x, y]) => {
        const hit = document.elementFromPoint(x!, y!)
        return hit === element || element.contains(hit)
      })
    })

  const introduction = page.getByRole('region', { name: 'Constellation introduction' })
  if (await introduction.isVisible()) {
    for (const link of await introduction.locator('.intro-note__links :is(button, a)').all()) {
      expect((await link.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(40)
    }
    await introduction.getByRole('button', { name: 'Got it' }).click()
  }
  // The Pages-only intro button shares the ::after target pattern; this build does not render it.

  await page.getByRole('button', { name: 'Open menu' }).click()
  await page.locator('.map-cache-settings > summary').click()
  // Measure after the menu's open animation has settled.
  for (const button of await page.locator('.map-cache-settings__sizes button').all()) {
    await expect
      .poll(async () => (await button.boundingBox())?.height ?? 0)
      .toBeGreaterThanOrEqual(40)
  }
  await page.getByRole('button', { name: 'Close menu' }).click()

  await openShareCreator(page)
  for (const name of ['Explain shared nicknames', 'Explain precision choices']) {
    expect(await reachesTarget(page.getByRole('button', { name }))).toBe(true)
  }
})

test('zooms only the map when a pinch starts on a group area, avatar or rail peer', async ({
  page,
  hasTouch,
}) => {
  test.skip(!hasTouch, 'Pinch gestures need a touch-enabled browser context.')
  await page.goto('/')
  await expect(page.locator('.maplibregl-canvas')).toBeVisible()
  await page.evaluate(async () => {
    const vueUrl = performance
      .getEntriesByType('resource')
      .find((entry) => entry.name.includes('/node_modules/.vite/deps/vue.js'))?.name
    if (!vueUrl) throw new Error('Vue module was not loaded.')
    const { createApp, h } = (await import(/* @vite-ignore */ vueUrl)) as typeof Vue
    const { default: LocationMap } = await import('../src/components/LocationMap.vue')
    const nearby = { latitude: 20, precision: 'approximate', radiusMeters: 1_000 } as const
    const locations: MapLocation[] = [
      { ...nearby, id: 'synthetic-a', longitude: 0, label: 'River' },
      { ...nearby, id: 'synthetic-b', longitude: 0.0001, label: 'Stone' },
      { id: 'synthetic-far', latitude: 21, longitude: 0, precision: 'exact', label: 'Cloud' },
    ]
    const container = document.createElement('div')
    container.id = 'pinch-test'
    Object.assign(container.style, { position: 'fixed', inset: '0', zIndex: '9999' })
    document.body.append(container)
    const state = { zoom: 13, selections: 0 }
    const select = () => (state.selections += 1)
    createApp({
      render: () =>
        h(LocationMap, {
          locations,
          initialCamera: { longitude: 0, latitude: 20, zoom: 13 },
          decluttering: {
            enabled: true,
            groupMarkerCollisions: true,
            groupUncertaintyOverlap: true,
            uncertaintyOverlapThreshold: 0.9,
            markerCollisionDistancePx: 18,
          },
          onCameraChange: ({ zoom }: { zoom: number }) => (state.zoom = zoom),
          onSelect: select,
          onSelectGroup: select,
        }),
    }).mount(container)
    ;(window as typeof window & { pinchTest: unknown }).pinchTest = state
  })
  const readState = () =>
    page.evaluate(() => ({
      ...(window as typeof window & { pinchTest: { zoom: number; selections: number } }).pinchTest,
      pageScale: window.visualViewport?.scale,
    }))
  const root = page.locator('#pinch-test')
  const session = await page.context().newCDPSession(page)
  const pinch = async (x: number, y: number, from: number, to: number) => {
    const points = (gap: number) => [
      { x, y, id: 0 },
      { x: x + gap, y, id: 1 },
    ]
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: points(from),
    })
    for (let step = 1; step <= 10; step++) {
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: points(from + ((to - from) * step) / 10),
      })
      await page.waitForTimeout(16)
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }

  const area = root.locator('.location-map__group-area')
  await expect(area).toBeVisible()
  const targets = [
    { target: root.locator('.location-map__group-member').first(), offsetY: 0, from: 60, to: 80 },
    // Both fingers stay inside the area. Zooming in makes it oversized, which removes the
    // touched circle mid-gesture; the map must still finish the pinch.
    { target: area, offsetY: 40, from: 20, to: 45 },
    {
      target: root.getByRole('button', { name: /Center map on Cloud/ }),
      offsetY: 0,
      from: 60,
      to: 120,
    },
  ]
  for (const { target, offsetY, from, to } of targets) {
    const before = await readState()
    const box = await target.boundingBox()
    if (!box) throw new Error('Expected the pinch target to be laid out.')
    await pinch(box.x + box.width / 2, box.y + box.height / 2 + offsetY, from, to)
    await expect.poll(async () => (await readState()).zoom).toBeGreaterThan(before.zoom + 0.2)
    expect(await readState()).toMatchObject({ pageScale: 1, selections: 0 })
  }
  await expect(area).toHaveCount(0)
})
