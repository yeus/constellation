import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const android =
  'src-tauri/plugins/constellation-android/android/src/main/java/space/taskyon/constellation/plugin/'
const location = fs.readFileSync(android + 'AndroidLocationAccess.kt', 'utf8')
const service = fs.readFileSync(android + 'LocationShareService.kt', 'utf8')
const behavior = fs.readFileSync('src/sharing/sharingBehavior.ts', 'utf8')

test('Android defaults to saver instead of opt-out high-frequency sampling', () => {
  assert.match(behavior, /battery: isAndroid \? 'saver' : 'balanced'/)
  assert.match(service, /BALANCED_UPDATE_INTERVAL_MS = 15_000L/)
  assert.match(service, /SAVER_UPDATE_INTERVAL_MS = 30_000L/)
})

test('visible map acquires location independently of viewer demand; hidden idle shares do not', () => {
  assert.match(service, /private fun needsLocation\(shares: JSONArray\?\): Boolean/)
  assert.match(
    service,
    /appVisible \|\| \(publishingShareCount\(shares\) > 0 && lastViewerCount > 0\)/,
  )
  assert.match(service, /if \(!needsLocation\(lastShares\)\) return/)
  assert.match(service, /if \(!needsLocation\(shares\) \|\| !permitted\)/)
  assert.match(service, /watchRequested &&[\s\S]{0,140}appliedSampling !=/)
  assert.match(service, /if \(cancelRefresh\) clearRefresh\(\)/)
})

test('stalled native watch retries with bounded one-shot and routes result to existing observer', () => {
  const bridge = fs.readFileSync('src/android/backgroundEntry.ts', 'utf8')
  const map = fs.readFileSync('src/views/MapView.vue', 'utf8')
  assert.match(service, /requestFreshLocation\(preferGps = appVisible, reason = "watchdog"\)/)
  // A stalled hidden watch asks for a network one-shot only; GPS is visible-only.
  assert.match(service, /isDeviceIdleMode == true/)
  assert.match(service, /mainHandler\.removeCallbacks\(watchFixTimeout\)/)
  assert.match(service, /mainHandler\.postDelayed\(timeout, 20_000L\)/)
  assert.match(bridge, /refreshObserver \?\? state\.observers\.positionObserver/)
  assert.match(
    map,
    /if \(backgroundStatus\.value\?\.shares\.length\) \{\s*void backgroundSharing\?\.setVisible\(true\)/,
  )
})

test('leaving Doze requests a bounded fresh fix for authorized background viewers', () => {
  assert.match(service, /requestTransportRecovery\(\)\s+requestPostDozeLocation\(\)/)
  assert.match(service, /shouldRequestDozeRecoveryFix\(/)
  assert.match(service, /power\?\.isPowerSaveMode != true/)
  assert.match(service, /lastDozeRecoveryAt = now/)
  assert.match(service, /val preferGps = gpsAllowed && appVisible/)
  assert.match(location, /nowElapsed - lastRefreshAt >= 60_000L/)
  assert.match(service, /requestFreshLocation\(preferGps = preferGps, reason = "doze"\)/)
})

test('background sharing watches only one provider; precise grants select GPS only for exact shares', () => {
  assert.match(location, /preferredProvider: String\? = null/)
  assert.match(location, /val providers = availableLocationProviders\(manager\)/)
  assert.match(location, /preferredProvider == null/)
  assert.match(service, /preferredProvider = preferredLocationProvider\(lastShares\)/)
  assert.match(service, /locationGrant\(this\) == "fine"/)
  assert.match(service, /optString\("precision"\) == "exact"/)
  assert.match(service, /onProviderDisabled\(provider: String\)/)
})

test('background sampling defaults to ten minutes and uses passive movement detection', () => {
  assert.match(behavior, /backgroundIntervalMinutes: 10/)
  assert.match(service, /private var backgroundIntervalMinutes = 10/)
  assert.match(service, /backgroundIntervalMinutes \* 60_000L/)
  assert.match(service, /LocationManager\.PASSIVE_PROVIDER, 30_000L, 50f/)
  assert.match(service, /maxOf\(50f, previous\.accuracy, location\.accuracy\)/)
  // Hidden tracking is network-only, so the journal records an unavailable provider, never a GPS fallback.
  assert.match(service, /location\.provider\.unavailable", "reason=network-unavailable;mode=hidden/)
  assert.match(service, /it\.optString\("precision"\) == "exact" && appVisible/)
  assert.match(service, /networkOnlyLocationRequested\(\): Boolean = networkOnlyPolicy/)
})

test('one-shot refresh remains independent from the periodic watch manager', () => {
  assert.match(service, /refreshManager = manager/)
  assert.match(service, /refreshManager\?\.removeUpdates\(listener\)/)
  assert.match(service, /stopLocationUpdates\(cancelRefresh = false\)/)
})

test('screen off and battery saver dynamically select the low-rate preset', () => {
  assert.match(service, /isInteractive == false/)
  assert.match(service, /isPowerSaveMode == true/)
  assert.match(service, /mainHandler\.post \{ updatePolicyState\(\) \}/)
})

test('GPS diagnostics coalesce disk writes without dropping per-provider counts', () => {
  assert.match(service, /private fun recordLocationFix\(type: String\)/)
  assert.match(service, /SystemClock\.elapsedRealtime\(\) - lastFixJournalAt < 300_000L/)
  assert.match(service, /private fun flushLocationFixJournal\(\)/)
  assert.match(service, /watch=\$watchFixesSinceJournal;refresh=\$refreshFixesSinceJournal/)
  assert.match(service, /private fun sendPosition\(location: Location, type: String\)/)
  assert.match(
    service,
    /if \(!appVisible && activeViewingBoostUntil <= SystemClock\.elapsedRealtime\(\)\)/,
  )
  // The hidden send filter follows the current decay step, not the configured cadence.
  assert.match(service, /now - lastBackgroundPositionAt < currentWatchIntervalMs/)
  assert.match(service, /recordLocationFix\(type\)\s+send\(JSONObject\(\)/)
  assert.match(service, /override fun onDestroy\(\) \{\n {4}flushLocationFixJournal\(\)/)
})

test('network-only option never falls back to GPS for background watches or fresh fixes', () => {
  assert.match(behavior, /locationProvider: z.enum\(\['automatic', 'network-only'\]\).optional\(\)/)
  assert.match(location, /allowFallback: Boolean = true/)
  assert.match(location, /if \(allowFallback\) providers.filter/)
  assert.match(service, /allowFallback = appVisible && !networkOnlyLocationRequested\(\)/)
  assert.match(
    service,
    /networkOnlyLocationRequested\(\),\s*locationGrant\(this\) == "fine",\s*preferGps \|\| shareObjects\(lastShares\)/,
  )
  // Hidden tracking never asks the platform for GPS, even for an exact share.
  assert.match(location, /networkOnly \|\| !visible ->/)
  assert.match(service, /appVisible,\s*\) \?: return/)
})

test('hidden background mode always selects saver regardless of screen being on', () => {
  assert.match(service, /if \(!appVisible \|\| power\?\.isPowerSaveMode == true/)
})

test('only switching into network-only cancels possible GPS refresh, not ordinary sampling', () => {
  assert.match(service, /val wasNetworkOnly = networkOnlyPolicy/)
  assert.match(service, /if \(!wasNetworkOnly && networkOnlyPolicy\) clearRefresh\(\)/)
  assert.match(service, /stopLocationUpdates\(cancelRefresh = false\)/)
})
test('unreadable power preferences fail closed to network-only without boosting', () => {
  assert.match(service, /if \(loaded\.isFailure\)/)
  assert.match(service, /networkOnlyPolicy = true/)
  assert.match(service, /activeViewingBoostPolicy = false/)
})

test('active-viewing boosts require a sourced, bounded, authenticated P2P lease', () => {
  const protocol = fs.readFileSync('src/sharing/shareProtocol.ts', 'utf8')
  const source = fs.readFileSync('src/sharing/sharingHelpers.ts', 'utf8')
  const projection = fs.readFileSync('src/sharing/sharingProjection.ts', 'utf8')
  const viewer = fs.readFileSync('src/sharing/sharingViewerApi.ts', 'utf8')
  const budget = fs.readFileSync(android + 'ViewingBoostBudget.kt', 'utf8')
  const map = fs.readFileSync('src/views/MapView.vue', 'utf8')
  const mapComponent = fs.readFileSync('src/components/LocationMap.vue', 'utf8')
  assert.match(protocol, /viewing: z\.boolean\(\)\.optional\(\)/)
  assert.match(source, /requireAuthorized\(session, state\.authorizedShare\)/)
  assert.match(source, /session\.receiptCapable &&\s+session\.subscriptionId/)
  assert.match(source, /session\.lastHeartbeatAt \+ 25_000/)
  assert.match(viewer, /state\.isV3 \? \{ viewing:/)
  assert.match(projection, /activeViewingUntil > input\.now/)
  assert.match(budget, /windowMs: Long = 1_200_000L/)
  assert.match(budget, /limitMs: Long = 600_000L/)
  assert.match(service, /viewingBudget\.permittedUntil/)
  assert.match(
    service,
    /powerRestricted = power\?\.isPowerSaveMode == true \|\| power\?\.isDeviceIdleMode == true/,
  )
  assert.match(service, /mainHandler\.postDelayed\(viewingBoostTimer/)
  assert.match(map, /synchronizeActiveViewing/)
  assert.match(map, /@user-pan="selectedFollowId = undefined"/)
  assert.match(mapComponent, /target\.on\('dragstart', \(\) => emit\('userPan'\)\)/)
})

test('a source can opt out, and network-only never enables GPS in a boost', () => {
  assert.match(behavior, /activeViewingBoost: z\.boolean\(\)\.optional\(\)/)
  assert.match(service, /optBoolean\("activeViewingBoost", true\) != false/)
  assert.match(service, /!networkOnlyLocationRequested\(\) && locationGrant\(this\) == "fine"/)
})

test('network location availability is part of the saved sharing readiness', () => {
  const plugin = fs.readFileSync(android + 'ConstellationAndroidPlugin.kt', 'utf8')
  const settings = fs.readFileSync('src/components/SettingsSheet.vue', 'utf8')
  const setup = fs.readFileSync('src/android/backgroundSharing.ts', 'utf8')
  assert.match(plugin, /networkProviderEnabled/)
  assert.match(plugin, /var backgroundIntervalMinutes: Int = 10/)
  assert.match(setup, /networkProviderEnabled: z\.boolean\(\)\.optional\(\)/)
  assert.match(settings, /label: 'Network location'/)
  assert.match(settings, /background positions pause while the app is closed/)
})

test('active-viewing boosts fade back to the cadence in bounded steps', () => {
  const decay = fs.readFileSync(android + 'BoostDecay.kt', 'utf8')
  const decayTest = fs.readFileSync(
    'src-tauri/plugins/constellation-android/android/src/test/java/space/taskyon/constellation/plugin/BoostDecayTest.kt',
    'utf8',
  )
  const policy = fs.readFileSync(android + 'LocationWatchPolicy.kt', 'utf8')
  const policyTest = fs.readFileSync(
    'src-tauri/plugins/constellation-android/android/src/test/java/space/taskyon/constellation/plugin/LocationWatchPolicyTest.kt',
    'utf8',
  )
  assert.match(decay, /const val BOOST_INTERVAL_MS = 15_000L/)
  assert.match(decay, /2 \* 60_000L to 30_000L/)
  assert.match(decay, /5 \* 60_000L to 60_000L/)
  assert.match(decay, /11 \* 60_000L to 120_000L/)
  assert.match(decay, /21 \* 60_000L to 300_000L/)
  // The service delegates interval selection to a pure policy function with JVM tests.
  assert.match(service, /watchIntervalMs\(\s+sampling = sampling,/)
  assert.match(policy, /return BoostDecay\.intervalMs\(sinceBoostEndMs, cadenceMs, ladderEnabled\)/)
  assert.match(service, /BoostDecay\.nextChangeAtMs\(sinceBoostEnd, cadence\)/)
  assert.match(service, /private var decayLadderAllowed = false/)
  assert.match(service, /decayLadderAllowed = boostEnabled && !powerRestricted/)
  assert.match(service, /boostEndedAtElapsed = -1L/)
  assert.match(service, /private fun scheduleDecayStep\(nowElapsed: Long\)/)
  assert.match(service, /currentWatchIntervalMs = interval/)
  assert.match(service, /appliedSampling = "\$sampling:\$interval:/)
  assert.match(decayTest, /theLadderFadesInFiveSteps/)
  assert.match(decayTest, /restrictedOrDisabledBoostsSkipStraightToTheCadence/)
  assert.match(policyTest, /hiddenBoostUsesTheBalancedPresetAndThenTheLadder/)
  assert.match(policyTest, /restrictedOrDisabledBoostsUseTheCadenceImmediately/)
})
