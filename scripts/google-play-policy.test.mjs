import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const privacy = fs.readFileSync('public/privacy/index.html', 'utf8')
const about = fs.readFileSync('src/components/AboutSheet.vue', 'utf8')
const map = fs.readFileSync('src/views/MapView.vue', 'utf8')
const sheetShell = fs.readFileSync('src/components/SheetShell.vue', 'utf8')
const declaration = fs.readFileSync('docs/ANDROID_SPECIAL_USE_PLAY_DECLARATION.md', 'utf8')

const privacyUrl = 'https://constellation.taskyon.space/privacy/'

test('public policy is a standalone document linked within the app', () => {
  assert.match(privacy, /<title>Privacy Policy — Constellation<\/title>/)
  assert.match(privacy, /Xyntopia LLC/)
  assert.match(privacy, /info@xyntopia\.com/)
  assert.match(privacy, /encrypted peer-to-peer/i)
  assert.match(privacy, /up to 24 hours/)
  assert.match(privacy, /last received position/)
  assert.match(privacy, /retention target[\s\S]*seven days/i)
  assert.match(privacy, /must be deployed and verified before the target/)
  assert.match(about, /constellation\.taskyon\.space\/privacy\//)
  assert.match(map, /constellation\.taskyon\.space\/privacy\//)
  assert.equal(privacyUrl, 'https://constellation.taskyon.space/privacy/')
})

test('Android background location permission is preceded by an explicit in-app consent dialog', () => {
  assert.match(map, /@enable-permissions="backgroundLocationDisclosureOpen = true"/)
  // SheetShell owns role="dialog" and labels it by the title id.
  assert.match(map, /<SheetShell[\s\S]*?title-id="background-location-disclosure-title"/)
  assert.match(sheetShell, /role="dialog"[\s\S]*?:aria-labelledby="titleId"/)
  assert.match(map, /collects location data[\s\S]*?when the app is closed or not in use/)
  assert.match(map, /Not now/)
  assert.match(map, /Continue to Android permissions/)
  assert.match(
    map,
    /confirmBackgroundLocationDisclosure = async[\s\S]*?await enableSharingPermissions\(\)/,
  )
})

test('foreground service declaration does not incorrectly promise opt-in-off background following', () => {
  assert.match(declaration, /preference is on by default/i)
  assert.match(declaration, /user-saved authorized follow/i)
  assert.doesNotMatch(declaration, /Switch is off by default|opt-in is off by default/)
})
