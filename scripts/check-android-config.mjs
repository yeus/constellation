import assert from 'node:assert/strict'
import fs from 'node:fs'

const readJson = (path) => JSON.parse(fs.readFileSync(path, 'utf8'))
const tauri = readJson('src-tauri/tauri.conf.json')
const capability = readJson('src-tauri/capabilities/mobile.json')
const iosCapability = readJson('src-tauri/capabilities/ios.json')
const desktopCapability = readJson('src-tauri/capabilities/desktop.json')
const viteConfig = fs.readFileSync('vite.config.ts', 'utf8')
const indexHtml = fs.readFileSync('index.html', 'utf8')
const legacyCompat = fs.readFileSync('public/legacy-compat.js', 'utf8')
const pmtilesRuntime = fs.readFileSync('src/map/pmtiles.ts', 'utf8')
const backgroundViteConfig = fs.readFileSync('vite.background.config.ts', 'utf8')
const cargo = fs.readFileSync('src-tauri/Cargo.toml', 'utf8')
const manifest = fs.readFileSync('src-tauri/gen/android/app/src/main/AndroidManifest.xml', 'utf8')
const serviceManifest = fs.readFileSync(
  'src-tauri/plugins/constellation-android/android/src/main/AndroidManifest.xml',
  'utf8',
)
const androidPlugin = fs.readFileSync(
  'src-tauri/plugins/constellation-android/android/src/main/java/space/taskyon/constellation/plugin/ConstellationAndroidPlugin.kt',
  'utf8',
)
const locationService = fs.readFileSync(
  'src-tauri/plugins/constellation-android/android/src/main/java/space/taskyon/constellation/plugin/LocationShareService.kt',
  'utf8',
)
const shareNotification = fs.readFileSync(
  'src-tauri/plugins/constellation-android/android/src/main/java/space/taskyon/constellation/plugin/ShareNotification.kt',
  'utf8',
)
const locationAccess = fs.readFileSync(
  'src-tauri/plugins/constellation-android/android/src/main/java/space/taskyon/constellation/plugin/AndroidLocationAccess.kt',
  'utf8',
)
const backgroundEntry = fs.readFileSync('src/android/backgroundEntry.ts', 'utf8')
const backgroundStatus = fs.readFileSync('src/android/backgroundRuntimeStatus.ts', 'utf8')
const returnCommand = fs.readFileSync('src/android/backgroundReturnCommand.ts', 'utf8')
const receiverFence = fs.readFileSync(
  'src-tauri/plugins/constellation-android/android/src/main/java/space/taskyon/constellation/plugin/ReceiverOwnershipFence.kt',
  'utf8',
)
const mapView = fs.readFileSync('src/views/MapView.vue', 'utf8')
const backgroundGradle = fs.readFileSync(
  'src-tauri/plugins/constellation-android/android/build.gradle.kts',
  'utf8',
)
const mobileBridge = fs.readFileSync(
  'src-tauri/plugins/constellation-android/src/mobile.rs',
  'utf8',
)
const tauriCommands = fs.readFileSync('src-tauri/src/lib.rs', 'utf8')

assert.equal(tauri.identifier, 'space.taskyon.constellation')
assert.equal(tauri.bundle.android.minSdkVersion, 29)
assert.match(viteConfig, /target:\s*mode === 'tauri' \? 'es2019' : 'es2022'/)
assert.ok(
  indexHtml.indexOf('/legacy-compat.js') < indexHtml.indexOf('/src/main.ts'),
  'legacy compatibility script must load before the module bundle',
)
assert.match(legacyCompat, /Object\.prototype\.hasOwnProperty\.call/)
assert.match(pmtilesRuntime, /maplibre-gl-worker\.mjs\?worker&url/)
assert.match(pmtilesRuntime, /setWorkerUrl\(state\.workerBootstrapUrl\)/)
assert.match(pmtilesRuntime, /JSON\.stringify\(compatibilityUrl\)/)
assert.match(pmtilesRuntime, /JSON\.stringify\(compiledWorkerUrl\)/)
assert.doesNotMatch(pmtilesRuntime, /maplibre-gl-csp-worker|importScripts/)
assert.match(backgroundViteConfig, /target:\s*'chrome74'/)
assert.match(backgroundViteConfig, /legacy-compat\.js/)
assert.match(backgroundViteConfig, /banner/)
assert.match(backgroundViteConfig, /\\n;`/)
assert.match(
  backgroundGradle,
  /inputs\.file\(workspaceRoot\.resolve\("public\/legacy-compat\.js"\)\)/,
)
assert.deepEqual(tauri.plugins['deep-link'].mobile, [
  {
    scheme: ['https'],
    host: 'constellation.taskyon.space',
    pathPrefix: ['/'],
    appLink: true,
  },
])
assert.equal(capability.platforms.includes('android'), true)
assert.deepEqual(iosCapability.platforms, ['iOS'])
assert.equal(tauri.app.security.capabilities.includes('desktop'), true)
assert.equal(desktopCapability.platforms.includes('linux'), true)
assert.equal(desktopCapability.permissions.includes('core:default'), true)
assert.equal(capability.permissions.includes('deep-link:default'), true)
assert.equal(
  capability.permissions.some((permission) => permission.startsWith('geolocation:')),
  false,
)
assert.equal(iosCapability.permissions.includes('geolocation:allow-watch-position'), true)
assert.match(cargo, /tauri-plugin-deep-link = "=2\.4\.10"/)
assert.match(
  cargo,
  /\[target\.'cfg\(target_os = "ios"\)'\.dependencies\]\s+tauri-plugin-geolocation = "=2\.3\.3"/,
)
assert.doesNotMatch(cargo, /\[patch\.crates-io\]/)
assert.match(cargo, /tauri-plugin-constellation-android/)
for (const permission of [
  'android.permission.ACCESS_BACKGROUND_LOCATION',
  'android.permission.FOREGROUND_SERVICE_LOCATION',
  'android.permission.FOREGROUND_SERVICE_SPECIAL_USE',
  'android.permission.POST_NOTIFICATIONS',
]) {
  assert.match(manifest, new RegExp(permission))
}
assert.match(serviceManifest, /android:foregroundServiceType="location\\|specialUse"/)
assert.match(serviceManifest, /android\.app\.PROPERTY_SPECIAL_USE_FGS_SUBTYPE/)
assert.match(androidPlugin, /fun startBackgroundReceiver\(invoke: Invoke\)/)
assert.match(androidPlugin, /fun stopBackgroundReceiver\(invoke: Invoke\)/)
assert.match(manifest, /android\.intent\.action\.SEND/)
assert.match(manifest, /android:mimeType="text\/plain"/)
assert.match(androidPlugin, /fun takeSharedText\(invoke: Invoke\)/)
assert.match(androidPlugin, /fun loadPrivateState\(invoke: Invoke\)/)
assert.match(androidPlugin, /fun savePrivateState\(invoke: Invoke\)/)
assert.match(androidPlugin, /fun blockBackgroundViewer\(invoke: Invoke\)/)
assert.match(androidPlugin, /fun locationPermission\(invoke: Invoke\)/)
assert.match(androidPlugin, /fun requestLocationPermission\(invoke: Invoke\)/)
assert.match(androidPlugin, /fun startLocationWatch\(invoke: Invoke\)/)
assert.match(androidPlugin, /fun stopLocationWatch\(invoke: Invoke\)/)
assert.match(androidPlugin, /fun currentLocation\(invoke: Invoke\)/)
assert.match(androidPlugin, /invoke\.resolve\(JSObject\(\)\.put\("watchId",/)
assert.match(shareNotification, /ACTION_BLOCK_VIEWER/)
assert.match(locationService, /"block-viewer"/)
assert.match(backgroundEntry, /runtime\.blockViewer\(command\.shareId, command\.fingerprint\)/)
assert.match(
  backgroundGradle,
  /inputs\.property\("relayAddresses", providers\.environmentVariable\("VITE_CONSTELLATION_RELAY_ADDRS"\)/,
)
assert.match(mobileBridge, /"blockBackgroundViewer"/)
assert.ok(
  mobileBridge.includes('run_mobile_plugin_async'),
  'Android plugin calls must use the asynchronous Tauri bridge',
)
assert.ok(!tauriCommands.includes('run_blocking_native'), 'Android commands must not block workers')
assert.match(tauriCommands, /android_block_background_viewer/)
assert.doesNotMatch(manifest, /FOREGROUND_SERVICE_DATA_SYNC/)
assert.match(serviceManifest, /android:stopWithTask="false"/)
assert.match(androidPlugin, /requireNotificationPermission\(\)/)
assert.match(androidPlugin, /Allow notifications, then create the share again\./)
assert.doesNotMatch(androidPlugin, /getRunningServices/)
assert.match(androidPlugin, /ShareServiceContract\.serviceRunning/)
assert.match(locationService, /ShareServiceContract\.serviceRunning = true/)
assert.match(locationService, /ShareServiceContract\.serviceRunning = false/)
assert.match(androidPlugin, /ShareServiceContract\.startPending = true/)
assert.match(androidPlugin, /ShareServiceContract\.startPending && !running/)
assert.match(locationService, /ShareServiceContract\.startPending = false/)
assert.doesNotMatch(androidPlugin, /requestNotificationPermission\(\)/)
assert.match(locationAccess, /fun androidLocationListener/)
assert.match(locationAccess, /override fun onProviderDisabled/)
assert.match(locationAccess, /override fun onProviderEnabled/)
assert.match(locationAccess, /override fun onStatusChanged/)
assert.doesNotMatch(androidPlugin, /object\s*:\s*LocationListener/)
assert.doesNotMatch(locationService, /object\s*:\s*LocationListener/)
assert.match(locationService, /BALANCED_UPDATE_INTERVAL_MS = 15_000L/)
assert.match(locationService, /BALANCED_UPDATE_MINIMUM_DISTANCE_METRES = 15f/)
assert.match(locationService, /SAVER_UPDATE_INTERVAL_MS = 30_000L/)
assert.match(locationService, /SAVER_UPDATE_MINIMUM_DISTANCE_METRES = 25f/)
assert.match(locationService, /ACTION_RESTRICT_BACKGROUND_CHANGED/)
assert.match(locationService, /fun connectivityRestriction\(\): String\?/)
assert.match(locationService, /networkRestriction/)
assert.match(locationService, /fun needsLocation\(shares: JSONArray\?\): Boolean/)
assert.match(locationService, /"network-state"/)
assert.match(manifest, /android\.permission\.ACCESS_NETWORK_STATE/)
assert.match(manifest, /android\.permission\.CAMERA/)
assert.match(androidPlugin, /fun statusWithPolicy\(json: String\): JSObject/)
assert.match(androidPlugin, /invoke\.resolve\(statusWithPolicy\(initial\)\)/)
assert.match(
  androidPlugin,
  /const val STARTING_STATUS = "\{\\"state\\":\\"starting\\",\\"shares\\":\[\]/,
)
assert.match(androidPlugin, /if \(!status\.has\("shares"\).*org\.json\.JSONArray\(\)/)
assert.match(androidPlugin, /if \(!status\.has\("message"\).*status\.put\("message", ""\)/)
assert.match(mapView, /if \(creatingShare\.value\) return/)
assert.match(androidPlugin, /fun approveBackgroundReturnLink\(invoke: Invoke\)/)
assert.match(androidPlugin, /fun approveBackgroundViewer\(invoke: Invoke\)/)
assert.match(androidPlugin, /fun dismissBackgroundReturnOffer\(invoke: Invoke\)/)
assert.match(locationService, /"approve-return-link"/)
assert.match(locationService, /"approve-viewer"/)
assert.match(locationService, /"dismiss-return-offer"/)
assert.match(
  backgroundEntry,
  /await executeBackgroundReturnCommand\(state\.runtime, command, post\)/,
)
assert.match(backgroundEntry, /state\.runtime\.approveViewer\(command\.shareId, command\.peerId\)/)
assert.match(returnCommand, /await runtime\.approveReturnLink\(command\.shareId\)/)
assert.match(
  returnCommand,
  /await runtime\.dismissReturnOffer\(command\.shareId, command\.fingerprint\)/,
)
assert.match(
  androidPlugin,
  /fun approveBackgroundReturnLink[\s\S]*?parseArgs\(ShareIdArgs::class\.java\)[\s\S]*?ShareServiceContract\.ACTION_APPROVE_RETURN_LINK[\s\S]*?args\.shareId/,
)
assert.match(
  androidPlugin,
  /intent\?\.getStringExtra\(ShareServiceContract.EXTRA_REQUEST_ID\) != requestId/,
)
assert.match(androidPlugin, /postDelayed\(timeout, 30_000L\)/)
assert.match(locationService, /"command-complete"/)
assert.match(locationService, /sendBroadcast\(result\)/)
assert.match(backgroundEntry, /shareCount \+ next.endNotifications.length/)
assert.match(locationService, /status.optInt\("endNotificationCount", 0\) > 0/)
assert.match(mobileBridge, /"approveBackgroundReturnLink"/)
assert.match(mobileBridge, /"approveBackgroundViewer"/)
assert.match(mobileBridge, /"dismissBackgroundReturnOffer"/)
assert.match(tauriCommands, /android_approve_background_return_link/)
assert.match(tauriCommands, /android_approve_background_viewer/)
assert.match(tauriCommands, /android_dismiss_background_return_offer/)
assert.doesNotMatch(
  locationService,
  /checkSelfPermission\(this, Manifest\.permission\.ACCESS_FINE_LOCATION\)/,
)
assert.equal(/\?: store\.loadRequest\(\)/.test(locationService), false)
assert.equal(/store\.saveStatus\(status\.toString\(\)\)/.test(locationService), false)
assert.ok(
  /private fun persistStatusIfChanged\(status: JSONObject\)/.test(locationService),
  'Android service must persist only changed recovery status',
)
assert.ok(/if \(redacted == lastPersistedStatus\) return/.test(locationService))
assert.ok(/persistStatusIfChanged\(status\)/.test(locationService))
assert.match(locationService, /replace\(Regex\("#share=\[A-Za-z0-9_-\]\+"\), "#share=<redacted>"\)/)
assert.ok(
  /if \(webView == null && !runtimeStarting\) createRuntime\(\)/.test(locationService),
  'Android service must schedule only one hidden P2P runtime',
)
assert.doesNotMatch(
  locationService,
  /__constellationBackgroundCommand\?\./,
  'Injected Android service JavaScript must remain parseable by the API 29 WebView.',
)
assert.match(locationService, /remove\("returnOffers"\)/)
assert.match(backgroundStatus, /returnOffers: state\?\.returnOffers/)

assert.match(tauriCommands, /android_adopt_background_peer_name/)
assert.match(mobileBridge, /run_mobile_plugin_async\(\s*"adoptBackgroundPeerName"/)
assert.match(androidPlugin, /fun adoptBackgroundPeerName\(invoke: Invoke\)/)
assert.match(androidPlugin, /ACTION_ADOPT_PEER_NAME/)
assert.match(shareNotification, /ACTION_ADOPT_PEER_NAME/)
assert.match(locationService, /ACTION_ADOPT_PEER_NAME -> "adopt-peer-name"/)
assert.match(backgroundEntry, /state\.runtime\.adoptPeerName\(command\.peerId, command\.name\)/)

assert.match(tauriCommands, /android_clear_old_peers/)
assert.match(mobileBridge, /run_mobile_plugin_async\(\s*"clearOldPeers"/)
assert.match(androidPlugin, /fun clearOldPeers\(invoke: Invoke\)/)
assert.match(backgroundEntry, /state\.runtime\.clearOldPeers\(command\.protection\)/)
assert.match(locationService, /pendingCommandIds\.isNotEmpty\(\)/)
assert.match(locationService, /"idle", "stopped" -> stopWhenIdle\(\)/)

assert.match(locationService, /listOf\("oldSharing", "stoppedViewers", "peerNamePreferences"\)/)

// The native owner fence must merge source and receiver fields in one durable
// encrypted record, so a device can share and follow concurrently.
assert.doesNotMatch(androidPlugin, /Migrate outgoing shares before transferring viewer ownership/)
assert.match(receiverFence, /fun saveServiceState\(generation: Long, state: String\)/)
assert.match(receiverFence, /fun saveActivityState\(state: String\)/)
assert.match(receiverFence, /requireSameIdentity\(current, incoming\)/)
for (const field of ['followed', 'oldSeeing', 'pendingStopNotices', 'pendingReturns']) {
  assert.ok(receiverFence.includes(`"${field}"`), `receiver field ${field} must remain fenced`)
}
assert.match(receiverFence, /for \(key in RECEIVER_FIELDS\)/)
assert.match(receiverFence, /key !in RECEIVER_FIELDS/)
for (const command of [
  'android_sharing_setup',
  'android_enable_sharing_permissions',
  'android_open_sharing_system_settings',
  'android_set_sharing_behavior',
]) {
  assert.ok(tauriCommands.includes(command), `${command} must be registered`)
}
assert.match(mobileBridge, /run_mobile_plugin_async\("openSharingSystemSettings"/)
assert.match(androidPlugin, /fun openSharingSystemSettings\(invoke: Invoke\)/)
assert.match(androidPlugin, /isIgnoringBatteryOptimizations/)
assert.match(androidPlugin, /restrictBackgroundStatus/)
assert.match(androidPlugin, /requestPermissionForAlias\("backgroundLocation"/)
assert.match(androidPlugin, /requestPermissionForAlias\("notifications"/)
assert.match(
  androidPlugin,
  /if \(!locationManager\.isLocationEnabled \|\| locationGrant\(activity\) == "none"\)/,
)
assert.match(androidPlugin, /activity\.startService\(intent\)/)
assert.match(androidPlugin, /ContextCompat\.startForegroundService\(activity, intent\)/)
assert.match(
  locationService,
  /val location = locationGrant\(this\) != "none" &&[\s\S]{0,105}isLocationEnabled/,
)
assert.match(locationService, /LocationManager\.MODE_CHANGED_ACTION/)
assert.match(backgroundEntry, /state\.runtime\.setSharingBehavior\(command\.behavior\)/)
assert.match(
  backgroundEntry,
  /await state\.runtime\.importSourceShares\(parsePrivateStateJson\(command\.state\)\)/,
)
assert.match(mobileBridge, /"sharingSetup"/)
assert.match(mobileBridge, /"enableSharingPermissions"/)
assert.match(mobileBridge, /"setSharingBehavior"/)
assert.doesNotMatch(
  mapView.slice(
    mapView.indexOf('const migrateAndroidSourceShares'),
    mapView.indexOf('const backgroundStatus'),
  ),
  /generateKeyPair/,
)

console.log('Android configuration checks passed.')
