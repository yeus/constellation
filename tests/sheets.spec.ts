import { expect, test, type Page } from '@playwright/test'
import { openShareCreator } from './fixtures/peer-navigation.ts'

const openAboutSheet = async (page: Page) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Open menu' }).click()
  await page.getByRole('button', { name: 'Privacy and licences' }).click()
  const about = page.getByRole('dialog', { name: 'Constellation' })
  await expect(about).toBeVisible()
  return about
}

test('closes a sheet from its backdrop and returns focus to the menu fallback', async ({
  page,
}) => {
  const about = await openAboutSheet(page)
  await expect(about).toBeFocused()
  // Once the closing menu has left the page, its item can no longer receive focus.
  await expect(page.locator('.app-menu')).toHaveCount(0)
  await page.locator('.sheet-backdrop').click({ position: { x: 4, y: 4 } })
  await expect(about).toBeHidden()
  await expect(page.getByRole('button', { name: 'Open menu' })).toBeFocused()
})

test('keeps keyboard focus inside the open sheet', async ({ page }) => {
  const about = await openAboutSheet(page)
  for (let step = 0; step < 24; step += 1) {
    await page.keyboard.press('Tab')
    expect(await about.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true)
  }
  await about.focus()
  await page.keyboard.press('Shift+Tab')
  expect(await about.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(about).toBeHidden()
})

test('Escape closes only the nested help dialog without a second dimming layer', async ({
  page,
}) => {
  await page.goto('/')
  await openShareCreator(page)
  const share = page.getByRole('dialog', { name: 'Share your location' })
  await expect(share).toBeVisible()
  const helpButton = share.getByRole('button', { name: 'Explain precision choices' })
  await helpButton.click()

  const help = page.getByRole('dialog', { name: 'Precision choices' })
  await expect(help).toBeVisible()
  await expect(page.locator('.sheet-backdrop:not(.sheet-backdrop--nested)')).toHaveCount(1)

  await page.keyboard.press('Escape')
  await expect(help).toBeHidden()
  await expect(share).toBeVisible()
  await expect(helpButton).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(share).toBeHidden()
})

test('ignores Escape, backdrop and close button while the sheet is busy', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(async () => {
    const vueModuleUrl = performance
      .getEntriesByType('resource')
      .find((entry) => entry.name.includes('/node_modules/.vite/deps/vue.js'))?.name
    if (!vueModuleUrl) throw new Error('The Vue browser module was not loaded.')
    const { createApp, h, ref } = await import(/* @vite-ignore */ vueModuleUrl)
    const { default: SheetShell } = await import('../src/components/SheetShell.vue')
    const busy = ref(true)
    const open = ref(true)
    const container = document.createElement('div')
    container.id = 'busy-sheet-test'
    document.body.append(container)
    createApp({
      render: () =>
        open.value
          ? h(
              SheetShell,
              {
                title: 'Busy sheet',
                titleId: 'busy-sheet-title',
                busy: busy.value,
                onClose: () => (open.value = false),
              },
              () => h('p', 'Saving'),
            )
          : null,
    }).mount(container)
    ;(window as typeof window & { busySheet?: typeof busy }).busySheet = busy
  })

  const sheet = page.getByRole('dialog', { name: 'Busy sheet' })
  await expect(sheet).toBeFocused()
  await page.keyboard.press('Escape')
  await page.locator('#busy-sheet-test .sheet-backdrop').click({ position: { x: 4, y: 4 } })
  await expect(sheet).toBeVisible()
  await expect(sheet).toBeFocused()
  await expect(sheet.getByRole('button', { name: 'Close' })).toBeDisabled()

  await page.evaluate(() => {
    ;(window as typeof window & { busySheet?: { value: boolean } }).busySheet!.value = false
  })
  await expect(sheet.getByRole('button', { name: 'Close' })).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
})
