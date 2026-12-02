import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:http'

import { chromium, expect } from '@playwright/test'
import { generateKeyPair, privateKeyToProtobuf } from '@libp2p/crypto/keys'

import { compileAndroidWebViewExpression } from './android-cdp-source.mjs'
import { browserProcessEnvironment } from './browser-environment.mjs'
import {
  redactAndroidTestError,
  summarizeAndroidNativeCrash,
  summarizeAndroidComparisonJournal,
  summarizeNotificationPause,
  readOptionalLogDirectory,
} from './android-test-privacy.mjs'
import { parseStandbySoakMinutes } from './android-standby-soak.mjs'
import { parsePowerJournal, powerMatrixCases, runPowerMatrixCase } from './android-power-matrix.mjs'
import {
  DebuggerTimeoutError,
  DebuggerTransportError,
  evaluateReadOnlyWithRecovery,
} from './android-debugger-recovery.mjs'
import {
  networkFixtureAction,
  networkFixtureReceiver,
} from './android-network-location-fixture.mjs'

const packageName = 'space.taskyon.constellation'
const sdk = process.env.ANDROID_HOME
if (!sdk) throw new Error('ANDROID_HOME is required.')
const adbPath = `${sdk}/platform-tools/adb`
const adbEnvironment = { ...process.env }
delete adbEnvironment.ADB_SERVER_SOCKET

const adbFor = (serial, args) =>
  execFileSync(adbPath, [...(serial ? ['-s', serial] : []), ...args], {
    encoding: 'utf8',
    env: adbEnvironment,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
const adb = (args) => adbFor(process.env.ANDROID_SERIAL, args)
const injectTwoAndroidFix = (serial, longitude, latitude) => {
  if (!process.argv.includes('--network-location-fixture')) {
    adbFor(serial, ['emu', 'geo', 'fix', longitude, latitude])
    return
  }
  const result = adbFor(serial, [
    'shell',
    'am',
    'broadcast',
    '-n',
    networkFixtureReceiver,
    '-a',
    networkFixtureAction,
    '--es',
    'operation',
    'fix',
    '--es',
    'longitude',
    longitude,
    '--es',
    'latitude',
    latitude,
  ])
  assert.match(
    result,
    /Broadcast completed: result=0\b/,
    'mock network provider must accept the fix',
  )
}
const injectShareFlowLocation = (longitude, latitude) => {
  if (!process.argv.includes('--network-location-fixture')) {
    adb(['emu', 'geo', 'fix', longitude, latitude])
    return
  }
  const result = adb([
    'shell',
    'am',
    'broadcast',
    '-n',
    networkFixtureReceiver,
    '-a',
    networkFixtureAction,
    '--es',
    'operation',
    'fix',
    '--es',
    'longitude',
    longitude,
    '--es',
    'latitude',
    latitude,
  ])
  assert.match(
    result,
    /Broadcast completed: result=0\b/,
    'mock network provider must accept the fix',
  )
}

const retryMockLocationFix = (longitude, latitude) => {
  let nextFixAt = Date.now() + 8_000
  return () => {
    if (!process.argv.includes('--network-location-fixture') || Date.now() < nextFixAt) return
    injectShareFlowLocation(longitude, latitude)
    nextFixAt = Date.now() + 8_000
  }
}

const backgroundRuntimeCreations = (serial) =>
  adbFor(serial, ['logcat', '-d', '-s', 'ConstellationRuntime:I', '*:S'])
    .split('\n')
    .filter((line) => line.includes('background-runtime-created')).length
const backgroundRuntimeLogs = (serial) =>
  adbFor(serial, ['logcat', '-d', '-s', 'ConstellationRuntime:V', '*:S'])
    .split('\n')
    .filter((line) =>
      /background-runtime-created|runtime-error|private-state-(?:load|save)-failed/.test(line),
    )
    .slice(-20)
const grantIfSupported = (permission) => {
  try {
    adb(['shell', 'pm', 'grant', packageName, permission])
  } catch {
    // Android versions before the permission was introduced reject the grant.
  }
}
const wait = (milliseconds) =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds)
  })

const waitFor = async (check, label, timeout = 60_000) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await check()) return
    await wait(250)
  }
  throw new Error(`Timed out waiting for ${label}.`)
}

const stopChild = async (child) => {
  if (!child) return
  try {
    if (process.platform === 'win32') child.kill('SIGTERM')
    else process.kill(-child.pid, 'SIGTERM')
  } catch {
    child.kill('SIGTERM')
  }
  await new Promise((resolve) => {
    if (child.exitCode !== null) resolve()
    else child.once('exit', resolve)
  })
}

const startWebServer = async (mode = 'dev') => {
  const command =
    mode === 'preview'
      ? ['preview', '--outDir', 'dist-tauri', '--host', '127.0.0.1', '--port', '4173']
      : ['dev', '--host', '127.0.0.1', '--port', '4173']
  const child = spawn('yarn', command, {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'ignore',
    detached: process.platform !== 'win32',
  })
  try {
    await waitFor(
      async () => {
        if (child.exitCode !== null) throw new Error('The local Constellation server exited.')
        try {
          return (await fetch('http://127.0.0.1:4173/')).ok
        } catch {
          return false
        }
      },
      'the local Constellation server',
      180_000,
    )
    return child
  } catch (error) {
    await stopChild(child)
    throw error
  }
}

const startLocalRelay = async () => {
  const child = spawn(process.execPath, ['scripts/e2e-relay.mjs'], {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'ignore',
  })
  await waitFor(async () => {
    if (child.exitCode !== null) throw new Error('The local P2P relay exited before startup.')
    try {
      return (await fetch('http://127.0.0.1:9113/health')).ok
    } catch {
      return false
    }
  }, 'the local P2P relay')
  return child
}

const startCaptivePortalResponder = async (port) => {
  const requests = []
  const server = createServer((_request, response) => {
    requests.push(true)
    response.writeHead(302, {
      Location: 'http://portal.invalid/',
      'Content-Length': '0',
      Connection: 'close',
    })
    response.end()
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  return { server, requests }
}

const describeWebViewStartup = async (serial, port) => {
  const read = (args) => {
    try {
      return adbFor(serial, args)
    } catch {
      return ''
    }
  }
  const targets = await fetch('http://127.0.0.1:' + port + '/json/list', {
    signal: AbortSignal.timeout(3_000),
  })
    .then((response) => response.json())
    .catch(() => [])
  const pages = Array.isArray(targets) ? targets : []
  return {
    processAlive: Boolean(read(['shell', 'pidof', packageName]).trim()),
    activityListed: read(['shell', 'dumpsys', 'activity', 'activities']).includes(
      packageName + '/.MainActivity',
    ),
    targets: {
      total: pages.length,
      serviceRuntime: pages.filter(
        (page) => page.url === 'https://constellation.invalid/runtime.html',
      ).length,
      application: pages.filter(
        (page) =>
          page.type === 'page' &&
          /^https?:/.test(page.url ?? '') &&
          page.url !== 'https://constellation.invalid/runtime.html',
      ).length,
    },
    crash: summarizeAndroidNativeCrash(
      read(['logcat', '-b', 'crash', '-d', '-t', '200']),
      packageName,
    ),
  }
}

const waitForCdpPage = async (port, serial) => {
  let selected
  const startedAt = Date.now()
  try {
    await waitFor(
      async () => {
        try {
          const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
          const candidate = pages.find(
            (page) =>
              page.type === 'page' &&
              /^https?:/.test(page.url) &&
              page.url !== 'https://constellation.invalid/runtime.html',
          )
          if (!candidate?.webSocketDebuggerUrl) return false
          await wait(500)
          const nextPages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
          selected = nextPages.find(
            (page) => page.id === candidate.id && page.url === candidate.url,
          )
          return Boolean(selected?.webSocketDebuggerUrl)
        } catch {
          return false
        }
      },
      'the Android WebView debug page',
      75_000,
    )
  } catch (error) {
    throw new Error(
      'Android WebView did not expose the application page: ' +
        JSON.stringify(await describeWebViewStartup(serial, port)),
      { cause: error },
    )
  }
  if (Date.now() - startedAt > 30_000) {
    console.warn('[android-test] slow Android WebView debugger startup')
  }
  return selected
}

const connectCdp = async (serial = process.env.ANDROID_SERIAL, port = 9222) => {
  let pid
  const startedAt = Date.now()
  try {
    await waitFor(
      () => {
        try {
          pid = adbFor(serial, ['shell', 'pidof', packageName]).trim().split(/\s+/)[0]
          return Boolean(pid)
        } catch {
          return false
        }
      },
      'the Android app process',
      45_000,
    )
  } catch (error) {
    throw new Error(
      'Android app process did not start: ' +
        JSON.stringify(await describeWebViewStartup(serial, port)),
      { cause: error },
    )
  }
  if (Date.now() - startedAt > 30_000) {
    console.warn('[android-test] slow Android app process startup')
  }
  adbFor(serial, ['forward', `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`])
  const pending = new Map()
  const persistenceTrace = []
  const ipcTrace = []
  let nextId = 0
  let socket
  const onMessage = ({ data }) => {
    const message = JSON.parse(String(data))
    if (message.method === 'Runtime.consoleAPICalled') {
      for (const argument of message.params?.args ?? []) {
        const marker = argument.value
        if (
          typeof marker === 'string' &&
          /^\[constellation-persist\] (follow-save-queued|native-save-start|native-save-complete)$/.test(
            marker,
          )
        ) {
          persistenceTrace.push(marker.slice('[constellation-persist] '.length))
          if (persistenceTrace.length > 32) persistenceTrace.shift()
        }
        if (marker === '[constellation-ipc] native-save-eval-received') {
          ipcTrace.push('native-save-eval-received')
          if (ipcTrace.length > 32) ipcTrace.shift()
        }
        const frameworkMarker =
          typeof marker === 'string'
            ? marker.match(
                /^\[constellation-tauri\] (callback-(?:eval-(?:entered|returned|threw)|known-(?:true|false)))$/,
              )?.[1]
            : undefined
        if (frameworkMarker) {
          ipcTrace.push(frameworkMarker)
          if (ipcTrace.length > 32) ipcTrace.shift()
        }
        if (typeof marker === 'string' && marker.startsWith("[TAURI] Couldn't find callback id")) {
          ipcTrace.push('callback-not-found')
          if (ipcTrace.length > 32) ipcTrace.shift()
        }
      }
    }
    const request = pending.get(message.id)
    if (!request) return
    pending.delete(message.id)
    if (message.error) request.reject(new Error(message.error.message))
    else request.resolve(message.result)
  }
  const onClose = () => {
    for (const request of pending.values()) {
      request.reject(new DebuggerTransportError('Android WebView debugger disconnected.'))
    }
    pending.clear()
  }
  const openSocket = async (openAttempt = 0) => {
    const page = await waitForCdpPage(port, serial)
    const candidate = new WebSocket(page.webSocketDebuggerUrl)
    candidate.addEventListener('message', onMessage)
    candidate.addEventListener('close', onClose)
    await new Promise((resolve, reject) => {
      candidate.addEventListener('open', resolve, { once: true })
      candidate.addEventListener('error', reject, { once: true })
    })
    candidate.send(JSON.stringify({ id: ++nextId, method: 'Runtime.enable' }))
    const handshakeId = ++nextId
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(handshakeId)
        reject(new Error('Android WebView debugger handshake timed out.'))
      }, 5_000)
      pending.set(handshakeId, {
        resolve: () => {
          clearTimeout(timeout)
          resolve()
        },
        reject: (error) => {
          clearTimeout(timeout)
          reject(error)
        },
      })
      candidate.send(
        JSON.stringify({
          id: handshakeId,
          method: 'Runtime.evaluate',
          params: { expression: 'document.readyState', returnByValue: true },
        }),
      )
    }).catch(async (error) => {
      candidate.close()
      if (openAttempt >= 5) throw error
      await wait(500)
      return undefined
    })
    if (candidate.readyState !== WebSocket.OPEN) {
      if (openAttempt >= 5) throw new Error('Android WebView debugger did not connect.')
      await wait(500)
      return openSocket(openAttempt + 1)
    }
    socket = candidate
  }
  await openSocket()
  const reconnect = async () => {
    try {
      socket?.close()
    } catch {
      /* The previous debugger socket is already closed. */
    }
    pending.clear()
    const currentPid = adbFor(serial, ['shell', 'pidof', packageName]).trim().split(/\s+/)[0] ?? pid
    adbFor(serial, [
      'forward',
      `tcp:${port}`,
      `localabstract:webview_devtools_remote_${currentPid}`,
    ])
    await openSocket()
  }
  return createCdpClient({
    pending,
    nextId: () => ++nextId,
    persistenceTrace: () => [...persistenceTrace],
    ipcTrace: () => [...ipcTrace],
    serial,
    reconnect,
    send: (payload) => socket.send(payload),
    close: () => socket.close(),
  })
}

const startWithSharedText = (shareUrl, serial = process.env.ANDROID_SERIAL) => {
  try {
    return adbFor(serial, [
      'shell',
      'am',
      'start',
      '-n',
      `${packageName}/.MainActivity`,
      '-a',
      'android.intent.action.SEND',
      '-t',
      'text/plain',
      '--es',
      'android.intent.extra.TEXT',
      shareUrl,
    ])
  } catch {
    throw new Error('Android could not receive the synthetic share invitation.')
  }
}

const createCdpClient = ({
  pending,
  nextId,
  persistenceTrace,
  ipcTrace,
  serial,
  reconnect,
  send,
  close,
}) => {
  const command = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId()
      const timeout = setTimeout(() => {
        pending.delete(id)
        const operation = [
          'android_start_background_share',
          'android_background_share_status',
          'android_load_private_state',
          'android_receiver_ownership',
          'android_current_location',
          'document.readyState',
          'document.querySelector',
          'document.body',
        ].find((name) => params.expression?.includes(name))
        let activity = 'unavailable'
        let rendererExit = false
        let fatalNative = false
        let exceptions = []
        let crash = {}
        try {
          const resumed = adbFor(serial, ['shell', 'dumpsys', 'activity', 'activities'])
            .split('\n')
            .filter((line) => line.includes('ResumedActivity'))
            .join('\n')
          activity = resumed.includes(packageName)
            ? 'app'
            : resumed.includes('settings')
              ? 'settings'
              : resumed.includes('launcher')
                ? 'launcher'
                : resumed.includes('permission') || resumed.includes('packageinstaller')
                  ? 'permission'
                  : resumed.includes('null')
                    ? 'none'
                    : 'other'
          const logs = adbFor(serial, ['logcat', '-d', '-t', '10000'])
          rendererExit = /onRenderProcessGone|Render process.*crash|renderer.*crash/i.test(logs)
          fatalNative = /Fatal signal/.test(logs)
          const crashLogs = adbFor(serial, ['logcat', '-b', 'crash', '-d', '-t', '500'])
          crash = summarizeAndroidNativeCrash(crashLogs, packageName)
          exceptions = [
            ...new Set(
              logs.match(/(?:java|android|org|com)\.[A-Za-z0-9_.$]+(?:Exception|Error)/g) ?? [],
            ),
          ].slice(-8)
        } catch {
          /* Diagnostic failure must not mask the debugger failure. */
        }
        reject(
          new DebuggerTimeoutError(
            `Android WebView debugger did not answer ${method} (${operation ?? 'command'}) within 30 seconds; IPC markers: ${JSON.stringify(ipcTrace())}; activity: ${activity}; rendererExit: ${rendererExit}; fatalNative: ${fatalNative}; exceptionClasses: ${JSON.stringify(exceptions)}; crash: ${JSON.stringify(crash)}.`,
          ),
        )
      }, 30_000)
      pending.set(id, {
        resolve: (response) => {
          clearTimeout(timeout)
          resolve(response)
        },
        reject: (error) => {
          clearTimeout(timeout)
          reject(error)
        },
      })
      try {
        send(
          JSON.stringify({
            id,
            method,
            params,
          }),
        )
      } catch (error) {
        pending.get(id)?.reject(error)
        pending.delete(id)
      }
    })
  return {
    persistenceTrace,
    ipcTrace,
    evaluate: async (expression) => {
      const compatibleExpression = await compileAndroidWebViewExpression(expression)
      const response = await evaluateReadOnlyWithRecovery({
        expression,
        reconnect,
        evaluate: () =>
          command('Runtime.evaluate', {
            expression: compatibleExpression,
            awaitPromise: true,
            returnByValue: true,
            userGesture: true,
          }),
      })
      if (response.exceptionDetails) {
        const description =
          response.exceptionDetails.exception?.description ?? response.exceptionDetails.text
        throw new Error(description)
      }
      return response.result.value
    },
    tap: async (x, y) => {
      await command('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      await command('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    },
    installOnNewDocument: async (source) => {
      await command('Page.enable', {})
      return command('Page.addScriptToEvaluateOnNewDocument', { source })
    },
    reload: () => command('Page.reload', { ignoreCache: true }),
    close,
    serial,
  }
}

const clickButton = (cdp, label) =>
  cdp.evaluate(`(() => {
  // Icon-only buttons such as Open menu expose their name only through aria-label.
  const button = [...document.querySelectorAll("button")]
    .find((candidate) => candidate.getAttribute('aria-label') === ${JSON.stringify(label)} ||
      candidate.textContent?.includes(${JSON.stringify(label)}));
  if (!button) return false;
  button.click();
  return true;
})()`)

const openNativePeerList = async (cdp) => {
  await waitFor(
    () => cdp.evaluate(`Boolean(document.querySelector('button.dock-peers'))`),
    'the compact Android peer dock',
  )
  const alreadyOpen = await cdp.evaluate(`(() => {
    const list = document.querySelector('.peer-list');
    return Boolean(list && list.getClientRects().length > 0);
  })()`)
  if (!alreadyOpen) {
    const opened = await cdp.evaluate(`(() => {
      const dock = document.querySelector('button.dock-peers');
      if (!dock) return false;
      dock.click();
      return true;
    })()`)
    assert.equal(opened, true)
    await waitFor(
      () => cdp.evaluate(`Boolean(document.querySelector('.peer-list'))`),
      'Android peer list',
    )
  }
}

const selectNativePeerFilter = async (cdp, filter) => {
  await openNativePeerList(cdp)
  await waitFor(
    async () => {
      const state = await cdp.evaluate(`(() => {
        const menu = document.querySelector('.peer-list__filter-menu');
        if (menu) menu.open = true;
        const button = [...document.querySelectorAll('.peer-list__filter-options button')]
          .find((candidate) => candidate.textContent?.trim() === ${JSON.stringify(filter)});
        if (!button) return 'missing';
        if (button.getAttribute('aria-pressed') !== 'true') {
          button.click();
          return 'clicked';
        }
        return 'selected';
      })()`)
      return state === 'selected'
    },
    `Android ${filter} peer filter`,
    10_000,
  )
}

const expandNativePeerRows = (cdp) =>
  cdp.evaluate(`(() => {
    const rows = [...document.querySelectorAll('.peer-list__item:not([open]) > .peer-list__summary')];
    rows.forEach((summary) => summary.click());
    document.querySelectorAll('.peer-list__advanced').forEach((details) => { details.open = true; });
    return rows.length;
  })()`)

const clickNativePeerAction = async (cdp, filter, label) => {
  await selectNativePeerFilter(cdp, filter)
  await expandNativePeerRows(cdp)
  const clicked = await cdp.evaluate(`(() => {
    const button = [...document.querySelectorAll('.peer-list button')]
      .find((candidate) => candidate.textContent?.trim() === ${JSON.stringify(label)});
    if (!button) return false;
    button.click();
    return true;
  })()`)
  assert.equal(clicked, true, `find Android peer-list action: ${label}`)
}

const waitForNativeApp = async (cdp, label) =>
  waitFor(() => cdp.evaluate(`Boolean(document.querySelector('button.dock-peers'))`), label)

const readAndroidRestartState = async (cdp) => {
  const [native, protectedCounts] = await Promise.all([
    readBackgroundTransportSummary(cdp)
      .then(({ state, peerStatus, activeShares, endedReasons, sessionEvents }) => ({
        state,
        peerStatus,
        activeShares,
        endedReasons,
        sessionEvents,
      }))
      .catch((error) => ({ failureClass: error instanceof Error ? error.name : 'UnknownError' })),
    cdp
      .evaluate(
        `(async () => {
      const invoke = window.__TAURI_INTERNALS__?.invoke
      if (!invoke) return { bridgeAvailable: false }
      try {
        const saved = JSON.parse((await invoke('android_load_private_state')).state)
        return {
          bridgeAvailable: true,
          uiShares: saved.shares?.length ?? 0,
          uiFollows: saved.followed?.length ?? 0,
          uiEndedShares: saved.endedShares?.length ?? 0,
        }
      } catch {
        return { bridgeAvailable: true, privateStoreReadable: false }
      }
    })()`,
      )
      .catch((error) => ({ failureClass: error instanceof Error ? error.name : 'UnknownError' })),
  ])
  return {
    native,
    protectedCounts,
    serviceRunning: adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
      'LocationShareService',
    ),
  }
}

const restartAndroidApp = async (cdp, expectedText = 'Sharing 1', beforeRestart) => {
  cdp?.close()
  adb(['shell', 'am', 'force-stop', packageName])
  adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
  const observations = []
  let finalDiagnostic
  for (let attempt = 0; attempt < 8; attempt += 1) {
    let candidate
    try {
      candidate = await connectCdp()
      await wait(500)
      const state = await Promise.race([
        candidate.evaluate(`(() => {
          const dock = document.querySelector('button.dock-peers')
          const counts = (dock?.textContent ?? '').split(/[^0-9]+/).filter(Boolean).map(Number)
          return {
            ready: document.readyState,
            hasDock: Boolean(dock),
            sharingCount: counts[0] ?? null,
            seeingCount: counts[1] ?? null,
            expectedVisible: document.body?.innerText?.includes(${JSON.stringify(expectedText)}) === true,
          }
        })()`),
        wait(5_000).then(() => null),
      ])
      observations.push(state ?? { evaluationTimedOut: true })
      if (state?.expectedVisible) return candidate
      if (attempt === 7) {
        finalDiagnostic = await Promise.race([
          readAndroidRestartState(candidate),
          wait(6_000).then(() => ({ timedOut: true })),
        ])
      }
    } catch (error) {
      // Only record the failure class, never debugger payloads or private UI content.
      observations.push({ failureClass: error instanceof Error ? error.name : 'UnknownError' })
    }
    candidate?.close()
    await wait(1_000)
  }
  throw new Error(
    `Android app did not stabilize after process restart: ${JSON.stringify({ observations, beforeRestart, afterRestart: finalDiagnostic })}`,
  )
}

const tapAndroidButton = async (cdp, label, attempts = 16) => {
  let previous
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const center = await cdp.evaluate(`(async () => {
      const button = [...document.querySelectorAll('button')]
        .find((candidate) => candidate.textContent?.trim() === ${JSON.stringify(label)});
      if (!button) return null;
      button.scrollIntoView({ block: 'center', inline: 'nearest' });
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const rect = button.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      if (!hit || (hit !== button && !button.contains(hit))) return null;
      return { x, y };
    })()`)
    if (!center) {
      previous = undefined
      await wait(200)
      continue
    }
    if (previous && Math.abs(previous.x - center.x) < 1 && Math.abs(previous.y - center.y) < 1) {
      await cdp.tap(center.x, center.y)
      return true
    }
    previous = center
    await wait(200)
  }
  return false
}

const dismissAndroidSettingsSheet = async (cdp) => {
  await waitFor(
    async () => {
      if (await cdp.evaluate(`Boolean(document.querySelector('.settings-sheet'))`)) return true
      const behavior = await cdp.evaluate(
        `window.__TAURI_INTERNALS__?.invoke('android_sharing_setup').then((setup) => setup?.behavior ?? null)`,
      )
      return Boolean(behavior)
    },
    'Android first-run sharing settings decision',
    10_000,
  )
  if (!(await cdp.evaluate(`Boolean(document.querySelector('.settings-sheet'))`))) return
  assert.equal(await clickAriaButton(cdp, 'Close settings'), true)
  await waitFor(
    () => cdp.evaluate(`!document.querySelector('.settings-sheet')`),
    'closed Android sharing settings',
  )
}

const openAndroidMenu = async (cdp) => {
  if (await cdp.evaluate(`Boolean(document.querySelector('.app-menu'))`)) return true
  return clickAriaButton(cdp, 'Open menu')
}

const clickAriaButton = (cdp, label) =>
  cdp.evaluate(`(() => {
    const button = document.querySelector('button[aria-label=${JSON.stringify(label)}]');
    if (!button) return false;
    button.click();
    return true;
  })()`)

const androidTextIncludes = (cdp, text) =>
  cdp.evaluate(`document.body?.innerText?.includes(${JSON.stringify(text)}) === true`)

const parseReceivedUpdateCount = (text) => {
  const value = text?.match(/Updates received this session:\s*(\d+)/)?.[1]
  return value === undefined ? null : Number(value)
}
const receivedUpdateCount = async (viewer) => {
  const text = await viewer
    .locator('.peer-list article.peer-link-item')
    .filter({ hasText: 'Last location:' })
    .first()
    .textContent()
  const count = parseReceivedUpdateCount(text)
  if (count === null)
    throw new Error('Android test expected a numeric received-update counter in the peer details.')
  return count
}

const fillAndroidInput = (cdp, label, value) =>
  cdp.evaluate(`(() => {
    const input = document.querySelector('input[aria-label=${JSON.stringify(label)}]');
    if (!input) return false;
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`)

// Exercise the UI clipboard action in the WebView without depending on host clipboard state.
const setAndroidTestClipboard = (cdp, text) =>
  cdp.evaluate(`(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { readText: async () => ${JSON.stringify(text)} },
    });
    return true;
  })()`)

const closeAndroidDialog = (cdp) =>
  cdp.evaluate(`(() => {
    const button = document.querySelector('[role="dialog"] button[aria-label="Close"]');
    if (!button) return false;
    button.click();
    return true;
  })()`)

const readAndroidShareLink = async (cdp) => {
  let url
  await waitFor(
    async () => {
      url = await cdp.evaluate(
        'document.querySelector("input[aria-label=\\"Share link\\"]")?.value',
      )
      return typeof url === 'string' && url.includes('#share=')
    },
    'the Android share link',
    90_000,
  )
  return url
}

const readAndroidSettingsDiagnostic = async (cdp) => {
  const ui = await cdp.evaluate(`(async () => {
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    const [setup, status] = invoke ? await Promise.all([
      invoke('android_sharing_setup').catch((error) => ({ error: String(error) })),
      invoke('android_background_share_status').catch((error) => ({ error: String(error) })),
    ]) : [];
    const sheet = document.querySelector('.settings-sheet');
    const background = [...(sheet?.querySelectorAll('button') ?? [])].find((button) =>
      button.textContent?.includes('In background'));
    const save = [...(sheet?.querySelectorAll('button') ?? [])].find((button) =>
      button.textContent?.includes('Save settings'));
    return {
      settingsOpen: Boolean(sheet),
      backgroundDisabled: background?.disabled,
      backgroundSelected: background?.getAttribute('aria-pressed'),
      saveDisabled: save?.disabled,
      settingsError: sheet?.querySelector('.settings-error')?.textContent?.trim() || '',
      nativeSetup: setup,
      nativeStatus: status && {
        state: status.state,
        peerStatus: status.peerStatus,
        shareCount: status.shares?.length,
        message: status.message,
      },
    };
  })()`)
  const services = await Promise.resolve()
    .then(() => adb(['shell', 'dumpsys', 'activity', 'services', packageName]))
    .catch(() => '')
  return {
    ...ui,
    locationServiceRunning: services.includes('LocationShareService'),
    backgroundRuntimeCreations: backgroundRuntimeCreations(process.env.ANDROID_SERIAL),
    backgroundRuntimeLogs: backgroundRuntimeLogs(process.env.ANDROID_SERIAL),
    webViewIpcMarkers: cdp.ipcTrace(),
  }
}

const configureAndroidBackgroundSharing = async (cdp) => {
  const initialSetup = await cdp.evaluate(
    `window.__TAURI_INTERNALS__?.invoke('android_sharing_setup')`,
  )
  const hasSavedBehavior = Boolean(initialSetup?.behavior)
  if (!hasSavedBehavior) {
    await waitFor(
      () => cdp.evaluate('Boolean(document.querySelector(".settings-sheet"))'),
      'first-run Android sharing settings',
    )
  }
  const setupOpen = await cdp.evaluate('Boolean(document.querySelector(".settings-sheet"))')
  if (!setupOpen) {
    assert.equal(await clickButton(cdp, 'Open menu'), true)
    assert.equal(await clickButton(cdp, 'Settings'), true)
  }
  assert.equal(await clickButton(cdp, 'In background'), true)
  assert.equal(await clickButton(cdp, 'Save settings'), true)
  try {
    await waitFor(
      () => cdp.evaluate('!document.querySelector(".settings-sheet")'),
      'saved global Android background settings',
    )
  } catch (error) {
    const state = await readAndroidSettingsDiagnostic(cdp)
    throw new Error(`Android background settings did not save: ${JSON.stringify(state)}`, {
      cause: error,
    })
  }
}

// Receiving saved shares never needs local-location permission. Complete
// initial settings in foreground-only mode, not outgoing background mode.
const configureAndroidReceiverOnly = async (cdp) => {
  const setup = await cdp.evaluate(`window.__TAURI_INTERNALS__?.invoke('android_sharing_setup')`)
  if (!setup?.behavior) {
    await waitFor(
      () => cdp.evaluate('Boolean(document.querySelector(".settings-sheet"))'),
      'first-run receiver-only settings',
    )
    assert.equal(await clickButton(cdp, 'While app is open'), true)
    assert.equal(await clickButton(cdp, 'Save settings'), true)
    await waitFor(
      () => cdp.evaluate('!document.querySelector(".settings-sheet")'),
      'receiver-only foreground settings saved',
    )
  }
  const permissions = await cdp.evaluate(
    `window.__TAURI_INTERNALS__?.invoke('android_sharing_setup').then((setup) => setup.permissions)`,
  )
  assert.equal(permissions.location, false, 'receiver must not acquire local-location permission')
  assert.equal(
    permissions.background,
    false,
    'receiver must not acquire background-location permission',
  )
}

const createAndroidShare = async (cdp, name, { persistent = false, capacity = 10 } = {}) => {
  await configureAndroidBackgroundSharing(cdp)
  // The first-run settings save uses its own short-lived background runtime.
  adbFor(cdp.serial, ['logcat', '-c'])
  await clickNativePeerAction(cdp, 'All', 'Share location')
  assert.equal(await fillAndroidInput(cdp, 'Name to share', name), true)
  assert.equal(
    await cdp.evaluate(`(() => {
      const option = [...document.querySelectorAll('[aria-labelledby="share-title"] button')]
        .find((button) => button.textContent?.trim() === ${JSON.stringify(String(capacity))});
      if (!option) return false;
      option.click();
      return true;
    })()`),
    true,
    'select Android viewer capacity',
  )
  if (capacity === 1) {
    assert.equal(
      await cdp.evaluate(
        `Boolean(document.querySelector('[aria-labelledby="share-title"] .warning input[type="checkbox"]')?.checked)`,
      ),
      true,
      'single viewer requires explicit source approval',
    )
  }
  if (persistent) {
    assert.equal(await clickButton(cdp, 'Until stopped'), true)
    assert.equal(
      await cdp.evaluate(`(() => {
        const checkbox = document.querySelector('.warning input[type="checkbox"]')
        if (!checkbox) return false
        checkbox.click()
        return checkbox.checked
      })()`),
      true,
      'unlimited-duration test sharing requires explicit acknowledgement',
    )
  }
  assert.equal(
    await cdp.evaluate(`([...document.querySelectorAll('button')].some((button) =>
      button.textContent?.trim() === ${JSON.stringify(String(capacity))} && button.getAttribute('aria-pressed') === 'true'))`),
    true,
    'selected viewer capacity on Android',
  )
  await waitFor(
    () =>
      cdp.evaluate(`([...document.querySelectorAll('button')].some((button) =>
        button.textContent?.includes('Create location link') && !button.disabled))`),
    'enabled Android Create location link action',
    30_000,
  )
  assert.equal(await clickButton(cdp, 'Create location link'), true)
  let url
  try {
    url = await readAndroidShareLink(cdp)
  } catch (error) {
    const state = await cdp.evaluate(`(async () => {
      const invoke = window.__TAURI_INTERNALS__?.invoke;
      const nativeStatus = invoke ? await invoke('android_background_share_status').catch((error) => ({ error: String(error) })) : undefined;
      const createButton = [...document.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('Create location link'));
      return {
        foregroundOnline: document.body?.innerText?.includes('P2P online') === true,
        shareDialog: Boolean(document.querySelector('[aria-labelledby="share-title"]')),
        createDisabled: createButton?.disabled,
        toast: document.querySelector('.toast')?.textContent?.trim() || '',
        connecting: document.body?.innerText?.includes('Connecting to the P2P network') === true,
        unreachable: document.body?.innerText?.includes('No reachable P2P address') === true,
        locationDenied: document.body?.innerText?.includes('Location permission denied') === true,
        locationWaiting: document.body?.innerText?.includes('Waiting for your location') === true,
        backgroundStarting: document.body?.innerText?.includes('Starting private P2P sharing') === true,
        nativeState: nativeStatus?.state,
        nativePeerStatus: nativeStatus?.peerStatus,
        nativeMessage: nativeStatus?.message,
        nativeShareCount: nativeStatus?.shares?.length,
      };
    })()`)
    throw new Error(`Android share link unavailable: ${JSON.stringify(state)}`, { cause: error })
  }
  assert.equal(await closeAndroidDialog(cdp), true)
  return url
}

const createBackgroundShareForSmoke = async (cdp) => {
  await waitForNativeApp(cdp, 'Android app startup')
  await configureAndroidBackgroundSharing(cdp)
  await clickNativePeerAction(cdp, 'All', 'Share location')
  await waitFor(
    () => cdp.evaluate(`Boolean(document.querySelector('[aria-labelledby="share-title"]'))`),
    'the share sheet',
  )
  assert.equal(await clickButton(cdp, 'Exact'), true)
  assert.equal(await clickButton(cdp, 'Create location link'), true)
  const url = await readAndroidShareLink(cdp)
  await closeAndroidDialog(cdp)
  return url
}

const assertNotificationPauseAction = async () => {
  await waitFor(() => {
    const dump = adb(['shell', 'dumpsys', 'notification', '--noredact'])
    return (
      dump.includes('pkg=space.taskyon.constellation') &&
      dump.includes('id=4107') &&
      dump.includes('actions=1') &&
      dump.includes('"Pause sharing"') &&
      dump.includes('startService') &&
      dump.includes('1 link') &&
      dump.includes('exact') &&
      dump.includes('next ends in')
    )
  }, 'Android notification sharing summary and Pause sharing PendingIntent')
}

const sharingNotificationPresent = () =>
  adb(['shell', 'cmd', 'notification', 'list'])
    .split(/\r?\n/)
    .some((key) => {
      const [, owner, id] = key.trim().split('|')
      return owner === packageName && id === '4107'
    })

const notificationActionCenter = async (actionLabel, titleLabel) => {
  adb(['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP'])
  adb(['shell', 'wm', 'dismiss-keyguard'])
  await wait(500)
  adb(['shell', 'cmd', 'statusbar', 'expand-notifications'])
  const dumpPath = '/sdcard/constellation-notification.xml'
  const center = (node) => {
    const bounds = node && node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
    return bounds
      ? {
          x: (Number(bounds[1]) + Number(bounds[3])) / 2,
          y: (Number(bounds[2]) + Number(bounds[4])) / 2,
        }
      : undefined
  }
  let failedDumps = 0
  let dumpFailure = 'none'
  try {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      // A headless emulator sometimes leaves the shade in a non-idle state
      // after Doze or keyguard dismissal. Restore the HOME/shade window
      // before retrying rather than silently skipping the actual tap.
      if (attempt === 3 || attempt === 7) {
        adb(['shell', 'cmd', 'statusbar', 'collapse'])
        adb(['shell', 'input', 'keyevent', 'KEYCODE_HOME'])
        await wait(750)
        adb(['shell', 'cmd', 'statusbar', 'expand-notifications'])
        await wait(750)
      }
      await wait(500)
      let xml
      try {
        const dumpResult = adb(['shell', 'uiautomator', 'dump', dumpPath])
        if (!dumpResult.includes('dumped to')) {
          dumpFailure = dumpResult.includes('null root node') ? 'null-root' : 'no-hierarchy'
          failedDumps += 1
          continue
        }
        xml = adb(['shell', 'cat', dumpPath])
      } catch (error) {
        // The command may return success without producing an XML hierarchy.
        // Keep only an error category; never log notification contents.
        dumpFailure = error?.status === 1 ? 'command-failed' : 'missing-xml'
        failedDumps += 1
        continue
      }
      const actionNode = xml.match(
        new RegExp(`<node\\b[^>]*(?:text|content-desc)="[^"]*${actionLabel}[^"]*"[^>]*/>`),
      )?.[0]
      const action = center(actionNode)
      if (action) return action

      const titleNode = xml.match(
        new RegExp(`<node\\b[^>]*(?:text|content-desc)="${titleLabel}"[^>]*\\/>`),
      )?.[0]
      const title = center(titleNode)
      if (!title) continue
      const expandNodes = [
        ...xml.matchAll(
          /<node\b[^>]*resource-id="[^"]*(?:alternate_expand_target|expand_button_icon|expand_button)[^"]*"[^>]*\/>/g,
        ),
      ]
        .map((match) => ({ node: match[0], point: center(match[0]) }))
        .filter(({ point }) => point)
        .sort((left, right) => Math.abs(left.point.y - title.y) - Math.abs(right.point.y - title.y))
      const nearest = expandNodes[0]?.point
      if (nearest) {
        adb(['shell', 'input', 'tap', String(Math.round(nearest.x)), String(Math.round(nearest.y))])
      } else {
        adb([
          'shell',
          'input',
          'swipe',
          String(Math.round(title.x)),
          String(Math.round(title.y)),
          String(Math.round(title.x)),
          String(Math.round(title.y + 180)),
          '250',
        ])
      }
    }
    throw new Error(
      `Android notification did not render the ${actionLabel} action after expanding the Constellation notification (unavailable UI dumps: ${failedDumps}/10, last failure: ${dumpFailure}).`,
    )
  } finally {
    try {
      adb(['shell', 'rm', '-f', dumpPath])
    } catch {
      // Best-effort diagnostic cleanup.
    }
  }
}

const revokePermission = (permission) => {
  try {
    adb(['shell', 'pm', 'revoke', packageName, permission])
  } catch {
    // Some platform versions reject revocation for permissions they do not expose.
  }
}

const setPermissionFlags = (permission, operation) => {
  for (const flag of ['user-set', 'user-fixed']) {
    try {
      adb(['shell', 'pm', operation, packageName, permission, flag])
    } catch {
      // Older platform versions may not expose all flag operations.
    }
  }
}

// A receiver-only device must not grant any location permissions. Mark an
// explicit denial before launching the Activity so Android does not suspend
// its WebView with an automatic system permission dialog during the smoke.
const denyReceiverLocation = (serial) => {
  for (const permission of [
    'android.permission.ACCESS_FINE_LOCATION',
    'android.permission.ACCESS_COARSE_LOCATION',
    'android.permission.ACCESS_BACKGROUND_LOCATION',
  ]) {
    adbFor(serial, ['shell', 'pm', 'revoke', packageName, permission])
    for (const flag of ['user-set', 'user-fixed']) {
      adbFor(serial, ['shell', 'pm', 'set-permission-flags', packageName, permission, flag])
    }
  }
}

const clickNotificationAction = async (actionLabel, titleLabel) => {
  const { x, y } = await notificationActionCenter(actionLabel, titleLabel)
  adb(['shell', 'input', 'tap', String(Math.round(x)), String(Math.round(y))])
}

const readNotificationPauseRequests = () => {
  const directory = 'files/reliability-journal-v1'
  const files = adb(['shell', 'run-as', packageName, 'ls', directory])
    .split(/\s+/)
    .filter((name) => /^\d{4}-\d{2}-\d{2}\.log$/.test(name))
  return summarizeNotificationPause(
    files
      .map((name) => adb(['shell', 'run-as', packageName, 'cat', `${directory}/${name}`]))
      .join('\n'),
  )
}

const readPauseIdentity = (cdp) =>
  cdp.evaluate(`(async () => {
  const status = await window.__TAURI_INTERNALS__.invoke('android_background_share_status');
  return {
    paused: status.paused,
    shares: (status.shares ?? []).map(({ shareId, expiresAt, paused }) => ({ shareId, expiresAt, paused })),
  };
})()`)

const verifyNativePause = async (original, paused) => {
  adb(['shell', 'cmd', 'statusbar', 'collapse'])
  adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
  const cdp = await connectCdp()
  try {
    await waitFor(
      async () => {
        const status = await readPauseIdentity(cdp)
        return (
          status.paused === paused &&
          status.shares.length === 1 &&
          status.shares[0].shareId === original.shareId &&
          status.shares[0].expiresAt === original.expiresAt &&
          (paused ? status.shares[0].paused === 'user' : status.shares[0].paused !== 'user')
        )
      },
      'native pause state and original link identity/expiry',
      30_000,
    )
  } finally {
    cdp.close()
  }
  adb(['shell', 'input', 'keyevent', 'KEYCODE_HOME'])
}

const waitForNotificationPause = async (paused) => {
  const readState = () => {
    const dump = adb(['shell', 'dumpsys', 'notification', '--noredact'])
    return {
      resumeAction: dump.includes('"Resume sharing"'),
      pauseAction: dump.includes('"Pause sharing"'),
      pausedTitle: dump.includes('Constellation sharing is paused'),
      activeTitle: dump.includes('Constellation is sharing your location'),
      oneLink: dump.includes('1 link'),
      expiry: dump.includes('next ends in'),
    }
  }
  try {
    await waitFor(
      () => {
        const state = readState()
        return (
          state.oneLink &&
          state.expiry &&
          (paused
            ? state.pausedTitle && state.resumeAction
            : state.activeTitle && state.pauseAction) &&
          readNotificationPauseRequests().some(
            (request) => request.origin === 'notification' && request.paused === paused,
          )
        )
      },
      `notification ${paused ? 'Pause' : 'Resume'} sharing action to change the same link`,
      30_000,
    )
  } catch (error) {
    const requests = readNotificationPauseRequests()
    throw new Error(
      'Notification transition failed: ' +
        JSON.stringify({
          expectedPaused: paused,
          ...readState(),
          requests,
        }),
      { cause: error },
    )
  }
}

const runNotificationPauseSmoke = async () => {
  try {
    adb(['shell', 'pm', 'clear', packageName])
    adb(['shell', 'am', 'force-stop', packageName])
    adb(['emu', 'geo', 'fix', '-70.0000', '40.0000'])
    grantIfSupported('android.permission.ACCESS_FINE_LOCATION')
    grantIfSupported('android.permission.ACCESS_BACKGROUND_LOCATION')
    grantIfSupported('android.permission.POST_NOTIFICATIONS')
    adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
    await wait(1_000)

    let original
    const cdp = await connectCdp()
    try {
      await createBackgroundShareForSmoke(cdp)
      const status = await readPauseIdentity(cdp)
      assert.equal(status.paused, false)
      assert.equal(status.shares.length, 1)
      original = status.shares[0]
      const cleared =
        await cdp.evaluate(`window.__TAURI_INTERNALS__.invoke('android_clear_old_peers', {
        protection: { peerIds: [], shareIds: [] },
      }).then(() => 'accepted').catch((error) => String(error))`)
      assert.equal(cleared, 'accepted', 'Android native clear-old command')
    } finally {
      cdp.close()
    }
    adb(['shell', 'input', 'keyevent', 'KEYCODE_HOME'])
    adb(['shell', 'input', 'keyevent', 'KEYCODE_HOME'])

    await waitFor(
      () =>
        adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
          'LocationShareService',
        ),
      'the Android foreground sharing service',
    )
    await assertNotificationPauseAction()
    await clickNotificationAction('Pause sharing', 'Constellation is sharing your location')
    await waitForNotificationPause(true)
    await waitFor(
      () =>
        adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
          'LocationShareService',
        ),
      'the foreground service to keep running while sharing is paused',
      20_000,
    )
    await verifyNativePause(original, true)
    await clickNotificationAction('Resume sharing', 'Constellation sharing is paused')
    await waitForNotificationPause(false)
    await verifyNativePause(original, false)
  } finally {
    try {
      adb(['shell', 'cmd', 'statusbar', 'collapse'])
    } catch {
      // Best-effort UI cleanup.
    }
    adb(['shell', 'am', 'force-stop', packageName])
  }
}

const runLocationOffSmoke = async () => {
  let cdp
  const setDeviceLocation = (enabled) =>
    adb(['shell', 'cmd', 'location', 'set-location-enabled', String(enabled)])
  try {
    adb(['shell', 'pm', 'clear', packageName])
    for (const permission of [
      'android.permission.ACCESS_FINE_LOCATION',
      'android.permission.ACCESS_COARSE_LOCATION',
      'android.permission.ACCESS_BACKGROUND_LOCATION',
      'android.permission.POST_NOTIFICATIONS',
    ]) {
      grantIfSupported(permission)
    }
    setDeviceLocation(false)
    adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
    cdp = await connectCdp()
    await waitForNativeApp(cdp, 'Android app with Location disabled')
    await waitFor(
      () => cdp.evaluate('Boolean(document.querySelector(".device-location-notice"))'),
      'device Location disabled banner',
    )
    const setup = await cdp.evaluate(`window.__TAURI_INTERNALS__?.invoke('android_sharing_setup')`)
    assert.equal(setup?.permissions?.servicesEnabled, false)
    await waitFor(
      () => cdp.evaluate('Boolean(document.querySelector(".settings-sheet"))'),
      'first-run settings while Location is disabled',
    )
    // Device Location being off does not revoke the stored background-sharing policy.
    const saved = await clickButton(cdp, 'Save settings')
    if (!saved) throw new Error('Sharing settings were not editable while Location was off.')
    await waitFor(
      () => cdp.evaluate('!document.querySelector(".settings-sheet")'),
      'settings save with device Location disabled',
    )
    await clickNativePeerAction(cdp, 'All', 'Share location')
    const disabled = await cdp.evaluate(`([...document.querySelectorAll('button')]
      .find(button => button.textContent?.includes('Create location link'))?.disabled)`)
    assert.equal(disabled, true, 'new outgoing shares must be disabled while Location is off')
    setDeviceLocation(true)
    await waitFor(
      () => cdp.evaluate('!document.querySelector(".device-location-notice")'),
      'automatic recovery when Android Location is switched back on',
      30_000,
    )
  } finally {
    setDeviceLocation(true)
    cdp?.close()
    adb(['shell', 'am', 'force-stop', packageName])
  }
}

const runPermissionDenialSmoke = async () => {
  let cdp
  const permissions = [
    'android.permission.ACCESS_FINE_LOCATION',
    'android.permission.ACCESS_COARSE_LOCATION',
    'android.permission.ACCESS_BACKGROUND_LOCATION',
  ]
  try {
    adb(['shell', 'pm', 'clear', packageName])
    for (const permission of permissions) {
      revokePermission(permission)
      setPermissionFlags(permission, 'set-permission-flags')
    }
    grantIfSupported('android.permission.POST_NOTIFICATIONS')
    adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
    cdp = await connectCdp()
    await waitForNativeApp(cdp, 'Android app startup')
    await waitFor(
      () => cdp.evaluate('Boolean(document.querySelector(".settings-sheet"))'),
      'first-run sharing setup',
    )
    assert.equal(
      await cdp.evaluate(
        `([...document.querySelectorAll('.settings-sheet button')].find(button => button.textContent?.includes('In background'))?.disabled)`,
      ),
      false,
    )
    assert.equal(await clickButton(cdp, 'While app is open'), true)
    assert.equal(await clickButton(cdp, 'Save settings'), true)
    try {
      await waitFor(
        () => cdp.evaluate('!document.querySelector(".settings-sheet")'),
        'explicit foreground choice',
      )
    } catch (error) {
      const state = await readAndroidSettingsDiagnostic(cdp)
      throw new Error(`Android foreground-only settings did not save: ${JSON.stringify(state)}`, {
        cause: error,
      })
    }
    await clickNativePeerAction(cdp, 'All', 'Share location')
    assert.equal(await clickButton(cdp, 'Create location link'), true)
    await waitFor(
      () => androidTextIncludes(cdp, 'Location permission denied'),
      'location denial guidance',
      15_000,
    )
    assert.equal(
      adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
        'LocationShareService',
      ),
      false,
      'permission denial must not start the background location service',
    )
  } finally {
    for (const permission of permissions) {
      setPermissionFlags(permission, 'clear-permission-flags')
    }
    cdp?.close()
    adb(['shell', 'am', 'force-stop', packageName])
  }
}

const startDirectBackgroundShare = async (
  cdp,
  expiresAt = null,
  {
    publication = 'background',
    visible = true,
    name = 'Emulator policy smoke',
    expectedShareCount = 1,
    battery = 'balanced',
    network = 'always',
    requireViewerApproval = true,
  } = {},
) => {
  const started = await cdp.evaluate(`(async () => {
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (!invoke) return 'bridge unavailable';
    const status = await invoke('android_start_background_share', {
      request: {
        precision: 'exact',
        viewerCapacity: 1,
        requireViewerApproval: ${requireViewerApproval ? 'true' : 'false'},
        name: ${JSON.stringify(name)},
        publication: ${JSON.stringify(publication)},
        battery: ${JSON.stringify(battery)},
        network: ${JSON.stringify(network)},
        visible: ${visible ? 'true' : 'false'},
        expiresAt: ${expiresAt === null ? 'null' : String(expiresAt)},
        shareBaseUrl: 'https://constellation.taskyon.space/',
      },
    });
    return status.state;
  })()`)
  assert.notEqual(started, 'bridge unavailable')
  assert.notEqual(started, 'error', 'a new create must not acknowledge the previous failure')
  await waitFor(
    () =>
      adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
        'LocationShareService',
      ),
    'Android foreground sharing service to start',
    15_000,
  )

  let result
  let lastStatus
  try {
    await waitFor(
      async () => {
        const serialized = await cdp.evaluate(`(async () => {
          const invoke = window.__TAURI_INTERNALS__?.invoke;
          if (!invoke) return JSON.stringify({ error: 'bridge unavailable' });
          const status = await invoke('android_background_share_status');
          const share = status.shares?.find((candidate) => candidate.name === ${JSON.stringify(name)});
          return JSON.stringify({
            state: status.state,
            peerStatus: status.peerStatus ?? '',
            message: status.message ?? '',
            shareCount: status.shares?.length ?? 0,
            shareNames: (status.shares ?? []).map((entry) => entry.name ?? ''),
            share: share ? {
              shareId: share.shareId,
              url: share.url,
              expiresAt: share.expiresAt ?? null,
              name: share.name ?? '',
              publication: share.publication ?? '',
              battery: share.battery ?? '',
              network: share.network ?? '',
              peerStatus: status.peerStatus ?? '',
            } : null,
          });
        })()`)
        if (!serialized || typeof serialized !== 'string') return false
        const candidate = JSON.parse(serialized)
        lastStatus = {
          state: candidate.state,
          peerStatus: candidate.peerStatus,
          message: candidate.message,
          shareCount: candidate.shareCount,
          shareNames: candidate.shareNames,
        }
        if (candidate.state === 'error') {
          throw new Error(candidate.message || 'native background share failed')
        }
        if (!candidate.share || candidate.shareCount < expectedShareCount) return false
        if (
          typeof candidate.share.shareId !== 'string' ||
          typeof candidate.share.url !== 'string'
        ) {
          return false
        }
        result = candidate.share
        return true
      },
      'Android native background share status',
      45_000,
    )
  } catch (error) {
    let lifecycle = ''
    try {
      lifecycle = adb([
        'logcat',
        '-d',
        '-v',
        'brief',
        '-s',
        'ConstellationLifecycle:I',
        'ConstellationRuntime:I',
        'ConstellationStatus:I',
        '*:S',
      ])
        .trim()
        .split(/\r?\n/)
        .slice(-16)
        .join(' | ')
    } catch {
      // Best-effort synthetic-emulator diagnostics.
    }
    throw new Error(
      `Android native background share did not become ready; last status: ${JSON.stringify(lastStatus)}; lifecycle: ${lifecycle}`,
      { cause: error },
    )
  }
  return result
}

const readBackgroundStatus = async (cdp) => {
  const serialized = await cdp.evaluate(`(async () => {
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (!invoke) return JSON.stringify({ error: 'bridge unavailable' });
    const status = await invoke('android_background_share_status');
    return JSON.stringify({
      state: status.state,
      peerStatus: status.peerStatus ?? '',
      message: status.message ?? '',
      endNotificationCount: status.endNotificationCount ?? 0,
      returnOfferCount: status.returnOffers?.length ?? 0,
      approvedReturnLinkCount: status.approvedReturnLinks?.length ?? 0,
      capturedAt: status.location?.observation?.capturedAt ?? null,
      oldSharing: (status.oldSharing ?? []).map((share) => ({
        shareId: share.shareId,
        reason: share.reason,
      })),
      shares: (status.shares ?? []).map((share) => ({
        shareId: share.shareId,
        expiresAt: share.expiresAt ?? null,
        name: share.name ?? '',
        publication: share.publication ?? '',
      })),
    });
  })()`)
  assert.equal(typeof serialized, 'string')
  const status = JSON.parse(serialized)
  if (status.error) throw new Error(status.error)
  return status
}

const readStoppedViewers = async (cdp) => {
  const serialized = await cdp.evaluate(`(async () => {
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (!invoke) return JSON.stringify({ error: 'bridge unavailable' });
    const status = await invoke('android_background_share_status');
    return JSON.stringify({
      records: (status.stoppedViewers ?? []).map((record) => ({
        shareId: record.shareId,
        peerId: record.peerId,
        recordedAt: record.recordedAt ?? 0,
        dismissed: record.dismissed === true,
      })),
    });
  })()`)
  assert.equal(typeof serialized, 'string')
  const parsed = JSON.parse(serialized)
  if (parsed.error) throw new Error(parsed.error)
  return parsed.records
}

const readBrowserStopState = (viewer) =>
  viewer.evaluate(async () => {
    const { createBrowserPrivateStore } = await import('/src/sharing/privateStore.ts')
    const state = await createBrowserPrivateStore().load()
    return {
      followedCount: state?.followed?.length ?? 0,
      pendingStopCount: state?.pendingStopNotices?.length ?? 0,
    }
  })

const directTransportKinds = new Set(['WebRTC', 'WebRTC over relay', 'WebSocket', 'WebTransport'])

const readBackgroundTransportSummary = async (cdp) => {
  const serialized = await cdp.evaluate(`(async () => {
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (!invoke) return JSON.stringify({ error: 'bridge unavailable' });
    const status = await invoke('android_background_share_status');
    return JSON.stringify({
      state: status.state,
      peerStatus: status.peerStatus ?? '',
      activeShares: status.shares?.length ?? 0,
      returnOfferCount: status.returnOffers?.length ?? 0,
      approvedReturnLinkCount: status.approvedReturnLinks?.length ?? 0,
      publishedAt: status.shares?.map((share) => share.lastUpdateAt ?? null) ?? [],
      runtimeMessagePresent: Boolean(status.message),
      endedReasons: (status.oldSharing ?? []).map((share) => share.reason),
      locationStatus: status.location?.status ?? '',
      locationAgeMs: status.location?.observation?.capturedAt
        ? Date.now() - status.location.observation.capturedAt
        : null,
      viewerCount: (status.shares ?? []).reduce(
        (sum, share) => sum + (share.viewerCount ?? 0),
        0,
      ),
      confirmedViewerCount: (status.shares ?? [])
        .flatMap((share) => share.viewers ?? [])
        .filter((viewer) => viewer.deliveryVerification === 'supported' &&
          typeof viewer.lastConfirmedAt === 'number').length,
      deliveryStates: (status.shares ?? [])
        .flatMap((share) => share.viewers ?? [])
        .map((viewer) => ({
          verification: viewer.deliveryVerification ?? 'missing',
          pending: viewer.pendingObservations ?? 0,
          pendingAgeMs: typeof viewer.pendingSince === 'number'
            ? Date.now() - viewer.pendingSince : null,
          lastSubmittedAgeMs: typeof viewer.lastSubmittedAt === 'number'
            ? Date.now() - viewer.lastSubmittedAt : null,
          lastConfirmedAgeMs: typeof viewer.lastConfirmedAt === 'number'
            ? Date.now() - viewer.lastConfirmedAt : null,
          heartbeatAgeMs: typeof viewer.lastSeenAt === 'number'
            ? Date.now() - viewer.lastSeenAt : null,
        })),
      latestConfirmedAt: Math.max(
        0,
        ...(status.shares ?? [])
          .flatMap((share) => share.viewers ?? [])
          .filter((viewer) => viewer.deliveryVerification === 'supported')
          .map((viewer) => viewer.lastConfirmedAt ?? 0),
      ),
      connections: (status.diagnostics?.connections ?? []).map((connection) => ({
        role: connection.role,
        transport: connection.transport,
        direction: connection.direction,
        status: connection.status,
      })),
      sessionEvents: (status.diagnostics?.sessionEvents ?? [])
        .slice(-5)
        .map((event) => event.event),
    });
  })()`)
  assert.equal(typeof serialized, 'string')
  const summary = JSON.parse(serialized)
  if (summary.error) throw new Error(summary.error)
  return summary
}

const readPolicyStatus = async (cdp) => {
  const serialized = await cdp.evaluate(`(async () => {
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (!invoke) return JSON.stringify({ error: 'bridge unavailable' });
    const status = await invoke('android_background_share_status');
    const observation = status.location?.observation;
    return JSON.stringify({
      state: status.state,
      pauseReason: status.pauseReason ?? null,
      sampling: status.sampling ?? null,
      shares: (status.shares ?? []).map((share) => ({
        shareId: share.shareId,
        battery: share.battery ?? '',
        network: share.network ?? '',
        publication: share.publication ?? '',
        paused: share.paused ?? null,
        lastUpdateAt: share.lastUpdateAt ?? null,
        expiresAt: share.expiresAt ?? null,
      })),
      capturedAt: observation?.capturedAt ?? null,
      sequence: observation?.sequence ?? null,
    });
  })()`)
  assert.equal(typeof serialized, 'string')
  const summary = JSON.parse(serialized)
  if (summary.error) throw new Error(summary.error)
  return summary
}

const setupNativeBackgroundSmoke = async () => {
  adb(['shell', 'pm', 'clear', packageName])
  adb(['shell', 'am', 'force-stop', packageName])
  await waitFor(
    () =>
      !adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
        'LocationShareService',
      ),
    'clean Android background-share service state',
    10_000,
  )
  adb(['emu', 'geo', 'fix', '-70.0000', '40.0000'])
  grantIfSupported('android.permission.ACCESS_FINE_LOCATION')
  grantIfSupported('android.permission.ACCESS_BACKGROUND_LOCATION')
  grantIfSupported('android.permission.POST_NOTIFICATIONS')
  adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
  const cdp = await connectCdp()
  await waitForNativeApp(cdp, 'Android app startup')
  return cdp
}

const verifyEndedNotices = async (cdp, reasons) => {
  const ended = await readBackgroundStatus(cdp)
  assert.equal(ended.state, 'stopped')
  assert.equal(ended.shares.length, 0)
  assert.equal(ended.endNotificationCount, reasons.length)
  assert.deepEqual(ended.oldSharing.map((entry) => entry.reason).sort(), [...reasons].sort())
  assert.equal(sharingNotificationPresent(), true, 'ended-link notices must remain visible')
  adb(['emu', 'geo', 'fix', '-70.0201', '40.0201'])
  await wait(1_500)
  assert.equal(
    (await readBackgroundStatus(cdp)).capturedAt,
    ended.capturedAt,
    'ended-link notices must not keep collecting locations',
  )
  const { x, y } = await notificationActionCenter(
    'Stop notices',
    'Constellation is sending ended-link notices',
  )
  adb(['shell', 'input', 'tap', String(Math.round(x)), String(Math.round(y))])
  await waitFor(
    () =>
      !adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
        'LocationShareService',
      ) && !sharingNotificationPresent(),
    'Stop notices to stop the service and remove the active notification',
    20_000,
  )
}

const runExpirySmoke = async () => {
  let cdp
  try {
    cdp = await setupNativeBackgroundSmoke()
    const expiresAt = Date.now() + 20_000
    const share = await startDirectBackgroundShare(cdp, expiresAt)
    assert.equal(share.expiresAt, expiresAt)
    adb(['shell', 'input', 'keyevent', 'KEYCODE_HOME'])
    await waitFor(
      async () => {
        const status = await readBackgroundStatus(cdp)
        return (
          status.shares.length === 0 &&
          status.oldSharing.some(
            (entry) => entry.shareId === share.shareId && entry.reason === 'expired',
          )
        )
      },
      'the final expired share to leave active sharing and enter history',
      50_000,
    )
    await verifyEndedNotices(cdp, ['expired'])
  } finally {
    cdp?.close()
    adb(['shell', 'am', 'force-stop', packageName])
  }
}

const REBOOT_STATE_PREFIX = '[constellation-reboot-state] '

const runRebootPrepareSmoke = async () => {
  let cdp
  try {
    cdp = await setupNativeBackgroundSmoke()
    // The finite fixture must outlive the managed cold-boot deadline.
    const expiresAt = Date.now() + 15 * 60_000
    const share = await startDirectBackgroundShare(cdp, expiresAt)
    assert.equal(share.expiresAt, expiresAt)
    console.log(
      `${REBOOT_STATE_PREFIX}${JSON.stringify({ shareId: share.shareId, expiresAt: share.expiresAt })}`,
    )
  } finally {
    cdp?.close()
  }
}

const runRebootVerifySmoke = async () => {
  const expectedShareId = process.env.EXPECTED_REBOOT_SHARE_ID
  const expectedExpiresAt = Number(process.env.EXPECTED_REBOOT_EXPIRES_AT)
  if (!expectedShareId || !Number.isFinite(expectedExpiresAt)) {
    throw new Error('Expected reboot share identity and expiry are required.')
  }
  // This fixture is an explicitly authorized, persisted background share with all
  // required permissions granted. BOOT_COMPLETED must recover it before UI launch.
  try {
    await waitFor(
      () =>
        adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
          'LocationShareService',
        ),
      'authorized background sharing to restore automatically after device reboot',
      90_000,
    )
  } catch (error) {
    const bootCompleted = adb(['shell', 'getprop', 'sys.boot_completed']).trim() === '1'
    const userUnlocked = adb(['shell', 'dumpsys', 'user']).includes('RUNNING_UNLOCKED')
    const receiverDeclared = adb(['shell', 'dumpsys', 'package', packageName]).includes(
      'RestoreReceiver',
    )
    // The broadcast may have been suppressed or the service denied by OS policy.
    // Report only the dedicated restore tag and stopped state, never raw logcat.
    const stopped =
      adb(['shell', 'dumpsys', 'package', packageName]).match(/\bstopped=(?:true|false)\b/)?.[0] ??
      'stopped=unknown'
    const restoreEvents = adb(['logcat', '-d', '-s', 'ConstellationRestore:I', '*:S'])
      .split(/\r?\n/)
      .filter((line) => line.includes('ConstellationRestore'))
      .slice(-8)
      .map((line) => line.replace(/^.*?ConstellationRestore\s*:\s*/, ''))
    throw new Error(
      `Android boot restoration failed (${stopped}; bootCompleted=${bootCompleted}; userUnlocked=${userUnlocked}; receiverDeclared=${receiverDeclared}; restore events: ${restoreEvents.join(' | ') || 'none'}).`,
      { cause: error },
    )
  }

  let cdp
  try {
    adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
    for (let attempt = 0; attempt < 8 && !cdp; attempt += 1) {
      let candidate
      try {
        candidate = await connectCdp()
        const responsive = await Promise.race([
          candidate.evaluate(`typeof window.__TAURI_INTERNALS__?.invoke === 'function'`),
          wait(5_000).then(() => false),
        ])
        if (responsive) {
          cdp = candidate
          break
        }
      } catch {
        // A cold boot can expose a stale WebView target before the new Activity settles.
      }
      candidate?.close()
      await wait(1_000)
    }
    if (!cdp) throw new Error('Tauri bridge did not stabilize after Android power-cycle.')

    let restored
    await waitFor(
      async () => {
        const status = await readBackgroundStatus(cdp)
        const candidate = status.shares[0]
        if (!candidate) return false
        restored = { ...candidate, state: status.state }
        return true
      },
      'the share to restore after power-cycle',
      30_000,
    )
    assert.equal(restored.shareId, expectedShareId)
    assert.equal(restored.expiresAt, expectedExpiresAt)
    assert.equal(restored.state, 'sharing')
    await waitFor(
      () =>
        adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
          'LocationShareService',
        ),
      'background sharing service after app-open power-cycle recovery',
      20_000,
    )
    await cdp.evaluate(
      `window.__TAURI_INTERNALS__.invoke('android_stop_background_share', { shareId: ${JSON.stringify(expectedShareId)} })`,
    )
  } finally {
    cdp?.close()
    try {
      adb(['shell', 'am', 'force-stop', packageName])
    } catch {
      // Power-cycle smoke cleanup is best-effort.
    }
  }
}

const runServiceRestartSmoke = async () => {
  let cdp
  let relay
  const processPid = () => {
    try {
      return adb(['shell', 'pidof', packageName]).trim().split(/\s+/)[0] ?? ''
    } catch {
      return ''
    }
  }
  try {
    if (process.argv.includes('--local-relay')) {
      relay = await startLocalRelay()
      adb(['reverse', 'tcp:9111', 'tcp:9111'])
    }
    cdp = await setupNativeBackgroundSmoke()
    const expiresAt = Date.now() + 180_000
    const share = await startDirectBackgroundShare(cdp, expiresAt)
    assert.equal(share.expiresAt, expiresAt)
    adb(['shell', 'input', 'keyevent', 'KEYCODE_HOME'])
    const originalPid = processPid()
    assert.match(originalPid, /^\d+$/)
    assert.equal(
      adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
        'LocationShareService',
      ),
      true,
      'background service must be running before synthetic process death',
    )
    cdp.close()
    cdp = undefined

    // Simulate an OS process kill, not "cmd activity crash": that command
    // deliberately registers an app crash and may suppress sticky restarts.
    // The debug APK permits run-as under the app UID without root.
    adb(['shell', 'run-as', packageName, '/system/bin/kill', '-9', originalPid])
    let restartedPid = ''
    try {
      await waitFor(
        () => {
          restartedPid = processPid()
          return (
            /^\d+$/.test(restartedPid) &&
            restartedPid !== originalPid &&
            adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
              'LocationShareService',
            )
          )
        },
        'START_STICKY background service recovery after process death',
        45_000,
      )
    } catch (error) {
      const services = adb(['shell', 'dumpsys', 'activity', 'services', packageName])
      const logs = adb([
        'logcat',
        '-d',
        '-v',
        'brief',
        '-t',
        '450',
        '-s',
        'ActivityManager:I',
        'ActivityTaskManager:I',
        'ConstellationLifecycle:I',
        'ConstellationStatus:I',
        'AndroidRuntime:E',
        '*:S',
      ])
        .split(/\r?\n/)
        .filter((line) => /constellation|restart|crash|service|process|proc/i.test(line))
        .slice(-50)
        .join(' | ')
      throw new Error(
        `START_STICKY recovery failed: originalPid=${originalPid} nextPid=${processPid()}; services=${services.slice(0, 2600)}; events=${logs.slice(0, 6500)}`,
        { cause: error },
      )
    }
    await wait(2_000)
    assert.equal(
      processPid(),
      restartedPid,
      'sticky recovery process should remain alive after restart',
    )
    assert.equal(
      adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
        'LocationShareService',
      ),
      true,
      'sticky-recovered background service should remain running before the Activity returns',
    )
    const resumedActivity = adb(['shell', 'dumpsys', 'activity', 'activities'])
      .split(/\r?\n/)
      .filter((line) => line.includes('ResumedActivity'))
      .join('\n')
    assert.equal(
      resumedActivity.includes(packageName),
      false,
      'service-only recovery must not require reopening the Constellation Activity',
    )

    adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
    for (let attempt = 0; attempt < 8 && !cdp; attempt += 1) {
      let candidate
      try {
        candidate = await connectCdp()
        const responsive = await Promise.race([
          candidate.evaluate(`typeof window.__TAURI_INTERNALS__?.invoke === 'function'`),
          wait(5_000).then(() => false),
        ])
        if (responsive) {
          cdp = candidate
          break
        }
      } catch {
        // Process recovery can briefly leave a stale WebView target behind.
      }
      candidate?.close()
      await wait(1_000)
    }
    if (!cdp) throw new Error('Tauri bridge did not stabilize after service-only process recovery.')

    const restoredSerialized = await cdp.evaluate(`(async () => {
      const invoke = window.__TAURI_INTERNALS__?.invoke;
      if (!invoke) return JSON.stringify({ error: 'bridge unavailable' });
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        const status = await invoke('android_background_share_status');
        const candidate = status.shares?.[0];
        if (candidate) {
          return JSON.stringify({
            shareId: candidate.shareId,
            expiresAt: candidate.expiresAt ?? null,
            state: status.state,
          });
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      return JSON.stringify({ error: 'share did not restore after service-only process recovery' });
    })()`)
    assert.equal(typeof restoredSerialized, 'string')
    const restored = JSON.parse(restoredSerialized)
    if (restored.error) throw new Error(restored.error)
    assert.equal(restored.shareId, share.shareId)
    assert.equal(restored.expiresAt, expiresAt)
    assert.equal(restored.state, 'sharing')
    await cdp.evaluate(
      `window.__TAURI_INTERNALS__.invoke('android_stop_background_share', { shareId: ${JSON.stringify(share.shareId)} })`,
    )
  } finally {
    cdp?.close()
    try {
      adb(['shell', 'am', 'force-stop', packageName])
    } catch {
      // Service-restart smoke cleanup is best-effort.
    }
    if (relay) {
      try {
        adb(['reverse', '--remove', 'tcp:9111'])
      } catch {
        // The emulator may have disconnected while the service restarted.
      }
      await stopChild(relay)
    }
  }
}

const runActivityRestartStressSmoke = async () => {
  let cdp
  let relay
  try {
    if (process.argv.includes('--local-relay')) {
      relay = await startLocalRelay()
      adb(['reverse', 'tcp:9111', 'tcp:9111'])
    }
    cdp = await setupNativeBackgroundSmoke()
    const expiresAt = Date.now() + 10 * 60_000
    const share = await startDirectBackgroundShare(cdp, expiresAt)
    assert.equal(share.expiresAt, expiresAt)

    for (let iteration = 1; iteration <= 8; iteration += 1) {
      const before = await readAndroidRestartState(cdp)
      assert.equal(before.native.activeShares, 1, 'share must survive until the next restart')
      cdp = await restartAndroidApp(cdp, 'Sharing 1', before)
      const restored = await readBackgroundStatus(cdp)
      assert.equal(restored.shares.length, 1, 'native share count after Activity restart')
      assert.equal(
        restored.shares[0].shareId === share.shareId,
        true,
        'source identity after Activity restart',
      )
      assert.equal(restored.shares[0].expiresAt, expiresAt, 'source expiry after Activity restart')
      assert.equal(restored.state, 'sharing', 'background service state after Activity restart')
      console.log(`[android-test] Activity restart ${iteration}/8 preserved the share and UI`)
    }

    await cdp.evaluate(
      `window.__TAURI_INTERNALS__.invoke('android_stop_background_share', { shareId: ${JSON.stringify(share.shareId)} })`,
    )
  } finally {
    cdp?.close()
    try {
      adb(['shell', 'am', 'force-stop', packageName])
    } catch {
      // Test cleanup may run after emulator shutdown.
    }
    if (relay) {
      try {
        adb(['reverse', '--remove', 'tcp:9111'])
      } catch {
        // A failed emulator may disconnect before cleanup.
      }
      await stopChild(relay)
    }
  }
}

const runForegroundOnlySmoke = async () => {
  let cdp
  try {
    cdp = await setupNativeBackgroundSmoke()
    const share = await startDirectBackgroundShare(cdp, Date.now() + 180_000, {
      publication: 'foreground',
      name: 'Foreground-only emulator smoke',
    })
    assert.equal(share.publication, 'foreground')
    adb(['shell', 'input', 'keyevent', 'KEYCODE_HOME'])
    await waitFor(
      async () => (await readBackgroundStatus(cdp)).state === 'paused',
      'foreground-only share to pause while Constellation is hidden',
      20_000,
    )
    await waitFor(
      () =>
        !adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
          'LocationShareService',
        ),
      'foreground-only service to stop while hidden',
      20_000,
    )
    assert.equal(
      sharingNotificationPresent(),
      false,
      'foreground-only pause must remove the ongoing sharing notification',
    )

    adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
    await waitFor(
      async () => {
        const status = await readBackgroundStatus(cdp)
        return (
          status.state === 'sharing' &&
          status.shares.length === 1 &&
          status.shares[0].shareId === share.shareId &&
          status.shares[0].publication === 'foreground'
        )
      },
      'foreground-only share to resume with the same identity',
      45_000,
    )
    await cdp.evaluate(
      `window.__TAURI_INTERNALS__.invoke('android_stop_background_share', { shareId: ${JSON.stringify(share.shareId)} })`,
    )
  } finally {
    cdp?.close()
    adb(['shell', 'am', 'force-stop', packageName])
  }
}

const runMultipleSourceLinksSmoke = async () => {
  let cdp
  try {
    cdp = await setupNativeBackgroundSmoke()
    const first = await startDirectBackgroundShare(cdp, null, {
      name: 'Independent Android link A',
      expectedShareCount: 1,
    })
    const second = await startDirectBackgroundShare(cdp, null, {
      name: 'Independent Android link B',
      expectedShareCount: 2,
    })
    assert.notEqual(first.shareId, second.shareId)
    let status = await readBackgroundStatus(cdp)
    assert.equal(status.state, 'sharing')
    assert.deepEqual(
      new Set(status.shares.map(({ shareId }) => shareId)),
      new Set([first.shareId, second.shareId]),
    )
    await waitFor(
      () => androidTextIncludes(cdp, 'Sharing 2'),
      'Android dock to render two active shares',
      15_000,
    )
    await selectNativePeerFilter(cdp, 'Sharing')
    await expandNativePeerRows(cdp)
    const listState = await cdp.evaluate(`(() => {
      const articles = [...document.querySelectorAll('.peer-list article.peer-link-item')].map((article) => ({
        text: article.textContent ?? '',
        buttons: [...article.querySelectorAll('button')].map((button) => button.textContent?.trim() ?? ''),
      }));
      return { articles };
    })()`)
    assert.equal(listState?.articles?.length, 2)
    for (const name of ['Independent Android link A', 'Independent Android link B']) {
      const article = listState.articles.find(({ text }) => text.includes(name))
      assert.ok(article, `active-share list should include ${name}`)
      assert.match(article.text, /0 connected/)
      assert.ok(article.buttons.includes('Show link / QR'))
      assert.ok(article.buttons.includes('Revoke link'))
    }
    const reopened = await cdp.evaluate(`(() => {
      const article = [...document.querySelectorAll('.peer-list article.peer-link-item')]
        .find((candidate) => candidate.textContent?.includes('Independent Android link A'));
      const button = article && [...article.querySelectorAll('button')]
        .find((candidate) => candidate.textContent?.includes('Show link / QR'));
      if (!button) return false;
      button.click();
      return true;
    })()`)
    assert.equal(reopened, true)
    await waitFor(() => androidTextIncludes(cdp, 'Share this QR code'), 'reopened Android share QR')
    const reopenedUrl = await cdp.evaluate(
      `document.querySelector('input[aria-label="Share link"]')?.value ?? ''`,
    )
    assert.equal(reopenedUrl, first.url)
    const closedReadyShare = await cdp.evaluate(`(() => {
      const button = document.querySelector('.share-ready button[aria-label="Close"]');
      if (!button) return false;
      button.click();
      return true;
    })()`)
    assert.equal(closedReadyShare, true)

    await cdp.evaluate(
      `window.__TAURI_INTERNALS__.invoke('android_stop_background_share', { shareId: ${JSON.stringify(first.shareId)} })`,
    )
    await waitFor(
      async () => {
        status = await readBackgroundStatus(cdp)
        return status.shares.length === 1 && status.shares[0].shareId === second.shareId
      },
      'second Android source link to remain after independently revoking the first',
      30_000,
    )
    assert.equal(
      adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
        'LocationShareService',
      ),
      true,
      'revoking one of two source links must keep the service running for the other',
    )

    await cdp.evaluate(
      `window.__TAURI_INTERNALS__.invoke('android_stop_background_share', { shareId: ${JSON.stringify(second.shareId)} })`,
    )
    await waitFor(
      async () => (await readBackgroundStatus(cdp)).shares.length === 0,
      'the final Android source link to leave active sharing',
      30_000,
    )
    await verifyEndedNotices(cdp, ['revoked', 'revoked'])
  } finally {
    cdp?.close()
    adb(['shell', 'am', 'force-stop', packageName])
  }
}

const setAirplaneMode = (enabled) => {
  try {
    adb(['shell', 'cmd', 'connectivity', 'airplane-mode', enabled ? 'enable' : 'disable'])
  } catch {
    adb(['shell', 'settings', 'put', 'global', 'airplane_mode_on', enabled ? '1' : '0'])
    adb([
      'shell',
      'am',
      'broadcast',
      '-a',
      'android.intent.action.AIRPLANE_MODE',
      '--ez',
      'state',
      enabled ? 'true' : 'false',
    ])
  }
}

const firstSavedWifiNetworkId = () => {
  try {
    const output = adb(['shell', 'cmd', 'netpolicy', 'list', 'wifi-networks'])
    const line = output
      .split(/\r?\n/)
      .map((value) => value.trim())
      .find((value) => value && !value.startsWith('Network policy manager'))
    return line ? line.split(';')[0].trim() : undefined
  } catch {
    return undefined
  }
}

const runPowerStateMatrixSmoke = async () => {
  let relay
  let cdp
  const shell = (...args) => adb(['shell', ...args])
  const readPowerEvents = () => {
    const journalDirectory = 'files/reliability-journal-v1'
    const names = shell('run-as', packageName, 'ls', journalDirectory)
      .split(/\s+/)
      .filter((name) => /^\d{4}-\d{2}-\d{2}\.log$/.test(name))
    return parsePowerJournal(
      names
        .map((name) => shell('run-as', packageName, 'cat', `${journalDirectory}/${name}`))
        .join('\n'),
    )
  }
  const refreshSnapshot = async () => {
    shell('input', 'keyevent', 'KEYCODE_SLEEP')
    await wait(1_500)
    shell('input', 'keyevent', 'KEYCODE_WAKEUP')
    await wait(1_000)
  }
  const reopenActivity = async (label) => {
    shell('am', 'start', '-n', `${packageName}/.MainActivity`)
    for (let attempt = 0; attempt < 8; attempt += 1) {
      let candidate
      try {
        candidate = await connectCdp()
        await waitForNativeApp(candidate, label)
        return candidate
      } catch {
        candidate?.close()
        await wait(1000)
      }
    }
    throw new Error(`Android Activity did not recover: ${label}`)
  }
  const expectOriginalShare = (active, shareId, label) =>
    waitFor(
      async () => {
        const status = await active.evaluate(
          `window.__TAURI_INTERNALS__?.invoke('android_background_share_status')`,
        )
        return status?.shares?.some((saved) => saved.shareId === shareId)
      },
      label,
      45_000,
    )
  try {
    relay = await startLocalRelay()
    adb(['reverse', 'tcp:9111', 'tcp:9111'])
    try {
      cdp = await setupNativeBackgroundSmoke()
    } catch (error) {
      const crashLog = adb(['logcat', '-d', '-b', 'crash', '-t', '200'])
      const currentPid = adb(['shell', 'pidof', packageName]).trim()
      console.error(
        '[android-power] startup diagnosis: ' +
          JSON.stringify({
            appProcessPresent: Boolean(currentPid),
            crash: summarizeAndroidNativeCrash(crashLog, packageName),
          }),
      )
      throw error
    }
    const share = await startDirectBackgroundShare(cdp, null)
    cdp.close()
    cdp = undefined
    shell('input', 'keyevent', 'KEYCODE_HOME')
    await waitFor(
      () => shell('dumpsys', 'activity', 'services', packageName).includes('LocationShareService'),
      'native service before power matrix',
      30_000,
    )
    assert.ok(
      readPowerEvents().some(({ event }) => event === 'service.power.snapshot'),
      'The installed APK has no 0.1.5 power telemetry; rebuild the local-relay APK instead of using --skip-build.',
    )
    const results = []
    for (const scenario of powerMatrixCases) {
      let result
      try {
        result = await runPowerMatrixCase(scenario, {
          shell,
          readPowerEvents,
          refreshSnapshot,
          waitFor,
        })
      } catch (error) {
        // Power diagnostics are native, bounded, and contain no peer/location data.
        const tail = readPowerEvents().slice(-6)
        console.error(`[android-power] ${scenario.name} evidence: ${JSON.stringify(tail)}`)
        throw error
      }
      results.push(result)
      console.log(`[android-power] ${result.name}: ${result.status}`)
    }
    assert.ok(
      results.some((result) => result.name === 'low-battery' && result.status === 'passed'),
      'low battery must appear in the native journal',
    )
    cdp = await reopenActivity('the Android Activity after restored power')
    await expectOriginalShare(
      cdp,
      share.shareId,
      'original authorized share after restoring all power policies',
    )
    cdp.close()
    cdp = undefined

    // Force-stop is intentionally different from OS SIGKILL: it must not
    // restart itself while the user has not explicitly relaunched the app.
    shell('am', 'force-stop', packageName)
    await waitFor(
      () => !shell('dumpsys', 'activity', 'services', packageName).includes('LocationShareService'),
      'force-stop suppresses automatic service restart',
      15_000,
    )
    await wait(2000)
    assert.equal(
      shell('dumpsys', 'activity', 'services', packageName).includes('LocationShareService'),
      false,
      'force-stopped app must remain stopped until the user launches it',
    )
    cdp = await reopenActivity('the explicitly relaunched Android Activity')
    await expectOriginalShare(
      cdp,
      share.shareId,
      'the original authorized share after explicit relaunch',
    )
    await cdp.evaluate(
      `window.__TAURI_INTERNALS__.invoke('android_stop_background_share', { shareId: ${JSON.stringify(share.shareId)} })`,
    )
    console.log(
      '[android-power] force-stop suppressed automatic restart; explicit relaunch preserved the authorized share',
    )
  } finally {
    // Restore emulator-owned overrides even if a policy assertion fails.
    for (const command of [
      ['dumpsys', 'deviceidle', 'unforce'],
      ['cmd', 'power', 'set-mode', '0'],
      ['dumpsys', 'battery', 'reset'],
      ['cmd', 'netpolicy', 'set', 'restrict-background', 'false'],
      ['cmd', 'notification', 'set_dnd', 'off'],
      ['am', 'set-standby-bucket', packageName, 'active'],
      ['cmd', 'appops', 'set', packageName, 'RUN_ANY_IN_BACKGROUND', 'allow'],
      ['cmd', 'power', 'set-low-power-standby-active', 'false'],
    ]) {
      try {
        shell(...command)
      } catch {
        /* Optional controls vary by API image. */
      }
    }
    cdp?.close()
    try {
      shell('am', 'force-stop', packageName)
    } catch {
      /* Emulator may have exited. */
    }
    try {
      adb(['reverse', '--remove', 'tcp:9111'])
    } catch {
      /* Emulator may have exited. */
    }
    if (relay) await stopChild(relay)
  }
}

const runPowerNetworkSmoke = async () => {
  let cdp
  let share
  let relay
  try {
    relay = await startLocalRelay()
    adb(['reverse', 'tcp:9111', 'tcp:9111'])
    cdp = await setupNativeBackgroundSmoke()
    console.log('[android-test] policy share created')
    share = await startDirectBackgroundShare(cdp, null)
    cdp.close()
    cdp = undefined
    await waitFor(
      () => {
        try {
          adb(['shell', 'input', 'keyevent', 'KEYCODE_HOME'])
          return true
        } catch {
          return false
        }
      },
      'ADB HOME transition before power/network smoke',
      15_000,
    )

    try {
      adb(['shell', 'dumpsys', 'battery', 'unplug'])
      adb(['shell', 'cmd', 'power', 'set-mode', '1'])
      adb(['shell', 'dumpsys', 'deviceidle', 'force-idle'])
      console.log('[android-test] device forced idle')
      await wait(3_000)
      assert.equal(
        adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
          'LocationShareService',
        ),
        true,
        'Doze/power saver must preserve the explicit active background share',
      )
    } finally {
      try {
        adb(['shell', 'dumpsys', 'deviceidle', 'unforce'])
      } catch {
        // Best-effort cleanup on emulator builds that do not expose this control.
      }
      try {
        adb(['shell', 'cmd', 'power', 'set-mode', '0'])
      } catch {
        // Best-effort cleanup on emulator builds that do not expose this control.
      }
      try {
        adb(['shell', 'dumpsys', 'battery', 'reset'])
      } catch {
        // Best-effort cleanup on emulator builds that do not expose this control.
      }
    }

    const meteredNetworkId = firstSavedWifiNetworkId()
    let meteredOverrideApplied = false
    try {
      if (meteredNetworkId) {
        try {
          adb(['shell', 'cmd', 'netpolicy', 'set', 'metered-network', meteredNetworkId, 'true'])
          meteredOverrideApplied = true
        } catch {
          console.log(
            `[android-test] emulator rejected metered override for ${meteredNetworkId}; using Data Saver only`,
          )
        }
      }
      adb(['shell', 'cmd', 'netpolicy', 'set', 'restrict-background', 'true'])
      console.log(
        meteredOverrideApplied
          ? `[android-test] enabled metered network ${meteredNetworkId} and Data Saver`
          : '[android-test] enabled Data Saver background-network restriction',
      )
      await wait(2_000)
      assert.equal(
        adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
          'LocationShareService',
        ),
        true,
        'metered/Data Saver policy must not silently revoke the explicit active share',
      )
    } finally {
      try {
        adb(['shell', 'cmd', 'netpolicy', 'set', 'restrict-background', 'false'])
      } catch {
        // Best-effort cleanup on emulator builds that do not expose this control.
      }
      if (meteredOverrideApplied && meteredNetworkId) {
        try {
          adb([
            'shell',
            'cmd',
            'netpolicy',
            'set',
            'metered-network',
            meteredNetworkId,
            'undefined',
          ])
        } catch {
          // Best-effort cleanup on emulator builds that do not expose this control.
        }
      }
    }

    console.log('[android-test] enabling airplane mode')
    setAirplaneMode(true)
    await wait(3_000)
    assert.equal(
      adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
        'LocationShareService',
      ),
      true,
      'network loss must not silently revoke the active share',
    )
    console.log('[android-test] disabling airplane mode')
    setAirplaneMode(false)
    await wait(5_000)

    adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
    cdp = undefined
    for (let attempt = 0; attempt < 4 && !cdp; attempt += 1) {
      let candidate
      try {
        candidate = await connectCdp()
        await wait(750)
        if (await candidate.evaluate(`typeof window.__TAURI_INTERNALS__?.invoke === 'function'`)) {
          cdp = candidate
          break
        }
      } catch {
        // Activity restart may replace the WebView once before it settles.
      }
      candidate?.close()
      await wait(1_000)
    }
    if (!cdp) throw new Error('Tauri bridge did not stabilize after network recovery.')
    const restoredSerialized = await cdp.evaluate(`(async () => {
      const invoke = window.__TAURI_INTERNALS__?.invoke;
      if (!invoke) return JSON.stringify({ error: 'bridge unavailable' });
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        const status = await invoke('android_background_share_status');
        const candidate = status.shares?.[0];
        if (candidate) {
          return JSON.stringify({
            shareId: candidate.shareId,
            expiresAt: candidate.expiresAt ?? null,
            state: status.state,
            peerStatus: status.peerStatus ?? '',
          });
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      return JSON.stringify({ error: 'share did not survive network recovery' });
    })()`)
    assert.equal(typeof restoredSerialized, 'string')
    const restored = JSON.parse(restoredSerialized)
    if (restored.error) throw new Error(restored.error)
    assert.equal(restored.shareId, share.shareId)
    assert.equal(restored.expiresAt, null)
    assert.equal(restored.state, 'sharing')
    await cdp.evaluate(
      `window.__TAURI_INTERNALS__.invoke('android_stop_background_share', { shareId: ${JSON.stringify(share.shareId)} })`,
    )
  } finally {
    try {
      setAirplaneMode(false)
    } catch {
      // Best-effort cleanup after network emulation.
    }
    try {
      adb(['shell', 'dumpsys', 'deviceidle', 'unforce'])
    } catch {
      // Best-effort cleanup after power emulation.
    }
    try {
      adb(['shell', 'cmd', 'power', 'set-mode', '0'])
    } catch {
      // Best-effort cleanup after power emulation.
    }
    try {
      adb(['shell', 'dumpsys', 'battery', 'reset'])
    } catch {
      // Best-effort cleanup after battery emulation.
    }
    cdp?.close()
    try {
      adb(['shell', 'am', 'force-stop', packageName])
    } catch {
      // Network/power emulation can transiently disrupt ADB during cleanup.
    }
    try {
      adb(['reverse', '--remove', 'tcp:9111'])
    } catch {
      // The emulator may have disconnected during airplane-mode cleanup.
    }
    if (relay) await stopChild(relay)
  }
}

const followOnAndroid = async (
  cdp,
  serial,
  url,
  expectedCount,
  method = 'shared-text',
  save = true,
  { beforeConsent, afterConsent } = {},
) => {
  if (method === 'paste') {
    await waitForNativeApp(cdp, 'Android peer controls')
    await clickNativePeerAction(cdp, 'All', 'Add peer')
    assert.equal(await setAndroidTestClipboard(cdp, url), true, 'prepare Android test clipboard')
    assert.equal(await clickButton(cdp, 'Paste link'), true, 'paste Android location link')
  } else {
    startWithSharedText(url, serial)
  }
  try {
    await waitFor(
      () => androidTextIncludes(cdp, 'Someone shared a location with you'),
      'the Android invitation approval',
    )
  } catch (error) {
    const state = await cdp.evaluate(`(() => ({
      online: document.body?.innerText?.includes('P2P online') === true,
      following: document.body?.innerText?.includes('Following 1') === true,
      followDialog: Boolean(document.querySelector('[aria-labelledby="follow-title"]')),
      nicknamePrompt: Boolean(document.querySelector('[aria-label="Keep following"]')),
      invalidLink: document.body?.innerText?.includes('not a valid location link') === true,
      invitationPending: document.body?.innerText?.includes('Someone shared a location with you') === true,
    }))()`)
    throw new Error(`Android invitation did not appear: ${JSON.stringify(state)}`, { cause: error })
  }
  await beforeConsent?.()
  assert.equal(await clickButton(cdp, 'See location'), true, 'consent to Android P2P location link')
  await afterConsent?.()
  try {
    await waitFor(
      () => androidTextIncludes(cdp, `Following ${expectedCount}`),
      'the Android follow',
      120_000,
    )
  } catch (error) {
    const state = await cdp.evaluate(`(() => ({
      online: document.body?.innerText?.includes('P2P online') === true,
      connecting: document.body?.innerText?.includes('Connecting…') === true,
      invitation: document.body?.innerText?.includes('Someone shared a location with you') === true,
      noAddress: document.body?.innerText?.includes('No share address was reachable') === true,
      invalidLink: document.body?.innerText?.includes('invalid or expired') === true,
      connectionError: document.body?.innerText?.includes('Connection error') === true,
    }))()`)
    throw new Error(`Android follow did not connect: ${JSON.stringify(state)}`, {
      cause: error,
    })
  }
  try {
    await waitFor(
      () => androidTextIncludes(cdp, 'Add peer'),
      'Android nonblocking Add peer control',
      10_000,
    )
  } catch {
    const state = await cdp.evaluate(`(() => ({
      protectedStorageUnavailable: document.body?.innerText?.includes('Protected storage is unavailable') === true,
      previewOnly: document.body?.innerText?.includes('preview only') === true,
      saved: document.body?.innerText?.includes('Saved') === true,
    }))()`)
    throw new Error(`Android Add peer control absent: ${JSON.stringify(state)}`)
  }
  if (!save) {
    assert.equal(await clickButton(cdp, 'Not now'), true, 'dismiss optional peer saving')
    return false
  }
  if (!(await tapAndroidButton(cdp, 'Add peer'))) {
    // Inspect only touch geometry and UI categories; not invitation or peer data.
    const state = await cdp.evaluate(`(() => {
      const button = [...document.querySelectorAll('button')]
        .find((candidate) => candidate.textContent?.trim() === 'Add peer')
      const rect = button?.getBoundingClientRect()
      const center = rect && { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      const hit = center && document.elementFromPoint(center.x, center.y)
      return {
        previewPresent: Boolean(document.querySelector('[aria-label="Location preview"]')),
        peerListPresent: Boolean(document.querySelector('.peer-list')),
        buttonPresent: Boolean(button),
        disabled: button?.disabled ?? null,
        width: rect?.width ?? null,
        height: rect?.height ?? null,
        hitSameButton: Boolean(hit && (hit === button || button?.contains(hit))),
        hitTag: hit?.tagName ?? null,
        hitClass: typeof hit?.className === 'string' ? hit.className.slice(0, 90) : null,
      }
    })()`)
    throw new Error(`Android Add peer touch target obstructed: ${JSON.stringify(state)}`)
  }
  try {
    await waitFor(
      () => cdp.evaluate(`Boolean(document.querySelector('[aria-label="Peer added"]'))`),
      'the Android peer-added confirmation after durable save',
      20_000,
    )
  } catch (error) {
    const state = await cdp.evaluate(`(() => ({
      nicknamePrompt: Boolean(document.querySelector('[aria-label="Keep following"]')),
      shareBackPrompt: Boolean(document.querySelector('[aria-label="Share back invitation"]')),
      protectedStorageUnavailable: document.body?.innerText?.includes('Protected storage is unavailable') === true,
      saveFailed: document.body?.innerText?.includes('Could not save this location') === true,
      protectedSaveFailed: document.body?.innerText?.includes('Protected location state could not be saved') === true,
      storageTooLarge: document.body?.innerText?.includes('too large') === true,
      saved: document.body?.innerText?.includes('Saved') === true,
      connected: document.body?.innerText?.includes('Connected') === true,
      seeingTwo: document.body?.innerText?.includes('Following 2') === true,
      visibility: document.visibilityState,
      focused: document.hasFocus(),
      ipcPresent: typeof window.__TAURI_INTERNALS__?.ipc === 'function',
      pendingCallbacks: window.__TAURI_INTERNALS__?.callbacks?.size ?? -1,
      toast: document.querySelector('.toast')?.textContent?.trim() ?? '',
      saveButton: (() => {
        const button = [...document.querySelectorAll('button')]
          .find((candidate) => candidate.textContent?.trim() === 'Add peer');
        if (!button) return null;
        const rect = button.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return {
          disabled: button.disabled,
          rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
          hit: hit ? hit.tagName + '.' + (hit.className || '') : null,
        };
      })(),
    }))()`)
    const nativeTrace = adbFor(serial, ['logcat', '-d', '-s', 'ConstellationPersist:I', '*:S'])
      .split('\n')
      .map((line) => line.match(/native-save-(?:invoked|committed|resolved|failed)/)?.[0])
      .filter(Boolean)
      .slice(-32)
    const evalTrace = adbFor(serial, ['logcat', '-d', '-t', '3000'])
      .split('\n')
      .map((line) => line.match(/constellation-ipc-eval-(?:accepted|failed|missing-window)/)?.[0])
      .filter(Boolean)
      .slice(-32)
    const commandTrace = adbFor(serial, ['logcat', '-d', '-t', '3000'])
      .split('\n')
      .map((line) => line.match(/constellation-ipc-save-(?:entered|plugin-returned)/)?.[0])
      .filter(Boolean)
      .slice(-32)
    const frameworkTrace = adbFor(serial, ['logcat', '-d', '-t', '3000'])
      .split('\n')
      .map(
        (line) =>
          line.match(
            /constellation-tauri-(?:request-received|responder-entered|response-formatted-(?:true|false)|response-eval-accepted-(?:true|false))/,
          )?.[0],
      )
      .filter(Boolean)
      .slice(-32)
    const statusSizes = adbFor(serial, ['logcat', '-d', '-t', '3000'])
      .split('\n')
      .map((line) => Number(line.match(/constellation-ipc-status-bytes-(\d+)/)?.[1]))
      .filter((size) => Number.isFinite(size) && size > 0)
      .slice(-16)
    const bridge = await cdp.evaluate(`(async () => {
      const invoke = window.__TAURI_INTERNALS__?.invoke;
      if (!invoke) return { status: 'unavailable', savedFollows: 'unavailable' };
      const probe = (command) => Promise.race([
        invoke(command).then((value) => ({ outcome: 'returned', value }), () => ({ outcome: 'error' })),
        new Promise((resolve) => setTimeout(() => resolve({ outcome: 'timeout' }), 3_000)),
      ]);
      const status = await probe('android_background_share_status');
      const stored = await probe('android_load_private_state');
      let savedFollows = stored.outcome;
      if (stored.outcome === 'returned') {
        try { savedFollows = JSON.parse(stored.value.state).followed.length; }
        catch { savedFollows = 'invalid'; }
      }
      return { status: status.outcome, savedFollows };
    })()`)
    const directIpc = await cdp.evaluate(`(async () => {
      const api = window.__TAURI_INTERNALS__;
      if (!api?.postMessage || !api?.transformCallback) return { outcome: 'unavailable' };
      let callback;
      let error;
      const response = new Promise((resolve) => {
        callback = api.transformCallback(() => resolve('returned'), true);
        error = api.transformCallback(() => resolve('error'), true);
        api.postMessage({
          cmd: 'android_background_share_status',
          callback,
          error,
          payload: {},
          options: {},
        });
      });
      const outcome = await Promise.race([
        response,
        new Promise((resolve) => setTimeout(() => resolve('timeout'), 3000)),
      ]);
      const registered = api.callbacks.has(callback);
      if (outcome === 'timeout' && registered) api.runCallback(callback, {});
      api.unregisterCallback(error);
      return { outcome, callbackRegistered: registered, callbackRunnable: !api.callbacks.has(callback) };
    })()`)
    throw new Error(
      `Android peer-added confirmation absent after saving: ${JSON.stringify(state)}; JS save trace: ${JSON.stringify(cdp.persistenceTrace())}; Kotlin save trace: ${JSON.stringify(nativeTrace)}; Rust command trace: ${JSON.stringify(commandTrace)}; framework trace: ${JSON.stringify(frameworkTrace)}; Rust eval trace: ${JSON.stringify(evalTrace)}; WebView eval trace: ${JSON.stringify(cdp.ipcTrace())}; status response bytes: ${JSON.stringify(statusSizes)}; invoke probe: ${JSON.stringify(bridge)}; direct IPC probe: ${JSON.stringify(directIpc)}`,
      {
        cause: error,
      },
    )
  }
  await waitFor(
    () => cdp.ipcTrace().length >= expectedCount,
    'Rust-to-WebView diagnostic echo after Android save',
    10_000,
  )
  // The optional peer-added card may disappear during an Android state
  // projection refresh; do not make the share/restart smoke depend on it.
  // Verify that saving a peer never publishes a return grant implicitly.
  assert.equal(
    await cdp.evaluate(
      `!document.querySelector('[aria-label="Waiting for share-back acceptance"]')`,
    ),
    true,
    'saving an Android peer must not automatically share back',
  )
  await clickButton(cdp, 'Not now')
  return true
}

const openBrowserPeerList = async (page) => {
  const peers = page.locator('.peer-list')
  if (!(await peers.isVisible())) await page.locator('.dock-peers').click()
  await peers.waitFor({ state: 'visible' })
  return peers
}

const openBrowserFilterMenu = async (peers) => {
  const menu = peers.locator('.peer-list__filter-menu')
  if (!(await menu.evaluate((element) => element.open))) await menu.locator('summary').click()
  return peers
}

const openBrowserPeerFilter = async (page, filter) => {
  const peers = await openBrowserFilterMenu(await openBrowserPeerList(page))
  const button = peers.getByRole('button', { name: filter, exact: true })
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click()
  return peers
}

const createBrowserStarShare = async (page, name, { persistent = false, capacity = 10 } = {}) => {
  const peers = await openBrowserPeerList(page)
  await peers.getByRole('button', { name: 'Share location', exact: true }).click()
  await page.getByRole('textbox', { name: 'Name to share' }).fill(name)
  await page
    .getByRole('dialog')
    .getByRole('button', { name: String(capacity), exact: true })
    .click()
  if (persistent) {
    await page.getByRole('dialog').getByRole('button', { name: 'Until stopped' }).click()
    await page
      .getByRole('checkbox', {
        name: 'I understand this link stays active until I stop it.',
      })
      .check()
  }
  await page.getByRole('button', { name: 'Create location link' }).click()
  const url = await page.getByLabel('Share link').inputValue()
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click()
  return url
}
const startBrowserLocationPreview = async (page) => {
  const intro = page.getByRole('dialog', { name: 'Location link introduction' })
  await intro.getByRole('button', { name: 'See location' }).click({ timeout: 30_000 })
  return page.getByRole('region', { name: 'Location preview' })
}

const addBrowserPeer = async (page) => {
  const preview = page.getByRole('region', { name: 'Location preview' })
  await preview.getByRole('button', { name: 'Add peer' }).click({ timeout: 30_000 })
  const saved = page.getByRole('region', { name: 'Peer added' })
  await saved.getByRole('button', { name: 'Not now' }).click({ timeout: 30_000 })
}

const followInBrowser = async (page, url, expectedCount) => {
  const peers = await openBrowserPeerList(page)
  await peers.getByRole('button', { name: 'Add peer' }).click()
  await page.evaluate((text) => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { readText: async () => text },
    })
  }, url)
  await page
    .getByRole('dialog', { name: 'Follow a location' })
    .getByRole('button', { name: 'Paste link' })
    .click()
  await startBrowserLocationPreview(page)
  await addBrowserPeer(page)
  await page
    .locator('.dock-peers')
    .filter({ hasText: `Following ${expectedCount}` })
    .waitFor()
}

const verifyAndroidTwoLocations = async (cdp, label) => {
  await selectNativePeerFilter(cdp, 'Following')
  await waitFor(
    () =>
      cdp.evaluate(
        `document.querySelectorAll('.peer-list__map-action:not(:disabled)').length === 2`,
      ),
    'both received locations on Android',
    75_000,
  )
  assert.equal(await closeAndroidDialog(cdp), true)
  await selectNativePeerFilter(cdp, 'Sharing')
  try {
    await waitFor(
      () => androidTextIncludes(cdp, '2 connected'),
      'two viewers of the Android share',
      75_000,
    )
  } catch (error) {
    const state = await cdp.evaluate(`(() => ({
      shareDialog: Boolean(document.querySelector('.peer-list')),
      zeroViewers: document.body?.innerText?.includes('0 connected') === true,
      oneViewer: document.body?.innerText?.includes('1 connected') === true,
      twoViewers: document.body?.innerText?.includes('2 connected') === true,
      online: document.body?.innerText?.includes('P2P online') === true,
    }))()`)
    throw new Error(`${label} viewer presence did not reach two: ${JSON.stringify(state)}`, {
      cause: error,
    })
  }
  assert.equal(await closeAndroidDialog(cdp), true)
}

const verifyAndroidFollowingControls = async (cdp) => {
  await selectNativePeerFilter(cdp, 'Following')
  await waitFor(
    () =>
      cdp.evaluate(
        `document.querySelectorAll('.peer-list__map-action:not(:disabled)').length === 2`,
      ),
    'two viewable Android follows before control acceptance',
    30_000,
  )
  await expandNativePeerRows(cdp)
  // Nickname editing now lives in each peer's Names and privacy section,
  // not inside the expanded link details article.
  const originalName = await cdp.evaluate(`(() => {
    const edit = document.querySelector('.peer-list .peer-list__nickname button[aria-label^="Edit nickname for "]')
    return edit?.previousElementSibling?.textContent?.trim() ?? ''
  })()`)
  assert.ok(originalName, 'a saved Android follow must expose its editable nickname')
  const edited = await cdp.evaluate(`(() => {
    const button = document.querySelector('.peer-list .peer-list__nickname button[aria-label^="Edit nickname for "]')
    if (!button) return false
    button.click()
    return true
  })()`)
  assert.equal(edited, true)
  const changedName = 'Android UI acceptance alias'
  const changed = await cdp.evaluate(`(() => {
    const input = document.querySelector('.peer-list input[aria-label="Your nickname"]');
    if (!input) return false;
    input.value = ${JSON.stringify('Android UI acceptance alias')};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const row = input.closest('.peer-list__nickname');
    const save = [...(row?.querySelectorAll('button') ?? [])]
      .find((button) => button.textContent?.trim() === 'Save');
    if (!save) return false;
    save.click();
    return true;
  })()`)
  assert.equal(changed, true)
  await waitFor(() => androidTextIncludes(cdp, changedName), 'edited Android follow nickname')

  const color = await cdp.evaluate(`(() => {
    const row = [...document.querySelectorAll('.peer-list article.peer-link-item')]
      .find((item) => item.querySelector('.peer-link-item__colors'));
    const button = row?.querySelector('.peer-link-item__colors button[aria-pressed="false"]');
    if (!button) return '';
    const label = button.getAttribute('aria-label') ?? '';
    button.click();
    return label;
  })()`)
  assert.match(color, /^Use #[0-9a-f]{6} color$/i)
  await waitFor(
    async () =>
      await cdp.evaluate(`(() => {
        const row = [...document.querySelectorAll('.peer-list article.peer-link-item')]
          .find((item) => item.querySelector('.peer-link-item__colors'));
        const button = [...(row?.querySelectorAll('.peer-link-item__colors button') ?? [])]
          .find((candidate) => candidate.getAttribute('aria-label') === ${JSON.stringify(color)});
        return button?.getAttribute('aria-pressed') === 'true';
      })()`),
    'selected Android follow color',
  )

  const restoreEdit = await cdp.evaluate(`(() => {
    const edit = document.querySelector('.peer-list .peer-list__nickname button[aria-label^="Edit nickname for "]')
    if (!edit) return false
    edit.click()
    return true
  })()`)
  assert.equal(restoreEdit, true)
  await waitFor(
    async () =>
      cdp.evaluate(
        `Boolean(document.querySelector('.peer-list input[aria-label="Your nickname"]'))`,
      ),
    'Android nickname editor to reopen',
  )
  const restored = await cdp.evaluate(`(() => {
    const input = document.querySelector('.peer-list input[aria-label="Your nickname"]');
    if (!input) return false;
    input.value = ${JSON.stringify(originalName)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const row = input.closest('.peer-list__nickname');
    const save = [...(row?.querySelectorAll('button') ?? [])]
      .find((button) => button.textContent?.trim() === 'Save');
    if (!save) return false;
    save.click();
    return true;
  })()`)
  assert.equal(restored, true)
  await waitFor(() => androidTextIncludes(cdp, originalName), 'restored Android follow nickname')

  const focused = await cdp.evaluate(`(() => {
    const row = [...document.querySelectorAll('.peer-list article.peer-link-item')]
      .find((item) => item.querySelector('.peer-link-item__colors'));
    const button = [...(row?.querySelectorAll('.peer-link-item__actions button') ?? [])]
      .find((candidate) => candidate.textContent?.trim() === 'Show on map');
    if (!button) return false;
    button.click();
    return true;
  })()`)
  assert.equal(focused, true)
  await waitFor(
    async () => !(await cdp.evaluate(`Boolean(document.querySelector('.peer-list'))`)),
    'single Android follow map focus',
  )

  await selectNativePeerFilter(cdp, 'Following')
  const focusedAll = await cdp.evaluate(`(() => {
    const dialog = document.querySelector('.peer-list');
    const button = [...(dialog?.querySelectorAll('button') ?? [])]
      .find((candidate) => candidate.textContent?.trim() === 'Show all on map');
    if (!button) return false;
    button.click();
    return true;
  })()`)
  assert.equal(focusedAll, true)
  await waitFor(
    async () => !(await cdp.evaluate(`Boolean(document.querySelector('.peer-list'))`)),
    'all Android follows map focus',
  )
}

const sourceHasViewerCount = async (cdp, count) => {
  await selectNativePeerFilter(cdp, 'Sharing')
  try {
    await waitFor(
      () => androidTextIncludes(cdp, `${count} connected`),
      'source viewer count',
      10_000,
    )
    return true
  } catch {
    return false
  } finally {
    await closeAndroidDialog(cdp)
  }
}

const currentSourceViewerCount = async (cdp) => {
  await selectNativePeerFilter(cdp, 'Sharing')
  await expandNativePeerRows(cdp)
  const count = await cdp.evaluate(`(() => {
    const counts = [...document.querySelectorAll('.peer-viewer-details summary')]
      .map((summary) => Number(summary.textContent?.match(/Connected viewers \\((\\d+)\\)/)?.[1] ?? -1));
    return counts.length ? Math.max(...counts) : -1;
  })()`)
  assert.equal(await closeAndroidDialog(cdp), true)
  return count
}

const androidFollowStatus = async (cdp, name) => {
  await selectNativePeerFilter(cdp, 'Following')
  await expandNativePeerRows(cdp)
  const status = await cdp.evaluate(`(() => {
    const row = [...document.querySelectorAll('.peer-list article.peer-link-item')]
      .find((candidate) => candidate.querySelector('strong')?.textContent?.trim() === ${JSON.stringify(name)});
    const text = row?.innerText ?? '';
    return {
      found: Boolean(row),
      connected: text.includes('Connected ·'),
      stale: text.includes('Stale / disconnected'),
      saved: text.includes('Saved'),
    };
  })()`)
  assert.equal(await closeAndroidDialog(cdp), true)
  return status
}

const browserFollowStatus = async (page, name) => {
  const peers = await openBrowserPeerFilter(page, 'Following')
  const row = peers.locator('.peer-link-item').filter({ hasText: name })
  const text = (await row.count()) === 1 ? await row.innerText() : ''
  await peers.getByRole('button', { name: 'Close' }).click()
  return {
    found: Boolean(text),
    connected: text.includes('Connected ·'),
    stale: text.includes('Stale / disconnected'),
    saved: text.includes('Saved'),
  }
}

const sourceConnectionRoles = async (cdp) => {
  assert.equal(await closeAndroidDialog(cdp), true)
  assert.equal(await clickAriaButton(cdp, 'Open menu'), true)
  assert.equal(await clickButton(cdp, 'P2P diagnostics'), true)
  const roles = await cdp.evaluate(`(() => {
    const dialog = document.querySelector('[aria-labelledby="network-title"]');
    const heading = [...(dialog?.querySelectorAll('h3') ?? [])]
      .find((node) => node.textContent?.startsWith('Android background peer'));
    const list = heading?.nextElementSibling?.nextElementSibling;
    if (list?.tagName !== 'UL') return [];
    return [...list.querySelectorAll('li')].map((item) => {
      const label = item.textContent?.trim() ?? '';
      if (label.startsWith('viewer')) return 'viewer';
      if (label.startsWith('source')) return 'source';
      return 'other';
    });
  })()`)
  assert.equal(await closeAndroidDialog(cdp), true)
  await selectNativePeerFilter(cdp, 'Sharing')
  return roles
}

const sourceSessionEvents = async (cdp) => {
  assert.equal(await closeAndroidDialog(cdp), true)
  assert.equal(await clickAriaButton(cdp, 'Open menu'), true)
  assert.equal(await clickButton(cdp, 'P2P diagnostics'), true)
  const events = await cdp.evaluate(`(() => {
    const dialog = document.querySelector('[aria-labelledby="network-title"]');
    return [...(dialog?.querySelectorAll('p') ?? [])]
      .filter((item) => /Recent (background )?sessions:/.test(item.textContent ?? ''))
      .map((item) => item.textContent?.replace(/\\s+/g, ' ').trim() ?? '');
  })()`)
  assert.equal(await closeAndroidDialog(cdp), true)
  await selectNativePeerFilter(cdp, 'Sharing')
  return events
}

const sourceNativeStatus = async (cdp) =>
  await cdp.evaluate(`(async () => {
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (!invoke) return { outcome: 'unavailable' };
    return await Promise.race([
      invoke('android_background_share_status').then((status) => ({
        outcome: 'returned',
        viewerCount: status.shares?.reduce((sum, share) => sum + share.viewerCount, 0) ?? -1,
        events: status.diagnostics?.sessionEvents?.slice(-8).map((event) => event.event) ?? [],
      }), () => ({ outcome: 'error' })),
      new Promise((resolve) => setTimeout(() => resolve({ outcome: 'timeout' }), 3_000)),
    ]);
  })()`)

const browserStopEffect = async (page, cdp, name) => {
  const peers = await openBrowserPeerFilter(page, 'Following')
  const following = peers.locator('.peer-list__item').filter({ hasText: name })
  if (!(await following.evaluate((item) => item.open))) {
    await following.locator('.peer-list__summary').click()
  }
  await following.getByRole('button', { name: 'Stop following' }).click()
  await wait(5_000)
  return {
    zeroViewers: await androidTextIncludes(cdp, '0 connected'),
    oneViewer: await androidTextIncludes(cdp, '1 connected'),
  }
}

const probeAndroidBrowserFanout = async (browser, source, url) => {
  const context = await browser.newContext()
  try {
    const viewer = await context.newPage()
    try {
      await viewer.goto(`http://127.0.0.1:4173/${new URL(url).hash}`, {
        waitUntil: 'domcontentloaded',
        timeout: 90_000,
      })
    } catch {
      throw new Error('Temporary browser viewer could not open the local share preview.')
    }
    await startBrowserLocationPreview(viewer)
    await viewer
      .getByRole('region', { name: 'Location preview' })
      .getByRole('button', { name: 'Add peer' })
      .waitFor({ timeout: 30_000 })
    assert.equal(
      await sourceHasViewerCount(source, 2),
      true,
      'Android source should admit two browser viewers',
    )
    await wait(12_000)
    assert.equal(await currentSourceViewerCount(source), 2, 'both browser viewers stay connected')
    await wait(33_000)
    assert.equal(
      await currentSourceViewerCount(source),
      2,
      'both browser viewers survive the Android source heartbeat timeout',
    )
  } finally {
    await context.close()
  }
  assert.equal(await sourceHasViewerCount(source, 1), true, 'temporary browser viewer leaves')
}

const notificationViewerCounts = (serial) => {
  try {
    return [
      ...adbFor(serial, ['shell', 'dumpsys', 'notification']).matchAll(
        /(\d+) connected across 1 links/g,
      ),
    ]
      .map((match) => Number(match[1]))
      .slice(-5)
  } catch {
    return []
  }
}

const verifyAndroidPeerPresence = async (source, serial, label, name, other, desktop) => {
  try {
    await verifyAndroidTwoLocations(source, label)
  } catch (error) {
    const browserState = await browserFollowStatus(desktop, name).catch(() => ({
      unavailable: true,
    }))
    const otherPhoneState = await androidFollowStatus(other, name).catch(() => ({
      unavailable: true,
    }))
    const sourceRoles = await sourceConnectionRoles(source).catch(() => ['unavailable'])
    const sessionEvents = await sourceSessionEvents(source).catch(() => 'unavailable')
    const nativeStatus = await sourceNativeStatus(source).catch(() => ({ outcome: 'unavailable' }))
    const notificationCounts = notificationViewerCounts(serial)
    const browserStop = await browserStopEffect(desktop, source, name).catch(() => ({
      unavailable: true,
    }))
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}; browser viewer: ${JSON.stringify(browserState)}; other phone viewer: ${JSON.stringify(otherPhoneState)}; source roles: ${JSON.stringify(sourceRoles)}; source session events: ${sessionEvents}; native status: ${JSON.stringify(nativeStatus)}; notification viewer counts: ${JSON.stringify(notificationCounts)}; after browser stops: ${JSON.stringify(browserStop)}`,
      { cause: error },
    )
  }
}

const runThreeWayFlow = async (firstSerial, secondSerial) => {
  let server
  let relay
  let browser
  let first
  let second
  try {
    relay = await startLocalRelay()
    server = await startWebServer('preview')
    for (const [serial, longitude] of [
      [firstSerial, '-70.0001'],
      [secondSerial, '-70.1001'],
    ]) {
      adbFor(serial, ['logcat', '-c'])
      adbFor(serial, ['reverse', 'tcp:9111', 'tcp:9111'])
      adbFor(serial, ['emu', 'geo', 'fix', longitude, '40.0001'])
      for (const permission of [
        'android.permission.ACCESS_FINE_LOCATION',
        'android.permission.ACCESS_BACKGROUND_LOCATION',
        'android.permission.POST_NOTIFICATIONS',
      ]) {
        try {
          adbFor(serial, ['shell', 'pm', 'grant', packageName, permission])
        } catch {
          // Android versions without the permission reject the grant.
        }
      }
      adbFor(serial, ['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
    }
    first = await connectCdp(firstSerial, 9222)
    second = await connectCdp(secondSerial, 9223)
    browser = await chromium.launch({ env: browserProcessEnvironment(process.env) })
    const context = await browser.newContext({
      geolocation: { latitude: 40.2001, longitude: -70.2001 },
      permissions: ['geolocation'],
    })
    const desktop = await context.newPage()
    await desktop.goto('http://127.0.0.1:4173/', {
      waitUntil: 'domcontentloaded',
      timeout: 90_000,
    })
    await desktop.locator('.dock-peers').waitFor({ timeout: 90_000 })
    console.log('Three-way peers started.')

    const firstLink = await createAndroidShare(first, 'Synthetic phone A')
    console.log('First Android link ready.')
    const secondLink = await createAndroidShare(second, 'Synthetic phone B')
    console.log('Second Android link ready.')
    for (const serial of [firstSerial, secondSerial]) {
      assert.equal(backgroundRuntimeCreations(serial), 1, 'one Android background P2P runtime')
    }
    const desktopLink = await createBrowserStarShare(desktop, 'Synthetic desktop')
    console.log('Desktop link ready.')

    await followInBrowser(desktop, firstLink, 1)
    await followInBrowser(desktop, secondLink, 2)
    console.log('Desktop peer accepted two links.')
    await wait(1_500)
    console.log(
      `Android source counts after desktop follows: ${await currentSourceViewerCount(first)}, ${await currentSourceViewerCount(second)}`,
    )
    if (process.argv.includes('--probe-browser-fanout')) {
      await probeAndroidBrowserFanout(browser, first, firstLink)
      console.log('Android source held two browser viewers and released the temporary viewer.')
    }
    assert.equal(await followOnAndroid(first, firstSerial, desktopLink, 1), true)
    console.log('First Android peer accepted the desktop link.')
    assert.equal(await followOnAndroid(second, secondSerial, desktopLink, 1), true)
    console.log('Second Android peer accepted the desktop link.')
    console.log('Both Android peers accepted the desktop link.')
    await wait(1_500)
    console.log(
      `Android source counts after return follows: ${await currentSourceViewerCount(first)}, ${await currentSourceViewerCount(second)}`,
    )
    const previewSecondLinks = process.argv.includes('--preview-second-link')
    const firstSavedSecond = await followOnAndroid(
      first,
      firstSerial,
      secondLink,
      2,
      'paste',
      !previewSecondLinks,
    )
    console.log('First Android peer accepted the other Android link.')
    console.log(
      `Second Android source briefly had two viewers: ${await sourceHasViewerCount(second, 2)}`,
    )
    const secondSavedFirst = await followOnAndroid(
      second,
      secondSerial,
      firstLink,
      2,
      'paste',
      !previewSecondLinks,
    )
    console.log('Second Android peer accepted the other Android link.')
    console.log(
      `First Android source briefly had two viewers: ${await sourceHasViewerCount(first, 2)}`,
    )
    console.log('Both Android peers accepted the other Android link.')
    for (const serial of [firstSerial, secondSerial]) {
      assert.equal(backgroundRuntimeCreations(serial), 1, 'background peer was not duplicated')
    }
    if (!previewSecondLinks) {
      assert.equal(firstSavedSecond, true, 'first Android nickname confirmation')
      assert.equal(secondSavedFirst, true, 'second Android nickname confirmation')
    }

    await verifyAndroidPeerPresence(
      first,
      firstSerial,
      'First Android',
      'Synthetic phone A',
      second,
      desktop,
    )
    await verifyAndroidFollowingControls(first)
    console.log('First Android follow nickname, color and map-focus controls passed.')
    console.log('First Android peer received both locations and saw two viewers.')
    await verifyAndroidPeerPresence(
      second,
      secondSerial,
      'Second Android',
      'Synthetic phone B',
      first,
      desktop,
    )
    console.log('Second Android peer received both locations and saw two viewers.')
    const desktopPeers = await openBrowserPeerFilter(desktop, 'Following')
    await desktopPeers
      .locator('.peer-list__map-action:not(:disabled)')
      .first()
      .waitFor({ timeout: 75_000 })
    await waitFor(
      async () => (await desktop.locator('.peer-list__map-action:not(:disabled)').count()) === 2,
      'both received locations on desktop',
      75_000,
    )
    await desktop
      .getByRole('dialog', { name: 'Peers' })
      .getByRole('button', { name: 'Close' })
      .click()
    await openBrowserPeerFilter(desktop, 'Sharing')
    await desktop
      .locator('.peer-list__count')
      .getByText(/2 connected/)
      .waitFor({ timeout: 75_000 })
    console.log('Two Android peers and a desktop browser exchanged all three Star shares.')

    if (!previewSecondLinks) {
      first.close()
      adbFor(firstSerial, ['shell', 'am', 'force-stop', packageName])
      adbFor(firstSerial, ['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
      first = await connectCdp(firstSerial, 9222)
      await waitFor(
        () => androidTextIncludes(first, 'Following 2'),
        'saved Android follows after restart',
      )
      await selectNativePeerFilter(first, 'Following')
      await expandNativePeerRows(first)
      const restoredFollows =
        await first.evaluate(`([...document.querySelectorAll('.peer-list article.peer-link-item')]
        .map((item) => ({
          name: item.querySelector('strong')?.textContent?.trim(),
          saved: item.textContent?.includes('Saved') === true,
        })))`)
      assert.deepEqual(restoredFollows.map((follow) => follow.name).sort(), [
        'Synthetic desktop',
        'Synthetic phone B',
      ])
      assert.equal(
        restoredFollows.every((follow) => follow.saved),
        true,
      )
      await waitFor(
        () =>
          first.evaluate(
            `document.querySelectorAll('.peer-list__map-action:not(:disabled)').length === 2`,
          ),
        'both saved Android follows reconnecting after restart',
        75_000,
      )
      console.log('Android protected follows and both received locations survived restart.')
    }
  } finally {
    first?.close()
    second?.close()
    await browser?.close()
    await stopChild(server)
    relay?.kill('SIGTERM')
    for (const serial of [firstSerial, secondSerial]) {
      try {
        adbFor(serial, ['shell', 'am', 'force-stop', packageName])
        adbFor(serial, ['reverse', '--remove', 'tcp:9111'])
      } catch {
        // Managed emulators may already be stopping after a failed test.
      }
    }
  }
}

const runDirectTransportSmoke = async () => {
  let cdp
  let server
  let relay
  let browser
  let viewerContext
  let share
  try {
    relay = await startLocalRelay()
    server = await startWebServer()
    adb(['reverse', 'tcp:9111', 'tcp:9111'])
    cdp = await setupNativeBackgroundSmoke()
    share = await startDirectBackgroundShare(cdp, null, {
      name: 'Direct transport smoke',
      requireViewerApproval: false,
    })
    adb(['shell', 'input', 'keyevent', 'KEYCODE_HOME'])
    await waitFor(
      () =>
        adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
          'LocationShareService',
        ),
      'the Android foreground service for the direct-transport smoke',
    )

    browser = await chromium.launch({ env: browserProcessEnvironment(process.env) })
    viewerContext = await browser.newContext({
      geolocation: { latitude: 40.0002, longitude: -70.0002 },
      permissions: ['geolocation'],
    })
    const viewer = await viewerContext.newPage()
    await viewer.goto('http://127.0.0.1:4173/', { waitUntil: 'domcontentloaded' })
    const directInvitation = await viewer.evaluate(async (url) => {
      const { webRtcShareInvitation } = await import('../tests/fixtures/share-probe.ts')
      return webRtcShareInvitation(url)
    }, share.url)
    const directDiagnostics = []
    viewer.on('console', (message) => {
      const text = message.text()
      if (message.type() === 'error' || text.includes('sharing.'))
        directDiagnostics.push(text.slice(0, 240))
      if (directDiagnostics.length > 40) directDiagnostics.shift()
    })
    viewer.on('pageerror', (error) =>
      directDiagnostics.push(`pageerror: ${String(error).slice(0, 240)}`),
    )
    let previewError
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await viewer.goto(`http://127.0.0.1:4173/${new URL(directInvitation).hash}`, {
        waitUntil: 'domcontentloaded',
        timeout: 90_000,
      })
      try {
        await startBrowserLocationPreview(viewer)
        await viewer
          .getByRole('region', { name: 'Location preview' })
          .getByRole('button', { name: 'Add peer' })
          .waitFor({ timeout: 60_000 })
        previewError = undefined
        break
      } catch (error) {
        previewError = error
        await wait(2_000)
      }
    }
    if (previewError) {
      const viewerState = await viewer.evaluate(() => {
        const text = document.body.innerText
        return {
          connecting: text.includes('Connecting'),
          ended: text.includes('ended'),
          unavailable: text.includes('unavailable'),
          failed: text.includes('failed'),
          unreachable: text.includes('reachable'),
          excerpt: text.slice(0, 400),
        }
      })
      const native = await readBackgroundTransportSummary(cdp)
      const addressForms = await describeInvitationAddresses(viewer, directInvitation)
      throw new Error(
        `WebRTC invitation failed before preview: ${JSON.stringify({ viewerState, addressForms, native, directDiagnostics })}`,
        { cause: previewError },
      )
    }
    await addBrowserPeer(viewer)
    const peers = await openBrowserPeerFilter(viewer, 'Following')
    try {
      await peers.locator('.peer-list__map-action:not(:disabled)').waitFor({ timeout: 30_000 })
    } catch (error) {
      const followRows = await peers
        .locator('.peer-list article.peer-link-item')
        .evaluateAll((rows) => rows.map((row) => row.textContent?.trim() ?? ''))
      throw new Error(
        `Direct transport never delivered a usable location: ${JSON.stringify({
          followRows,
          viewerOnline: await viewer.getByText('P2P online').isVisible(),
          native: await readBackgroundTransportSummary(cdp),
          directDiagnostics,
        })}`,
        { cause: error },
      )
    }

    let observed = await readBackgroundTransportSummary(cdp)
    try {
      await waitFor(
        async () => {
          observed = await readBackgroundTransportSummary(cdp)
          return observed.connections.some(
            (connection) =>
              connection.role === 'viewer' && directTransportKinds.has(connection.transport),
          )
        },
        'a classified direct Android transport for the browser viewer',
        30_000,
      )
    } catch (error) {
      throw new Error(
        `Android never classified a direct transport for the browser viewer: ${JSON.stringify(observed)}`,
        { cause: error },
      )
    }
    console.log(
      `[android-test] direct Android transport classified: ${JSON.stringify(observed.connections)}`,
    )

    const updatesBeforeRelayLoss = await receivedUpdateCount(viewer)
    relay.kill('SIGTERM')
    relay = undefined
    await waitFor(
      async () => {
        try {
          return !(await fetch('http://127.0.0.1:9113/health')).ok
        } catch {
          return true
        }
      },
      'the local relay to stop',
      15_000,
    )
    adb(['emu', 'geo', 'fix', '-70.0202', '40.0202'])
    try {
      await waitFor(
        async () => (await receivedUpdateCount(viewer)) > updatesBeforeRelayLoss,
        'a location update over the direct transport after relay shutdown',
        45_000,
      )
    } catch (error) {
      const afterLoss = await readBackgroundTransportSummary(cdp)
      throw new Error(
        `No location update reached the browser after relay shutdown: ${JSON.stringify(afterLoss)}`,
        { cause: error },
      )
    }
    console.log('[android-test] sharing continued after the local relay shut down.')
  } finally {
    await viewerContext?.close().catch(() => undefined)
    await browser?.close()
    server?.kill('SIGTERM')
    relay?.kill('SIGTERM')
    if (share) {
      try {
        await cdp?.evaluate(
          `window.__TAURI_INTERNALS__?.invoke('android_stop_background_share', { shareId: ${JSON.stringify(share.shareId)} })`,
        )
      } catch {
        // The smoke may have lost the debugger during relay-loss recovery.
      }
    }
    try {
      adb(['reverse', '--remove', 'tcp:9111'])
    } catch {
      // Best-effort cleanup.
    }
    cdp?.close()
    adb(['shell', 'am', 'force-stop', packageName])
  }
}

const runCaptiveTransportSmoke = async () => {
  let cdp
  let relay
  let responder
  try {
    const captive = await startCaptivePortalResponder(9112)
    responder = captive.server
    try {
      adb(['reverse', '--remove', 'tcp:9111'])
    } catch {
      // No reverse mapping existed yet.
    }
    adb(['reverse', 'tcp:9111', 'tcp:9112'])
    cdp = await setupNativeBackgroundSmoke()
    await clickNativePeerAction(cdp, 'All', 'Share location')
    assert.equal(await clickButton(cdp, 'Create location link'), true)
    let blocked
    try {
      await waitFor(
        async () => {
          blocked = await readBackgroundStatus(cdp)
          const serviceRunning = adb([
            'shell',
            'dumpsys',
            'activity',
            'services',
            packageName,
          ]).includes('LocationShareService')
          return !serviceRunning && blocked.shares.length === 0 && blocked.state === 'error'
        },
        'the captive/blocked-relay fail-closed state',
        60_000,
      )
    } catch (error) {
      const status = await readBackgroundStatus(cdp)
      const states = adb(['logcat', '-d', '-s', 'ConstellationStatus:I', '*:S'])
        .split('\n')
        .map((line) => line.match(/stored=(starting|sharing|stopped|error|paused)/)?.[1])
        .filter(Boolean)
        .slice(-12)
      throw new Error(
        `Blocked relay status failed: ${JSON.stringify({
          state: status.state,
          peerStatus: status.peerStatus,
          shares: status.shares.length,
          requests: captive.requests.length,
          failureVisible: status.message === 'No reachable P2P address is available.',
          states,
        })}`,
        { cause: error },
      )
    }
    assert.ok(captive.requests.length > 0, 'the captive responder must see the relay attempt')
    assert.equal(blocked.message, 'No reachable P2P address is available.')
    assert.equal(
      (await readBackgroundStatus(cdp)).state,
      'error',
      'stopping a failed service must preserve its failure status',
    )
    console.log(
      `[android-test] captive/blocked relay failed closed: ${JSON.stringify({ state: blocked.state, message: blocked.message })}`,
    )
    await closeAndroidDialog(cdp)

    try {
      adb(['reverse', '--remove', 'tcp:9111'])
    } catch {
      // The captive mapping is already gone.
    }
    relay = await startLocalRelay()
    adb(['reverse', 'tcp:9111', 'tcp:9111'])
    const share = await startDirectBackgroundShare(cdp, null, { name: 'Captive recovery smoke' })
    assert.match(share.url, /#share=/)
    await waitFor(
      () =>
        adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
          'LocationShareService',
        ),
      'background sharing after the relay recovered',
      30_000,
    )
    console.log('[android-test] sharing recovered once the real relay was reachable.')

    adb(['reverse', '--remove', 'tcp:9111'])
    adb(['reverse', 'tcp:9111', 'tcp:9112'])
    await assert.rejects(
      startDirectBackgroundShare(cdp, null, {
        name: 'Blocked second share',
        expectedShareCount: 2,
      }),
      /Android native background share did not become ready/,
    )
    const failedSecond = await readBackgroundStatus(cdp)
    assert.equal(failedSecond.state, 'error')
    assert.equal(failedSecond.message, 'No reachable P2P address is available.')
    assert.deepEqual(
      failedSecond.shares.map((entry) => entry.shareId),
      [share.shareId],
    )

    adb(['reverse', '--remove', 'tcp:9111'])
    adb(['reverse', 'tcp:9111', 'tcp:9111'])
    const second = await startDirectBackgroundShare(cdp, null, {
      name: 'Active share retry smoke',
      expectedShareCount: 2,
    })
    const recovered = await readBackgroundStatus(cdp)
    assert.equal(recovered.shares.length, 2)
    assert.deepEqual(
      recovered.shares.map((entry) => entry.shareId).sort(),
      [share.shareId, second.shareId].sort(),
    )
    console.log(
      '[android-test] failed second creation retried once while preserving the first link.',
    )

    for (const active of [share, second]) {
      await cdp.evaluate(
        `window.__TAURI_INTERNALS__.invoke('android_stop_background_share', { shareId: ${JSON.stringify(active.shareId)} })`,
      )
    }
    await waitFor(
      async () => {
        const status = await readBackgroundStatus(cdp)
        return status.shares.length === 0 && status.endNotificationCount === 2
      },
      'both revoked links to retain their end notifications',
      30_000,
    )
    adb(['reverse', '--remove', 'tcp:9111'])
    adb(['reverse', 'tcp:9111', 'tcp:9112'])
    await assert.rejects(
      startDirectBackgroundShare(cdp, null, { name: 'Blocked create with notices' }),
      /Android native background share did not become ready/,
    )
    const noticeFailure = await readBackgroundStatus(cdp)
    assert.equal(
      noticeFailure.endNotificationCount,
      2,
      'creation failure must preserve end notices',
    )
    assert.equal(noticeFailure.oldSharing.length, 2, 'creation failure must preserve ended history')
    assert.equal(
      adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
        'LocationShareService',
      ),
      true,
      'creation failure must keep the revocation notice endpoints running',
    )
    console.log('[android-test] creation failure preserved both revocation notice endpoints.')
  } finally {
    responder?.close()
    relay?.kill('SIGTERM')
    try {
      adb(['reverse', '--remove', 'tcp:9111'])
    } catch {
      // Best-effort cleanup.
    }
    cdp?.close()
    adb(['shell', 'am', 'force-stop', packageName])
  }
}

const runMeteredPolicySmoke = async () => {
  let cdp
  let relay
  let alwaysShare
  let saverShare
  let foregroundShare
  try {
    relay = await startLocalRelay()
    adb(['reverse', 'tcp:9111', 'tcp:9111'])
    cdp = await setupNativeBackgroundSmoke()

    const wifiNetworkId = firstSavedWifiNetworkId()
    assert.ok(wifiNetworkId, 'the emulator must expose a synthetic Wi-Fi network')
    const setWifiMetered = (metered) => {
      try {
        adb(['shell', 'cmd', 'netpolicy', 'set', 'metered-network', wifiNetworkId, String(metered)])
      } catch {
        // The synthetic emulator returns a nonzero exit even when the value applies.
      }
    }
    const notificationDump = () => adb(['shell', 'dumpsys', 'notification', '--noredact'])
    const shareById = (status, shareId) => status.shares.find((share) => share.shareId === shareId)
    const waitForShare = async (label, check, timeout = 30_000) => {
      try {
        await waitFor(async () => check(await readPolicyStatus(cdp)), label, timeout)
      } catch (error) {
        const status = await readPolicyStatus(cdp).catch(() => undefined)
        throw new Error(`${label}: ${JSON.stringify(status)}`, { cause: error })
      }
    }

    alwaysShare = await startDirectBackgroundShare(cdp, null, {
      name: 'Always policy smoke A',
      battery: 'balanced',
      network: 'always',
    })
    saverShare = await startDirectBackgroundShare(cdp, null, {
      name: 'Metered policy smoke B',
      battery: 'saver',
      network: 'pause-when-metered',
      expectedShareCount: 2,
    })
    assert.equal(alwaysShare.battery, 'balanced')
    assert.equal(saverShare.battery, 'saver')
    assert.equal(saverShare.network, 'pause-when-metered')
    await waitForShare(
      'the strictest balanced sampling while the always link is active',
      (status) => status.sampling === 'balanced',
    )

    try {
      setWifiMetered(false)
      await waitForShare('the unmetered baseline', (status) => status.pauseReason === null)

      setWifiMetered(true)
      await waitForShare(
        'the per-link metered pause',
        (status) =>
          shareById(status, saverShare.shareId)?.paused === 'metered' &&
          shareById(status, alwaysShare.shareId)?.paused === null,
      )
      const meteredStatus = await readPolicyStatus(cdp)
      const pausedSaver = shareById(meteredStatus, saverShare.shareId)
      const alwaysBefore = shareById(meteredStatus, alwaysShare.shareId)
      assert.equal(meteredStatus.sampling, 'balanced', 'the always link keeps balanced sampling')
      try {
        await waitFor(
          () => notificationDump().includes('1 of 2 links paused on metered network'),
          'the partial-pause notification',
          10_000,
        )
      } catch (error) {
        const meteredNotification = notificationDump()
        throw new Error(
          `the notification must report the partial pause honestly: ${JSON.stringify({
            status: await readPolicyStatus(cdp).catch(() => undefined),
            notification: meteredNotification
              .split(/\r?\n/)
              .filter((line) => /paused|links|constellation/i.test(line))
              .slice(0, 10),
          })}`,
          { cause: error },
        )
      }
      adb(['emu', 'geo', 'fix', '-70.0301', '40.0301'])
      await waitForShare(
        'the always link to keep publishing while the metered link is paused',
        (status) => {
          const always = shareById(status, alwaysShare.shareId)
          const saver = shareById(status, saverShare.shareId)
          return (
            always?.paused === null &&
            typeof always?.lastUpdateAt === 'number' &&
            always.lastUpdateAt > (alwaysBefore?.lastUpdateAt ?? 0) &&
            saver?.paused === 'metered' &&
            saver?.lastUpdateAt === pausedSaver?.lastUpdateAt
          )
        },
        45_000,
      )

      setWifiMetered(false)
      await waitForShare(
        'the metered pause to clear for the opted-in link',
        (status) => shareById(status, saverShare.shareId)?.paused === null,
      )
      const resumedBefore = shareById(await readPolicyStatus(cdp), saverShare.shareId)?.lastUpdateAt
      adb(['emu', 'geo', 'fix', '-70.0401', '40.0401'])
      await waitForShare(
        'the resumed link to publish again',
        (status) => {
          const saver = shareById(status, saverShare.shareId)
          return (
            typeof saver?.lastUpdateAt === 'number' && saver.lastUpdateAt > (resumedBefore ?? 0)
          )
        },
        45_000,
      )
      const resumed = await readPolicyStatus(cdp)
      assert.equal(shareById(resumed, saverShare.shareId)?.shareId, saverShare.shareId)
      assert.equal(shareById(resumed, saverShare.shareId)?.expiresAt, null)
      assert.equal(notificationDump().includes('paused on metered network'), false)

      adb(['shell', 'cmd', 'netpolicy', 'set', 'restrict-background', 'true'])
      await waitForShare(
        'the per-link Data Saver pause',
        (status) =>
          shareById(status, saverShare.shareId)?.paused === 'data-saver' &&
          shareById(status, alwaysShare.shareId)?.paused === null,
      )
      const dataSaverStatus = await readPolicyStatus(cdp)
      assert.equal(dataSaverStatus.sampling, 'balanced')
      assert.ok(notificationDump().includes('1 of 2 links paused on Data Saver'))
      adb(['shell', 'cmd', 'netpolicy', 'set', 'restrict-background', 'false'])
      await waitForShare(
        'the Data Saver pause to clear',
        (status) => shareById(status, saverShare.shareId)?.paused === null,
      )
    } finally {
      try {
        adb(['shell', 'cmd', 'netpolicy', 'set', 'restrict-background', 'false'])
      } catch {
        // Best-effort policy cleanup.
      }
      try {
        adb(['shell', 'cmd', 'netpolicy', 'set', 'metered-network', wifiNetworkId, 'undefined'])
      } catch {
        // The emulator reports a nonzero exit for this reset even when it applies.
      }
    }

    await cdp.evaluate(
      `window.__TAURI_INTERNALS__.invoke('android_stop_background_share', { shareId: ${JSON.stringify(alwaysShare.shareId)} })`,
    )
    await waitForShare(
      'saver sampling once only the saver link remains',
      (status) => status.sampling === 'saver' && status.shares.length === 1,
    )

    foregroundShare = await startDirectBackgroundShare(cdp, null, {
      name: 'Foreground policy smoke C',
      publication: 'foreground',
      battery: 'saver',
      network: 'pause-when-metered',
      expectedShareCount: 2,
    })
    assert.equal(foregroundShare.battery, 'balanced')
    assert.equal(foregroundShare.network, 'always')
    setWifiMetered(true)
    await waitForShare(
      'the metered pause for the background saver link',
      (status) => shareById(status, saverShare.shareId)?.paused === 'metered',
    )
    const foregroundStatus = await readPolicyStatus(cdp)
    const foregroundBefore = shareById(foregroundStatus, foregroundShare.shareId)?.lastUpdateAt
    assert.equal(shareById(foregroundStatus, foregroundShare.shareId)?.paused, null)
    adb(['emu', 'geo', 'fix', '-70.0501', '40.0501'])
    await waitForShare(
      'the foreground-only link to keep publishing on metered',
      (status) => {
        const foreground = shareById(status, foregroundShare.shareId)
        return (
          foreground?.paused === null &&
          typeof foreground?.lastUpdateAt === 'number' &&
          foreground.lastUpdateAt > (foregroundBefore ?? 0)
        )
      },
      45_000,
    )
    setWifiMetered(false)

    console.log('[android-test] legacy per-link policy compatibility passed before global review.')
    const identities = (await readPolicyStatus(cdp)).shares.map(({ shareId, url }) => ({
      shareId,
      url,
    }))
    await cdp.evaluate(`window.__TAURI_INTERNALS__.invoke('android_set_sharing_behavior', {
      behavior: { publication: 'background', battery: 'saver', network: 'pause-when-metered' }
    })`)
    await waitForShare(
      'global behavior replaces all legacy policies',
      (status) =>
        status.shares.length === 2 &&
        status.shares.every(
          (share) =>
            share.publication === 'background' &&
            share.battery === 'saver' &&
            share.network === 'pause-when-metered',
        ),
    )
    assert.deepEqual(
      (await readPolicyStatus(cdp)).shares.map(({ shareId, url }) => ({ shareId, url })),
      identities,
    )
    setWifiMetered(true)
    await waitForShare('global metered policy pauses every active link', (status) =>
      status.shares.every((share) => share.paused === 'metered'),
    )
    setWifiMetered(false)
    await waitForShare(
      'global metered policy resumes every active link',
      (status) =>
        status.shares.every((share) => share.paused === null) && status.sampling === 'saver',
    )
    await cdp.evaluate(`window.__TAURI_INTERNALS__.invoke('android_set_sharing_behavior', {
      behavior: { publication: 'foreground', battery: 'saver', network: 'pause-when-metered' }
    })`)
    await waitForShare(
      'explicit foreground behavior normalizes all active source policies',
      (status) =>
        status.shares.every(
          (share) =>
            share.publication === 'foreground' &&
            share.battery === 'balanced' &&
            share.network === 'always',
        ),
    )
    console.log(
      '[android-test] global behavior replaced legacy policies while preserving link identities.',
    )
  } finally {
    try {
      adb(['shell', 'cmd', 'netpolicy', 'set', 'restrict-background', 'false'])
    } catch {
      // Best-effort cleanup after policy emulation.
    }
    for (const share of [foregroundShare, saverShare, alwaysShare]) {
      if (!share) continue
      try {
        await cdp?.evaluate(
          `window.__TAURI_INTERNALS__?.invoke('android_stop_background_share', { shareId: ${JSON.stringify(share.shareId)} })`,
        )
      } catch {
        // The debugger may already be gone after the policy smoke.
      }
    }
    relay?.kill('SIGTERM')
    try {
      adb(['reverse', '--remove', 'tcp:9111'])
    } catch {
      // Best-effort cleanup.
    }
    cdp?.close()
    adb(['shell', 'am', 'force-stop', packageName])
  }
}

const runRestrictedStartSmoke = async () => {
  let cdp
  let relay
  let alwaysShare
  let saverShare
  const processPid = () => {
    try {
      return adb(['shell', 'pidof', packageName]).trim().split(/\s+/)[0] ?? ''
    } catch {
      return ''
    }
  }
  try {
    relay = await startLocalRelay()
    adb(['reverse', 'tcp:9111', 'tcp:9111'])
    cdp = await setupNativeBackgroundSmoke()

    const wifiNetworkId = firstSavedWifiNetworkId()
    assert.ok(wifiNetworkId, 'the emulator must expose a synthetic Wi-Fi network')
    const setWifiMetered = (metered) => {
      try {
        adb(['shell', 'cmd', 'netpolicy', 'set', 'metered-network', wifiNetworkId, String(metered)])
      } catch {
        // The synthetic emulator returns a nonzero exit even when the value applies.
      }
    }
    const shareById = (status, shareId) => status.shares.find((share) => share.shareId === shareId)
    const waitForShare = async (label, check, timeout = 30_000) => {
      try {
        await waitFor(async () => check(await readPolicyStatus(cdp)), label, timeout)
      } catch (error) {
        const status = await readPolicyStatus(cdp).catch(() => undefined)
        throw new Error(`${label}: ${JSON.stringify(status)}`, { cause: error })
      }
    }

    try {
      setWifiMetered(true)
      alwaysShare = await startDirectBackgroundShare(cdp, null, {
        name: 'Restricted start always A',
        battery: 'balanced',
        network: 'always',
      })
      saverShare = await startDirectBackgroundShare(cdp, null, {
        name: 'Restricted start pause B',
        battery: 'saver',
        network: 'pause-when-metered',
        expectedShareCount: 2,
      })
      await waitForShare(
        'the pause link to fail closed while the restriction is already active',
        (status) =>
          shareById(status, saverShare.shareId)?.paused === 'metered' &&
          shareById(status, alwaysShare.shareId)?.paused === null,
      )
      assert.equal(
        shareById(await readPolicyStatus(cdp), saverShare.shareId)?.lastUpdateAt,
        null,
        'a restricted pause link must not publish before its policy is applied',
      )
      adb(['emu', 'geo', 'fix', '-70.0601', '40.0601'])
      await waitForShare(
        'the always link to publish under the same restriction',
        (status) => typeof shareById(status, alwaysShare.shareId)?.lastUpdateAt === 'number',
        45_000,
      )
      assert.equal(
        shareById(await readPolicyStatus(cdp), saverShare.shareId)?.lastUpdateAt,
        null,
        'the restricted pause link must stay unpublished',
      )

      cdp.close()
      cdp = undefined
      const originalPid = processPid()
      assert.match(originalPid, /^\d+$/)
      adb(['shell', 'run-as', packageName, '/system/bin/kill', '-9', originalPid])
      let restartedPid = ''
      await waitFor(
        () => {
          restartedPid = processPid()
          return (
            /^\d+$/.test(restartedPid) &&
            restartedPid !== originalPid &&
            adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
              'LocationShareService',
            )
          )
        },
        'START_STICKY recovery while the restriction is active',
        45_000,
      )

      adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
      cdp = undefined
      for (let attempt = 0; attempt < 8 && !cdp; attempt += 1) {
        let candidate
        try {
          candidate = await connectCdp()
          const responsive = await Promise.race([
            candidate.evaluate(`typeof window.__TAURI_INTERNALS__?.invoke === 'function'`),
            wait(5_000).then(() => false),
          ])
          if (responsive) {
            cdp = candidate
            break
          }
        } catch {
          // Process recovery can briefly leave a stale WebView target behind.
        }
        candidate?.close()
        await wait(1_000)
      }
      if (!cdp) throw new Error('Tauri bridge did not stabilize after restricted restart.')

      await waitForShare(
        'the restored pause link to remain unpublished while restricted',
        (status) =>
          shareById(status, saverShare.shareId)?.paused === 'metered' &&
          shareById(status, saverShare.shareId)?.lastUpdateAt === null,
        60_000,
      )
      adb(['emu', 'geo', 'fix', '-70.0701', '40.0701'])
      await waitForShare(
        'the restored always link to publish',
        (status) => typeof shareById(status, alwaysShare.shareId)?.lastUpdateAt === 'number',
        45_000,
      )
      assert.equal(
        shareById(await readPolicyStatus(cdp), saverShare.shareId)?.lastUpdateAt,
        null,
        'the restored pause link must stay unpublished',
      )
      console.log('[android-test] restricted start and restart kept the opted-in link unpublished.')
    } finally {
      try {
        adb(['shell', 'cmd', 'netpolicy', 'set', 'metered-network', wifiNetworkId, 'undefined'])
      } catch {
        // The emulator reports a nonzero exit for this reset even when it applies.
      }
    }
  } finally {
    for (const share of [saverShare, alwaysShare]) {
      if (!share) continue
      try {
        await cdp?.evaluate(
          `window.__TAURI_INTERNALS__?.invoke('android_stop_background_share', { shareId: ${JSON.stringify(share.shareId)} })`,
        )
      } catch {
        // The debugger may already be gone after the restart smoke.
      }
    }
    relay?.kill('SIGTERM')
    try {
      adb(['reverse', '--remove', 'tcp:9111'])
    } catch {
      // Best-effort cleanup.
    }
    cdp?.close()
    adb(['shell', 'am', 'force-stop', packageName])
  }
}

const describeInvitationAddresses = (viewer, shareUrl) =>
  viewer.evaluate(async (url) => {
    const { parseShareInvitation } = await import('/src/sharing/shareLink.ts')
    return parseShareInvitation(url, 0).addresses.map((address) =>
      address.includes('/webrtc') ? 'WebRTC relay' : 'circuit relay',
    )
  }, shareUrl)

const verifyBrowserRevocation = async (viewer, cdp) => {
  try {
    await viewer
      .locator('.dock-peers')
      .filter({ hasText: 'Following 0' })
      .waitFor({ timeout: 15_000 })
  } catch (error) {
    throw new Error(
      `Revocation delivery failed: ${JSON.stringify({
        source: await readBackgroundTransportSummary(cdp),
        viewerStillFollowing: await viewer
          .locator('.dock-peers')
          .filter({ hasText: 'Following 1' })
          .isVisible(),
        viewerOnline: await viewer.getByText('P2P online').isVisible(),
      })}`,
      { cause: error },
    )
  }
  const openSheet = viewer.getByRole('dialog')
  if (await openSheet.isVisible()) {
    await openSheet.getByRole('button', { name: 'Close', exact: true }).click()
  }
  const history = await openBrowserPeerFilter(viewer, 'Following')
  await openBrowserFilterMenu(history)
  const showEnded = history.getByLabel('Show ended')
  if (!(await showEnded.isChecked())) await showEnded.check()
  await expect(history.locator('.peer-list__item')).toHaveCount(1)
  await expect(history).toContainText('Followed · Revoked')
  await expect(history.locator('.peer-list__map-action')).toHaveCount(0)
}

const createBrowserReturnShare = async (page) => {
  const saved = page.getByRole('region', { name: 'Peer added' })
  if (await saved.isVisible()) {
    await saved.getByRole('button', { name: 'Share back' }).click()
  } else {
    const peers = await openBrowserPeerFilter(page, 'Following')
    const firstPeer = peers.locator('.peer-list__item').first()
    if (!(await firstPeer.evaluate((element) => element.open))) {
      await firstPeer.locator('.peer-list__summary').click()
    }
    // Share back moved into the collapsible per-link Connection details section.
    const connection = firstPeer.locator('.peer-list__section--connection')
    await connection.evaluate((element) => {
      element.open = true
    })
    await connection.getByRole('button', { name: /Share back to/ }).click()
  }
  const form = page.getByRole('dialog', { name: 'Share your location' })
  await expect(form).toContainText('Only this sender receives the private offer')
  await expect(form.getByText('How many viewers?', { exact: true })).toHaveCount(0)
  await expect(form.getByRole('button', { name: 'Neighbourhood' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(form.getByRole('button', { name: '1 hour' })).toHaveAttribute('aria-pressed', 'true')
  await form.getByRole('button', { name: 'Create location link' }).click()
  await expect(form).toHaveCount(0, { timeout: 30_000 })
}

const verifyNativeAutomaticReturn = async (cdp, browser, shareUrl) => {
  const context = await browser.newContext({
    geolocation: { latitude: 40.0003, longitude: -70.0003 },
    permissions: ['geolocation'],
  })
  try {
    const peer = await context.newPage()
    await peer.goto(`http://127.0.0.1:4173/${new URL(shareUrl).hash}`, {
      waitUntil: 'domcontentloaded',
    })
    await startBrowserLocationPreview(peer)
    await peer
      .getByRole('region', { name: 'Location preview' })
      .getByRole('button', { name: 'Add peer' })
      .click({ timeout: 30_000 })
    await createBrowserReturnShare(peer)
    await waitFor(
      () => androidTextIncludes(cdp, 'Following 2'),
      'an automatically accepted second return',
      30_000,
    )
    await waitFor(
      async () => (await readBackgroundStatus(cdp)).returnOfferCount === 0,
      'the acknowledged second return offer',
      30_000,
    )
    assert.equal(await androidTextIncludes(cdp, 'Allow share-back?'), false)
    await selectNativePeerFilter(cdp, 'Following')
    await waitFor(
      async () =>
        (await cdp.evaluate(
          `document.querySelectorAll('.peer-list__map-action:not(:disabled)').length`,
        )) === 2,
      'both returned locations',
      30_000,
    )
    assert.equal(await closeAndroidDialog(cdp), true)
  } finally {
    await context.close()
  }
  await waitFor(
    async () => (await readBackgroundTransportSummary(cdp)).viewerCount === 1,
    'the temporary second viewer to leave the original share',
    30_000,
  )
  console.log(
    '[android-test] same-link group accepted a second return without another prompt or viewer loop',
  )
}

const runAndroidBrowserComparisonSmoke = async (source, browser) => {
  // A real Android background publisher and an independent Chromium viewer.
  // In particular, this is not two browser tabs or two emulated Android apps.
  const sourceLink = await createAndroidShare(source, 'Synthetic Android source', { capacity: 1 })
  const context = await browser.newContext({
    geolocation: { latitude: 40.0002, longitude: -70.0002 },
    permissions: ['geolocation'],
  })
  try {
    const viewer = await context.newPage()
    const invitation = new URL(sourceLink)
    await viewer.goto(`http://127.0.0.1:4173/${invitation.hash}`, {
      waitUntil: 'domcontentloaded',
      timeout: 90_000,
    })
    const approval = '[aria-label="Viewer access request"]'
    const preview = await startBrowserLocationPreview(viewer)
    await preview.getByText('Waiting for sender approval').waitFor({ timeout: 60_000 })
    const browserLetters = () =>
      preview
        .locator('.device-comparison-letters')
        .textContent()
        .then((text) => text?.trim() ?? '')
    const androidLetters = () =>
      source.evaluate(
        `document.querySelector('${approval} .device-comparison-letters')?.textContent?.trim() ?? ''`,
      )
    await waitFor(
      async () => {
        const receiver = await browserLetters().catch(() => '')
        const sender = await androidLetters().catch(() => '')
        return /^[A-Z]{4}$/.test(receiver) && receiver === sender
      },
      'matching authenticated letters on Android source and desktop browser viewer',
      60_000,
    )
    const pending = await readBackgroundTransportSummary(source)
    assert.equal(pending.viewerCount, 0, 'sender cannot admit viewer before approval')
    assert.equal(pending.confirmedViewerCount, 0, 'no location receipt before approval')
    assert.equal(
      await preview.getByRole('button', { name: 'Add peer' }).count(),
      0,
      'browser cannot save a not-yet-authorized peer',
    )
    await waitFor(
      () =>
        source.evaluate(
          `[...document.querySelectorAll('${approval} button')].some(
            (button) => button.textContent?.trim() === 'Approve this device' && !button.disabled
          )`,
        ),
      'enabled Android approval after code comparison',
      15_000,
    )
    assert.equal(await tapAndroidButton(source, 'Approve this device'), true)
    await waitFor(
      async () => (await readBackgroundTransportSummary(source)).viewerCount === 1,
      'exactly one admitted browser viewer',
      60_000,
    )
    injectShareFlowLocation('-70.0011', '40.0011')
    await preview.getByRole('button', { name: 'Add peer' }).waitFor({ timeout: 60_000 })
    await preview.getByRole('button', { name: 'Add peer' }).click()
    await waitFor(
      async () => (await readBackgroundTransportSummary(source)).confirmedViewerCount === 1,
      'authenticated location receipt from approved browser viewer',
      60_000,
    )
    console.log(
      'Android source and browser viewer displayed matching fresh letters before authorization.',
    )
  } finally {
    await context.close()
  }
}

const runBrowserAndroidComparisonSmoke = async (viewer, browser) => {
  // Independent Chromium publisher and Android WebView recipient.
  const context = await browser.newContext({
    geolocation: { latitude: 40.0002, longitude: -70.0002 },
    permissions: ['geolocation'],
  })
  try {
    await waitForNativeApp(viewer, 'Android receiver before browser invitation')
    await dismissAndroidSettingsSheet(viewer)
    const sender = await context.newPage()
    await sender.goto('http://127.0.0.1:4173/', {
      waitUntil: 'domcontentloaded',
      timeout: 90_000,
    })
    const sourceLink = await createBrowserStarShare(sender, 'Synthetic browser source', {
      capacity: 1,
    })
    await followOnAndroid(viewer, viewer.serial, sourceLink, 1, 'paste', true, {
      beforeConsent: async () => {
        assert.equal(
          await sender.getByRole('region', { name: 'Viewer access request' }).count(),
          0,
          'browser sender must not receive a request before Android consent',
        )
      },
      afterConsent: async () => {
        const approval = sender.getByRole('region', { name: 'Viewer access request' })
        await approval.waitFor({ state: 'visible', timeout: 60_000 })
        const receiverLetters = () =>
          viewer.evaluate(
            `document.querySelector('[aria-label="Location preview"] .device-comparison-letters')?.textContent?.trim() ?? ''`,
          )
        const senderLetters = () =>
          approval
            .locator('.device-comparison-letters')
            .textContent()
            .then((text) => text?.trim() ?? '')
        await waitFor(
          async () => {
            const receiver = await receiverLetters()
            const source = await senderLetters().catch(() => '')
            return /^[A-Z]{4}$/.test(receiver) && receiver === source
          },
          'matching authenticated letters on browser sender and Android viewer',
          60_000,
        )
        assert.equal(
          await viewer.evaluate(
            `![...document.querySelectorAll('[aria-label="Location preview"] button')].some(
              (button) => button.textContent?.trim() === 'Add peer'
            )`,
          ),
          true,
          'Android cannot save an unapproved peer',
        )
        await approval.getByRole('button', { name: 'Approve this device' }).click()
      },
    })
    const peers = await openBrowserPeerFilter(sender, 'Sharing')
    await peers
      .locator('.peer-list__count')
      .getByText(/1 connected/)
      .waitFor({ timeout: 60_000 })
    console.log(
      'Browser source and Android viewer displayed matching fresh letters before authorization.',
    )
  } finally {
    await context.close()
  }
}

const runShareFlow = async (cdp, browser, options = {}) => {
  console.log('[android-test] creating background share')
  await waitForNativeApp(cdp, 'Android sharing controls')
  await configureAndroidBackgroundSharing(cdp)
  await clickNativePeerAction(cdp, 'All', 'Share location')
  assert.equal(await clickButton(cdp, '10'), true)
  if (options.exactLocationFixture) {
    // Optional exact-precision scenario. The managed API 29 gate instead
    // exercises default Neighbourhood with a real mock network provider.
    assert.equal(await clickButton(cdp, 'Exact'), true)
    assert.equal(
      await cdp.evaluate(
        `Boolean([...document.querySelectorAll('.choice')].find((button) => button.textContent?.includes('Exact'))?.getAttribute('aria-pressed') === 'true')`,
      ),
      true,
    )
  }
  await waitFor(
    () =>
      cdp.evaluate(`([...document.querySelectorAll('button')].some(button =>
      button.textContent?.trim() === 'Create location link' && !button.disabled))`),
    'enabled Android Create location link action',
    30_000,
  )
  assert.equal(await clickButton(cdp, 'Create location link'), true)
  let shareUrl
  try {
    await waitFor(
      async () => {
        shareUrl = await cdp.evaluate(
          'document.querySelector("input[aria-label=\\"Share link\\"]")?.value',
        )
        return typeof shareUrl === 'string' && shareUrl.includes('#share=')
      },
      'the Android share link',
      30_000,
    )
  } catch (error) {
    await wait(1_000)
    const state = await cdp.evaluate(`(() => {
      const buttons = [...document.querySelectorAll('button')];
      const createButton = buttons.find((button) => button.textContent && button.textContent.includes('Create location link'));
      return {
        backgroundSelected: buttons
          .some((button) => button.textContent && button.textContent.includes('In background') && button.getAttribute('aria-pressed') === 'true'),
        shareDialogVisible: Boolean(document.querySelector('[aria-labelledby="share-title"]')),
        createButtonDisabled: Boolean(createButton && createButton.disabled),
        createButtonText: createButton ? createButton.textContent.trim() : '',
        status: document.querySelector('.toast') ? document.querySelector('.toast').textContent.trim() : '',
        connecting: document.body && document.body.innerText.includes('Connecting to the P2P network'),
        noReachablePeer: document.body && document.body.innerText.includes('No reachable P2P address'),
        createFailed: document.body?.innerText?.includes('Could not create the location link.') === true,
        permissionDenied: document.body && document.body.innerText.includes('Location permission denied'),
        backgroundStarting: document.body && document.body.innerText.includes('Starting private P2P sharing'),
      };
    })()`)
    const nativeSerialized = await cdp.evaluate(`(async () => {
      try {
        const invoke = window.__TAURI_INTERNALS__?.invoke;
        if (!invoke) return JSON.stringify({ error: 'bridge unavailable' });
        const status = await invoke('android_background_share_status');
        return JSON.stringify({
          state: status.state,
          peerStatus: status.peerStatus ?? '',
          shares: status.shares?.length ?? 0,
          message: status.message ?? '',
        });
      } catch (nativeError) {
        return JSON.stringify({ error: String(nativeError) });
      }
    })()`)
    const nativeState =
      typeof nativeSerialized === 'string'
        ? JSON.parse(nativeSerialized)
        : { error: 'invalid CDP value' }
    throw new Error(
      `Android share link unavailable. UI state: ${JSON.stringify(state)}; native state: ${JSON.stringify(nativeState)}; IPC markers: ${JSON.stringify(cdp.ipcTrace())}`,
      { cause: error },
    )
  }
  injectShareFlowLocation('-70.0001', '40.0001')
  await wait(1_000)
  adb(['shell', 'input', 'keyevent', 'KEYCODE_HOME'])
  console.log('[android-test] waiting for browser viewer')
  await waitFor(
    async () =>
      adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
        'LocationShareService',
      ),
    'the Android foreground location service',
  )

  const viewerContext = await browser.newContext({
    geolocation: { latitude: 40.0002, longitude: -70.0002 },
    permissions: ['geolocation'],
  })
  const viewer = await viewerContext.newPage()
  const locationDiagnostics = []
  viewer.on('console', (message) => {
    if (message.type() === 'error') locationDiagnostics.push(`browser-error: ${message.text()}`)
  })
  const invitation = new URL(shareUrl)
  await viewer.goto(`http://127.0.0.1:4173/${invitation.hash}`, {
    waitUntil: 'domcontentloaded',
    timeout: 90_000,
  })
  try {
    await startBrowserLocationPreview(viewer)
    const peers = await openBrowserPeerFilter(viewer, 'Following')
    // v0.1.5 waits for an authenticated viewer before starting the periodic
    // watch. API 29 requestSingleUpdate does not replay a pre-watch emulator
    // fix, so inject a new synthetic GPS fix only after admission.
    await waitFor(
      async () => (await readBackgroundTransportSummary(cdp)).viewerCount > 0,
      'the first authenticated viewer before injecting a synthetic location fix',
      30_000,
    )
    await wait(1_000)
    injectShareFlowLocation('-70.0011', '40.0011')
    await peers.locator('.peer-list__map-action:not(:disabled)').waitFor({ timeout: 30_000 })
  } catch (error) {
    const browserState = {
      p2pOnline: await viewer.getByText('P2P online').isVisible(),
      invitationVisible: await viewer.getByText('Someone shared a location with you').isVisible(),
      previewVisible: await viewer.getByRole('region', { name: 'Location preview' }).isVisible(),
      locationVisible: await viewer.locator('.peer-list__map-action:not(:disabled)').isVisible(),
    }
    const androidState = {
      p2pOnline: await androidTextIncludes(cdp, 'P2P online'),
      activeShare: await androidTextIncludes(cdp, '1 active share'),
      connectedViewer: await androidTextIncludes(cdp, '1 connected'),
    }
    throw new Error(
      `No location reached the browser. Address forms: ${JSON.stringify(await describeInvitationAddresses(viewer, shareUrl))}; Browser state: ${JSON.stringify(browserState)}; Android state: ${JSON.stringify(androidState)}; Native transport: ${JSON.stringify(await readBackgroundTransportSummary(cdp))}; Location diagnostics: ${JSON.stringify(locationDiagnostics)}`,
      { cause: error },
    )
  }
  await viewer.locator('.peer-list__map-action:not(:disabled)').first().click()
  await openBrowserPeerFilter(viewer, 'Following')
  const updatesBeforeBackgroundFix = await receivedUpdateCount(viewer)
  console.log('[android-test] checking screen-on background update')
  injectShareFlowLocation('-70.0021', '40.0021')
  const retryBackgroundFix = retryMockLocationFix('-70.0021', '40.0021')
  try {
    await waitFor(
      async () => {
        if ((await receivedUpdateCount(viewer)) > updatesBeforeBackgroundFix) return true
        retryBackgroundFix()
        return false
      },
      'a fresh location update while Android sharing is in the background',
      45_000,
    )
  } catch (error) {
    // Observe the emulator's provider BEFORE launching the Activity and changing the
    // injected fix again; a later dumpsys cannot prove the first fix was delivered.
    const backgroundLocationDump = adb(['shell', 'dumpsys', 'location'])
    let nativeJournalEvents = []
    try {
      const journal = adb([
        'shell',
        'run-as',
        packageName,
        'sh',
        '-c',
        'cat files/reliability-journal-v1/*.log',
      ])
      nativeJournalEvents = journal.split(/\r?\n/).flatMap((line) => {
        const match = line.match(
          /^\d+ (location\.fix|location\.policy\.fallback|service\.mode|service\.start\.failed|service\.stop)(?: |$)/,
        )
        return match ? [match[1]] : []
      })
    } catch {
      // An absent native test journal must not suppress the primary location failure.
    }
    const nativeJournalCounts = Object.fromEntries(
      [...new Set(nativeJournalEvents)].map((event) => [
        event,
        nativeJournalEvents.filter((entry) => entry === event).length,
      ]),
    )
    const updatesBeforeForegroundRetry = await receivedUpdateCount(viewer)
    adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
    await waitForNativeApp(cdp, 'Android app after background location retry')
    const transport = await readBackgroundTransportSummary(cdp)
    const policy = await readPolicyStatus(cdp)
    await wait(1_000)
    injectShareFlowLocation('-70.0031', '40.0031')
    await waitFor(
      async () => (await receivedUpdateCount(viewer)) > updatesBeforeForegroundRetry,
      'a fresh location update after reopening the Android app',
      10_000,
    ).catch(() => undefined)
    const foregroundRetryObserved =
      (await receivedUpdateCount(viewer)) > updatesBeforeForegroundRetry
    const postRetryTransport = await readBackgroundTransportSummary(cdp)
    const locationDump = adb(['shell', 'dumpsys', 'location'])
    const locationMode = adb(['shell', 'settings', 'get', 'secure', 'location_mode']).trim()
    const enabledProviders = adb([
      'shell',
      'settings',
      'get',
      'secure',
      'location_providers_allowed',
    ])
      .trim()
      .split(',')
    const locationEntries = locationDump
      .split(/\r?\n/)
      .filter((line) => line.includes(packageName)).length
    const packageState = adb(['shell', 'dumpsys', 'package', packageName])
    const permissionStatus = (permission) => {
      const line = packageState
        .split(/\r?\n/)
        .find((candidate) => candidate.includes(`${permission}:`))
      return line?.match(/granted=(true|false)/)?.[1] ?? 'unknown'
    }
    const locationAppOps = adb(['shell', 'cmd', 'appops', 'get', packageName])
      .split(/\r?\n/)
      .flatMap((line) => {
        const match = line.match(
          /(?:android:)?(fine_location|coarse_location|background_location):\s*(\w+)/i,
        )
        return match ? [`${match[1].toLowerCase()}:${match[2].toLowerCase()}`] : []
      })
    throw new Error(
      `Screen-on background location update failed: ${JSON.stringify({
        state: transport.state,
        locationStatus: transport.locationStatus,
        locationAgeMs: transport.locationAgeMs,
        viewerCount: transport.viewerCount,
        sessionEvents: transport.sessionEvents,
        connections: transport.connections,
        publishedAt: transport.publishedAt,
        runtimeMessagePresent: transport.runtimeMessagePresent,
        pauseReason: policy.pauseReason,
        pausedShares: policy.shares.filter(({ paused }) => paused !== null).length,
        sampling: policy.sampling,
        locationEntries,
        locationMode,
        gpsEnabled: enabledProviders.includes('gps'),
        networkLocationEnabled: enabledProviders.includes('network'),
        injectedFixObservedBeforeRetry:
          backgroundLocationDump.includes('40.0021') && backgroundLocationDump.includes('-70.0021'),
        nativeJournalCounts,
        finePermission: permissionStatus('android.permission.ACCESS_FINE_LOCATION'),
        backgroundPermission: permissionStatus('android.permission.ACCESS_BACKGROUND_LOCATION'),
        locationAppOps,
        updatesBeforeFix: updatesBeforeBackgroundFix,
        updatesAfterFix: await receivedUpdateCount(viewer),
        locationDiagnostics,
        browserFollowSummaries: (
          await viewer.locator('.peer-list article.peer-link-item').allTextContents()
        ).map((text) => ({
          lastLocation: text.match(/Last location:\s*([^·]+?)(?:\s*·|$)/)?.[1]?.trim() ?? '',
          updates: parseReceivedUpdateCount(text),
        })),
        foregroundRetryObserved,
        postRetryLocationStatus: postRetryTransport.locationStatus,
        postRetryLocationAgeMs: postRetryTransport.locationAgeMs,
      })}`,
      { cause: error },
    )
  }
  await waitFor(
    async () => (await readBackgroundTransportSummary(cdp)).confirmedViewerCount > 0,
    'an authenticated v3 location-delivery receipt from the browser viewer',
    30_000,
  )
  const updatesBeforeLock = await receivedUpdateCount(viewer)
  console.log('[android-test] checking locked-screen update')
  adb(['shell', 'input', 'keyevent', 'KEYCODE_SLEEP'])
  let lockedUpdateError
  try {
    injectShareFlowLocation('-70.0201', '40.0201')
    const retryLockedFix = retryMockLocationFix('-70.0201', '40.0201')
    await waitFor(
      async () => {
        if ((await receivedUpdateCount(viewer)) > updatesBeforeLock) return true
        retryLockedFix()
        return false
      },
      'a location update while the Android screen is locked',
      45_000,
    )
  } catch (error) {
    lockedUpdateError = error
  } finally {
    adb(['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP'])
    adb(['shell', 'input', 'keyevent', 'KEYCODE_MENU'])
  }
  if (lockedUpdateError) {
    const transport = await readBackgroundTransportSummary(cdp)
    const policy = await readPolicyStatus(cdp)
    throw new Error(
      `Locked-screen delivery failed: ${JSON.stringify({
        transport,
        capturedAt: policy.capturedAt,
        sequence: policy.sequence,
        pauseReason: policy.pauseReason,
        sampling: policy.sampling,
        updatesBeforeLock,
        updatesAfterLock: await receivedUpdateCount(viewer),
        idleState: adb(['shell', 'dumpsys', 'deviceidle']).match(/mState=(\w+)/)?.[1] ?? '',
      })}`,
      { cause: lockedUpdateError },
    )
  }
  console.log('[android-test] checking debugger after wake')
  await cdp.evaluate('document.readyState')
  const viewerPeers = viewer.locator('.peer-list')
  if (await viewerPeers.isVisible())
    await viewerPeers.getByRole('button', { name: 'Close' }).click()
  await viewer
    .getByRole('region', { name: 'Location preview' })
    .getByRole('button', { name: 'Add peer' })
    .click({ timeout: 30_000 })
  await createBrowserReturnShare(viewer)
  console.log('[android-test] checking return offer')
  adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
  try {
    await waitFor(
      () => androidTextIncludes(cdp, 'Allow share-back?'),
      'the private return offer in Android',
      30_000,
    )
  } catch (error) {
    const text = await cdp.evaluate('document.body.innerText')
    const status = await readBackgroundStatus(cdp)
    throw new Error(
      `return offer prompt missing: text=${JSON.stringify(String(text).slice(0, 1500))} pendingOffers=${status.returnOfferCount}`,
      { cause: error },
    )
  }
  assert.equal(await clickButton(cdp, 'Allow'), true)
  try {
    await waitFor(() => androidTextIncludes(cdp, 'Following 1'), 'Android return viewer', 75_000)
  } catch (error) {
    const ui = await cdp.evaluate(`(() => {
      const text = document.body.innerText;
      const errors = [
        'This return link was not created by the connected viewer.',
        'This return location link has ended.',
        'Already following this link.',
        'Protected storage is not configured; preview only.',
        'Could not accept this return link.',
      ];
      return {
        following: text.match(/Following (\\d+)/)?.[1] ?? null,
        // Visible app text only (no coordinates are rendered in the dock or cards).
        visibleText: text.slice(0, 800),
        allowPending: [...document.querySelectorAll('button')].some(button =>
          button.textContent?.includes('Allow') && !button.disabled),
        errors: errors.filter(error => text.includes(error)),
      };
    })()`)
    throw new Error(
      `Return acceptance failed: ${JSON.stringify({
        ui,
        source: await readBackgroundTransportSummary(cdp),
        pendingOffers: (await readBackgroundStatus(cdp)).returnOfferCount,
      })}`,
      { cause: error },
    )
  }
  const returnNotices = new Set()
  try {
    await waitFor(
      async () => {
        const notice = await cdp.evaluate(
          'document.querySelector(".toast")?.textContent?.trim() ?? ""',
        )
        if (notice) returnNotices.add(notice)
        return (await readBackgroundStatus(cdp)).returnOfferCount === 0
      },
      'the background source to finish accepting the return offer',
      30_000,
    )
  } catch (error) {
    const bestEffort = async (action) => {
      try {
        return await action()
      } catch (diagnosticError) {
        return { diagnosticError: String(diagnosticError) }
      }
    }
    const followingRows = await bestEffort(async () => {
      await selectNativePeerFilter(cdp, 'Following')
      await expandNativePeerRows(cdp)
      return cdp.evaluate(`
        [...document.querySelectorAll('.peer-list article.peer-link-item')]
          .map((row) => row.textContent?.trim() ?? '')
      `)
    })
    const viewerText = await bestEffort(() =>
      viewer
        .locator('body')
        .innerText()
        .then((text) => text.slice(0, 1_500)),
    )
    throw new Error(
      `Background return offer was not acknowledged: ${JSON.stringify({
        native: await bestEffort(() => readBackgroundStatus(cdp)),
        transport: await bestEffort(() => readBackgroundTransportSummary(cdp)),
        notices: [...returnNotices],
        followingRows,
        locationDiagnostics,
        viewerText,
      })}`,
      { cause: error },
    )
  }
  assert.equal(await androidTextIncludes(cdp, 'Someone shared a location with you'), false)
  assert.equal(await androidTextIncludes(cdp, 'Location link introduction'), false)
  await selectNativePeerFilter(cdp, 'Following')
  await waitFor(
    () =>
      cdp.evaluate(`document.querySelectorAll('.peer-list__map-action:not(:disabled)').length > 0`),
    'the return location',
    30_000,
  )
  assert.equal(await closeAndroidDialog(cdp), true)
  await verifyNativeAutomaticReturn(cdp, browser, shareUrl)
  await selectNativePeerFilter(cdp, 'Sharing')
  await waitFor(() => androidTextIncludes(cdp, '1 connected'), 'Android viewer presence', 30_000)
  if (options.skipProcessRestart) {
    await clickNativePeerAction(cdp, 'Sharing', 'Revoke link')
    await verifyBrowserRevocation(viewer, cdp)
    await viewerContext.close()
    return cdp
  }
  const restartCount = options.repeatedDualRoleRestarts ? 8 : 1
  for (let iteration = 1; iteration <= restartCount; iteration += 1) {
    const beforeRestart = await readAndroidRestartState(cdp)
    assert.equal(
      beforeRestart.native.activeShares,
      1,
      'native outgoing share must exist before restart',
    )
    if (options.repeatedDualRoleRestarts) {
      assert.equal(
        beforeRestart.protectedCounts.uiFollows,
        2,
        'both approved return locations must survive each restart',
      )
    }
    console.log(`[android-test] checking dual-role process restart ${iteration}/${restartCount}`)
    cdp = await restartAndroidApp(cdp, 'Sharing 1', beforeRestart)
    if (options.repeatedDualRoleRestarts) {
      await waitFor(
        () => androidTextIncludes(cdp, 'Following 2'),
        'both return locations to reappear after Android restart',
        30_000,
      )
    }
  }
  await selectNativePeerFilter(cdp, 'Sharing')
  try {
    await waitFor(
      () => androidTextIncludes(cdp, '1 connected'),
      'the viewer reconnecting after Android process restart',
      75_000,
    )
  } catch (error) {
    const state = {
      androidOnline: await androidTextIncludes(cdp, 'P2P online'),
      androidShare: await androidTextIncludes(cdp, 'Sharing 1'),
      androidNoViewer: await androidTextIncludes(cdp, '0 connected'),
      viewerOnline: await viewer.getByText('P2P online').isVisible(),
      serviceRunning: adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
        'LocationShareService',
      ),
    }
    throw new Error(`Android viewer reconnect failed: ${JSON.stringify(state)}`, { cause: error })
  }
  await clickNativePeerAction(cdp, 'Sharing', 'Revoke link')
  await verifyBrowserRevocation(viewer, cdp)
  await viewerContext.close()

  startWithSharedText(shareUrl)
  console.log('[android-test] checking shared-text intake')
  await waitFor(
    () => androidTextIncludes(cdp, 'Someone shared a location with you'),
    'the warm-start shared-text approval',
  )
  cdp.close()
  adb(['shell', 'am', 'force-stop', packageName])
  startWithSharedText(shareUrl)
  cdp = await connectCdp()
  await waitFor(
    () => androidTextIncludes(cdp, 'Someone shared a location with you'),
    'the cold-start shared-text approval',
  )
  return cdp
}

const projectLinkHandlers = () =>
  adb([
    'shell',
    'cmd',
    'package',
    'query-activities',
    '--brief',
    '-a',
    'android.intent.action.VIEW',
    '-c',
    'android.intent.category.BROWSABLE',
    '-d',
    'https://github.com/yeus/constellation',
  ])
    .split(/\r?\n/)
    .flatMap((line) => {
      const match = line.trim().match(/^([a-z][A-Za-z0-9_.]*)\//)
      return match ? [match[1]] : []
    })

const resumedActivityIncludes = (fragment) =>
  adb(['shell', 'dumpsys', 'activity', 'activities'])
    .split(/\r?\n/)
    .filter((line) => line.includes('ResumedActivity'))
    .some((line) => line.includes(fragment))

const runProjectLinksSmoke = async () => {
  let cdp
  const handlers = projectLinkHandlers()
  const disabled = []
  try {
    adb(['shell', 'pm', 'clear', packageName])
    grantIfSupported('android.permission.ACCESS_FINE_LOCATION')
    adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
    cdp = await connectCdp()
    await waitForNativeApp(cdp, 'Android project-link smoke startup')
    if (await androidTextIncludes(cdp, 'Got it'))
      assert.equal(await clickButton(cdp, 'Got it'), true)
    await dismissAndroidSettingsSheet(cdp)

    const rejected = await cdp.evaluate(`(async () => {
      try {
        await window.__TAURI_INTERNALS__.invoke('android_open_project_link', {
          target: 'https://evil.example/',
        });
        return 'accepted';
      } catch (error) {
        return String(error);
      }
    })()`)
    assert.equal(rejected, 'Unknown public destination.')
    assert.equal(resumedActivityIncludes(`${packageName}/`), true)
    assert.equal(await cdp.evaluate(`Boolean(document.querySelector('button.dock-peers'))`), true)

    if (handlers.length) {
      assert.equal(await openAndroidMenu(cdp), true)
      assert.equal(await clickButton(cdp, 'GitHub project'), true)
      await waitFor(
        () => handlers.some((handler) => resumedActivityIncludes(`${handler}/`)),
        'an external browser activity for the allowlisted project link',
        20_000,
      )
      for (const handler of handlers) adb(['shell', 'am', 'force-stop', handler])
      adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
      cdp.close()
      cdp = await connectCdp()
      await waitForNativeApp(cdp, 'Android app after the external browser')
    }

    for (const handler of handlers) {
      adb(['shell', 'pm', 'disable-user', '--user', '0', handler])
      disabled.push(handler)
    }
    if (handlers.length) {
      await waitFor(
        () =>
          adb([
            'shell',
            'cmd',
            'package',
            'resolve-activity',
            '--brief',
            '-a',
            'android.intent.action.VIEW',
            '-c',
            'android.intent.category.BROWSABLE',
            '-d',
            'https://github.com/yeus/constellation',
          ]).includes('No activity found'),
        'the browser VIEW handler to be unavailable',
        10_000,
      )
    }
    assert.equal(await openAndroidMenu(cdp), true)
    assert.equal(await clickButton(cdp, 'GitHub project'), true)
    await waitFor(
      () => androidTextIncludes(cdp, 'Could not open external browser.'),
      'the safe missing-browser failure notice',
    )
    assert.equal(resumedActivityIncludes(`${packageName}/`), true)
    assert.equal(await cdp.evaluate(`Boolean(document.querySelector('button.dock-peers'))`), true)
  } finally {
    for (const handler of disabled) {
      try {
        adb(['shell', 'pm', 'enable', '--user', '0', handler])
      } catch {
        // Best-effort restoration of the synthetic emulator's browser.
      }
    }
    cdp?.close()
    adb(['shell', 'am', 'force-stop', packageName])
  }
  console.log(
    'Android project links rejected arbitrary destinations, opened the allowlisted URL externally and failed safely without a browser.',
  )
}

const runStopNoticeSmoke = async () => {
  let cdp
  let server
  let relay
  let browser
  let viewerContext
  try {
    relay = await startLocalRelay()
    server = await startWebServer()
    adb(['reverse', 'tcp:9111', 'tcp:9111'])
    cdp = await setupNativeBackgroundSmoke()
    const share = await startDirectBackgroundShare(cdp, null, {
      name: 'Stop notice smoke',
      requireViewerApproval: false,
    })
    adb(['shell', 'input', 'keyevent', 'KEYCODE_HOME'])
    await waitFor(
      () =>
        adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
          'LocationShareService',
        ),
      'the Android foreground service for the stop-notice smoke',
    )

    browser = await chromium.launch({ env: browserProcessEnvironment(process.env) })
    viewerContext = await browser.newContext({
      geolocation: { latitude: 40.0002, longitude: -70.0002 },
      permissions: ['geolocation'],
    })
    const viewer = await viewerContext.newPage()
    await viewer.goto(`http://127.0.0.1:4173/${new URL(share.url).hash}`, {
      waitUntil: 'domcontentloaded',
      timeout: 90_000,
    })
    await startBrowserLocationPreview(viewer)
    await addBrowserPeer(viewer)
    await waitFor(
      async () => (await readBackgroundTransportSummary(cdp)).viewerCount === 1,
      'the browser viewer connection',
      45_000,
    )
    assert.deepEqual(await readStoppedViewers(cdp), [])
    assert.equal((await readBrowserStopState(viewer)).followedCount, 1)

    console.log('[android-test] checking an ordinary disconnect without a stop notice')
    adb(['shell', 'am', 'force-stop', packageName])
    const viewingPeers = await openBrowserPeerFilter(viewer, 'Following')
    await expect(viewingPeers).toContainText('Not connected', { timeout: 60_000 })
    await expect(viewingPeers).toContainText('No ended connections.')
    assert.equal((await readBrowserStopState(viewer)).pendingStopCount, 0)
    cdp = await restartAndroidApp(cdp)
    await waitFor(
      async () => (await readBackgroundTransportSummary(cdp)).viewerCount === 1,
      'the viewer reconnecting after the ordinary disconnect',
      75_000,
    )
    assert.deepEqual(await readStoppedViewers(cdp), [])

    console.log('[android-test] checking an explicit stop while the source is offline')
    adb(['shell', 'am', 'force-stop', packageName])
    const renewedPeers = await openBrowserPeerFilter(viewer, 'Following')
    const savedPeer = renewedPeers.locator('.peer-list__item').filter({ hasText: 'Saved' }).first()
    await savedPeer.evaluate((element) => {
      element.open = true
    })
    const connection = savedPeer.locator('.peer-list__section--connection')
    await connection.evaluate((element) => {
      element.open = true
    })
    await connection.getByRole('button', { name: 'Stop following' }).click()
    await waitFor(
      async () => (await readBrowserStopState(viewer)).pendingStopCount === 1,
      'the queued protected stop notice',
      15_000,
    )
    cdp = await restartAndroidApp(cdp)
    await viewer.reload()
    await waitFor(
      async () => {
        const records = await readStoppedViewers(cdp)
        return records.length === 1 && records[0].recordedAt > 0 && records[0].dismissed === false
      },
      'one durable stopped-following record on Android',
      90_000,
    )
    const [record] = await readStoppedViewers(cdp)
    await waitFor(
      async () => (await readBrowserStopState(viewer)).pendingStopCount === 0,
      'the acknowledged stop-notice queue',
      30_000,
    )

    console.log('[android-test] checking the stopped-following notice and dismissal')
    await openNativePeerList(cdp)
    await waitFor(
      () => androidTextIncludes(cdp, 'Stopped following'),
      'the stopped-following notice in the Android peer list',
    )
    const dismissed = await cdp.evaluate(`(() => {
      const item = [...document.querySelectorAll('.peer-history-item')]
        .find((entry) => entry.textContent?.includes('Stopped following'));
      const button = item?.querySelector('button');
      if (!button) return false;
      button.click();
      return true;
    })()`)
    assert.equal(dismissed, true)
    await waitFor(
      async () => (await readStoppedViewers(cdp))[0]?.dismissed === true,
      'the persisted stop-notice dismissal',
      30_000,
    )
    assert.equal(await androidTextIncludes(cdp, 'Stopped following'), false)
    const showEnded = await cdp.evaluate(`(() => {
      const input = document.querySelector('.peer-list__ended-toggle input');
      if (!input) return false;
      if (!input.checked) input.click();
      return true;
    })()`)
    assert.equal(showEnded, true)
    await waitFor(
      () => androidTextIncludes(cdp, 'Stopped following'),
      'the dismissed notice under Show ended',
    )

    console.log('[android-test] checking dismissal persistence across restart')
    cdp = await restartAndroidApp(cdp)
    const restored = await readStoppedViewers(cdp)
    assert.equal(restored.length, 1)
    assert.equal(restored[0].dismissed, true)
    assert.equal(restored[0].recordedAt, record.recordedAt)
    await openNativePeerList(cdp)
    assert.equal(await androidTextIncludes(cdp, 'Stopped following'), false)
  } finally {
    await browser?.close()
    cdp?.close()
    server?.kill('SIGTERM')
    relay?.kill('SIGTERM')
    if (relay) adb(['reverse', '--remove', 'tcp:9111'])
    adb(['shell', 'am', 'force-stop', packageName])
  }
  console.log(
    'Android delivered one durable stopped-following notice, ignored an ordinary disconnect and retained the dismissal.',
  )
}

// Receiver-side standby acceptance. Run against an isolated Android emulator with
// ANDROID_SERIAL set; the browser acts as an independently authenticated sender.
const runReceiverStandbySmoke = async (soakMinutes = null) => {
  let relay
  let server
  let browser
  let context
  let cdp
  try {
    adb(['shell', 'pm', 'clear', packageName])
    denyReceiverLocation(process.env.ANDROID_SERIAL)
    adb(['reverse', 'tcp:9111', 'tcp:9111'])
    grantIfSupported('android.permission.POST_NOTIFICATIONS')
    relay = await startLocalRelay()
    server = await startWebServer('preview')
    adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
    cdp = await connectCdp()
    await waitForNativeApp(cdp, 'the Android receiver')
    await configureAndroidReceiverOnly(cdp)
    browser = await chromium.launch({ env: browserProcessEnvironment(process.env) })
    context = await browser.newContext({
      geolocation: { latitude: 40.1111, longitude: -70.1111 },
      permissions: ['geolocation'],
    })
    const sender = await context.newPage()
    await sender.goto('http://127.0.0.1:4173/', { waitUntil: 'domcontentloaded' })
    const invitation = await createBrowserStarShare(sender, 'Standby E2E sender', {
      persistent: soakMinutes !== null,
    })
    assert.equal(await followOnAndroid(cdp, process.env.ANDROID_SERIAL, invitation, 1), true)
    await waitFor(
      async () =>
        (await cdp.evaluate(`
      window.__TAURI_INTERNALS__?.invoke('android_load_private_state')
        .then((stored) => JSON.parse(stored.state).followed.length)`)) === 1,
      'a durably saved incoming subscription',
      30_000,
    )

    assert.equal(await clickAriaButton(cdp, 'Open menu'), true)
    assert.equal(await clickButton(cdp, 'Settings'), true)
    await waitFor(
      () =>
        cdp.evaluate(`(() => {
          const checkbox = document.querySelector('[aria-label="Background following"] input[type="checkbox"]')
          return Boolean(checkbox && !checkbox.disabled)
        })()`),
      'enabled global background following switch',
      30_000,
    )
    assert.equal(
      await cdp.evaluate(`(() => {
      const checkbox = document.querySelector('[aria-label="Background following"] input[type="checkbox"]')
      if (!checkbox || checkbox.disabled) return false
      // Background following now defaults on. Preserve it rather than toggling it off.
      if (!checkbox.checked) checkbox.click()
      return checkbox.checked
    })()`),
      true,
    )
    const status = () =>
      cdp.evaluate(`window.__TAURI_INTERNALS__?.invoke('android_receiver_ownership')`)
    await waitFor(
      async () => {
        const owner = await status()
        return (
          owner?.owner === 'service' &&
          owner?.generation >= 1 &&
          owner?.status?.following?.some((entry) => entry.shareId)
        )
      },
      'one service-owned saved receiver with a native ownership generation',
      45_000,
    )
    if (process.argv.includes('--receiver-history-smoke')) {
      // Reproduce editing a received-message history preference while the
      // service owns the encrypted follow record. The edit must not leave
      // background following switched off.
      await cdp.evaluate(`
        document.querySelector('.settings-sheet button[aria-label="Close settings"]')?.click()
      `)
      await openNativePeerList(cdp)
      await expandNativePeerRows(cdp)
      assert.equal(
        await cdp.evaluate(`(() => {
          const section = document.querySelector('.peer-list__section--connection')
          if (!section) return false
          section.open = true
          const trigger = section.querySelector('button[aria-label^="View received messages from"]')
          if (!trigger) return false
          trigger.click()
          return true
        })()`),
        true,
        'open the received-message inspector for the saved peer',
      )
      await waitFor(
        () =>
          cdp.evaluate(
            `Boolean(document.querySelector('.peer-trace-dialog .peer-trace-optin input[type="checkbox"]'))`,
          ),
        'saved Android peer history recording control',
        30_000,
      )
      const previousGeneration = (await status()).generation
      assert.equal(
        await cdp.evaluate(`(() => {
          const box = document.querySelector('.peer-trace-dialog .peer-trace-optin input[type="checkbox"]')
          if (!box || box.checked || box.disabled) return false
          box.click()
          return true
        })()`),
        true,
        'enable received-message recording through the UI',
      )
      await waitFor(
        async () => {
          const updated = await status()
          return (
            updated.owner === 'service' &&
            updated.generation > previousGeneration &&
            updated.status?.following?.some((follow) => follow.traceEnabled === true)
          )
        },
        'background receiver automatically restored after enabling history',
        60_000,
      )
    }
    const generation = (await status()).generation
    assert.ok(generation > 0)
    const receivedBefore = (await status()).status?.received?.[0]?.observation?.capturedAt ?? 0
    adb(['shell', 'input', 'keyevent', 'KEYCODE_HOME'])
    adb(['shell', 'input', 'keyevent', 'KEYCODE_SLEEP'])
    try {
      await context.setGeolocation({ latitude: 40.1112, longitude: -70.1112 })
      adb(['shell', 'dumpsys', 'deviceidle', 'force-idle'])
      if (soakMinutes !== null) {
        console.log(
          '[android-soak] ' +
            JSON.stringify({
              event: 'started',
              minutes: soakMinutes,
              mode: 'receiver-forced-idle',
            }),
        )
        await waitContinuousStandby(soakMinutes)
      } else {
        await wait(5_000) // Receiving during Doze is best-effort, never required.
      }
    } finally {
      adb(['shell', 'dumpsys', 'deviceidle', 'unforce'])
      adb(['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP'])
      adb(['shell', 'input', 'keyevent', 'KEYCODE_MENU'])
    }
    await context.setGeolocation({ latitude: 40.1113, longitude: -70.1113 })
    await waitFor(
      async () => {
        const owner = await status()
        return (
          owner.owner === 'service' &&
          owner.generation === generation &&
          (soakMinutes !== null || process.argv.includes('--receiver-history-smoke')
            ? (owner.status?.received?.[0]?.observation?.capturedAt ?? 0) > receivedBefore
            : owner.status?.received?.length > 0)
        )
      },
      'a verified received location after screen-lock/Doze exit',
      90_000,
    )
    if (process.argv.includes('--receiver-history-smoke')) {
      const snapshot = (await status()).status
      const recorded = snapshot?.following?.find((follow) => follow.traceEnabled)
      assert.ok(recorded, 'receiver must retain the explicit recording choice')
      assert.ok(
        recorded.trace?.some((event) => event.type === 'location'),
        'validated positions received after opt-in must appear in native recorded history',
      )
      assert.ok(recorded.trace.length <= 288, 'history stays bounded')
      // Also verify the actual Android peer inspector, not only the JSON bridge.
      await openNativePeerList(cdp)
      await expandNativePeerRows(cdp)
      await cdp.evaluate(`(() => {
        if (document.querySelector('.peer-trace-dialog')) return
        const section = document.querySelector('.peer-list__section--connection')
        if (section) section.open = true
        section?.querySelector('button[aria-label^="View received messages from"]')?.click()
      })()`)
      await waitFor(
        () =>
          cdp.evaluate(`
          Boolean(document.querySelector('[aria-label="Received message history"] li'))
        `),
        'received-message history visible in the Android inspector',
        30_000,
      )
    }
    if (soakMinutes !== null) {
      console.log(
        '[android-soak] ' +
          JSON.stringify({
            event: 'passed',
            mode: 'receiver-forced-idle',
            generationPreserved: true,
            freshObservation: true,
          }),
      )
    }
    if (process.argv.includes('--receiver-process-restart')) {
      const previous = await status()
      const lastReceivedAt = previous.status?.received?.[0]?.observation?.capturedAt ?? 0
      const originalPid = adb(['shell', 'pidof', packageName]).trim()
      assert.match(originalPid, /^\d+$/, 'receiver must have a running app process')
      cdp.close()
      cdp = undefined
      adb(['shell', 'input', 'keyevent', 'KEYCODE_HOME'])
      // Simulate process eviction without force-stopping the app. Android's
      // synthetic "activity crash" command suppresses sticky-service restarts.
      adb(['shell', 'run-as', packageName, '/system/bin/kill', '-9', originalPid])
      await waitFor(
        () => {
          let pid = ''
          try {
            pid = adb(['shell', 'pidof', packageName]).trim()
          } catch {
            return false
          }
          return (
            pid !== '' &&
            pid !== originalPid &&
            adb(['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
              'LocationShareService',
            )
          )
        },
        'sticky receiver-only service recovery without opening the Activity',
        60_000,
      )
      adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
      cdp = await connectCdp()
      await waitForNativeApp(cdp, 'the Activity after receiver process recovery')
      await waitFor(
        async () => {
          const owner = await status()
          return (
            owner.owner === 'service' &&
            owner.generation === generation &&
            owner.status?.following?.length === 1
          )
        },
        'saved receiver identity and ownership after process eviction',
        60_000,
      )
      await context.setGeolocation({ latitude: 40.1114, longitude: -70.1114 })
      await waitFor(
        async () =>
          ((await status()).status?.received?.[0]?.observation?.capturedAt ?? 0) > lastReceivedAt,
        'new location delivery after receiver process recreation',
        90_000,
      )
    }
    adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
    await waitForNativeApp(cdp, 'the foreground Activity after standby')
    const ownerAfter = await status()
    assert.equal(ownerAfter.owner, 'service')
    assert.equal(ownerAfter.generation, generation)

    // The notification opens the Activity's sharing Settings; it never changes
    // following state by itself. Use its visible checkbox to stop following.
    assert.equal(
      sharingNotificationPresent(),
      true,
      'receiver must publish an ongoing notification',
    )
    if (
      process.argv.includes('--notification-settings-ui') ||
      process.argv.includes('--notification-stop-ui')
    ) {
      await clickNotificationAction(
        'Open sharing settings',
        'Constellation is following saved peers',
      )
      adb(['shell', 'cmd', 'statusbar', 'collapse'])
      await waitFor(
        () =>
          cdp.evaluate(`
          Boolean(document.querySelector('.settings-sheet') &&
            document.querySelector('[aria-label="Background following"] input:checked'))
        `),
        'sharing Settings opened via notification with background following enabled',
        30_000,
      )
      await cdp.evaluate(`
        document.querySelector('[aria-label="Background following"] input:checked')?.click()
      `)
    } else {
      await cdp.evaluate(`window.__TAURI_INTERNALS__?.invoke(
        'android_stop_background_receiver', { generation: ${generation} }
      )`)
    }
    await waitFor(
      async () => (await status()).owner === 'activity',
      'native receiver stop ownership release',
      30_000,
    )
    await waitFor(
      () =>
        cdp.evaluate(`
      Boolean(document.body?.innerText?.includes('Following 1'))
    `),
      'foreground viewer restoration after native Stop',
      30_000,
    )
    if (process.argv.includes('--receiver-history-smoke')) {
      const stored = await cdp.evaluate(`
        window.__TAURI_INTERNALS__?.invoke('android_load_private_state').then(
          ({ state }) => JSON.parse(state).followed.map(
            ({ traceEnabled, trace }) => ({ traceEnabled, count: trace?.length ?? 0 })
          )
        )
      `)
      assert.ok(
        stored.some((entry) => entry.traceEnabled && entry.count > 0),
        'opted-in Android history remains encrypted and durable through ownership return',
      )
    }
  } finally {
    cdp?.close()
    await context?.close()
    await browser?.close()
    if (server) await stopChild(server)
    if (relay) await stopChild(relay)
    try {
      adb(['reverse', '--remove', 'tcp:9111'])
    } catch {
      // Best-effort cleanup; the emulator may already have dropped the reverse.
    }
    adb(['shell', 'am', 'force-stop', packageName])
  }
}

// This host-side timer neither queries nor wakes an idle Android emulator.
const waitContinuousStandby = async (minutes) => {
  const startedAt = performance.now()
  const deadline = startedAt + minutes * 60_000
  while (true) {
    const remaining = deadline - performance.now()
    if (remaining <= 0) break
    await wait(Math.max(1, Math.min(5 * 60_000, remaining)))
    if (performance.now() < deadline) {
      console.log(
        '[android-soak] ' +
          JSON.stringify({
            event: 'host-heartbeat',
            elapsedMinutes: Math.round(((performance.now() - startedAt) / 60_000) * 10) / 10,
          }),
      )
    }
  }
  const elapsedMinutes = (performance.now() - startedAt) / 60_000
  assert.ok(elapsedMinutes >= minutes, 'soak must cover the configured duration')
  return elapsedMinutes
}

// Keep both devices screen-off and in forced Doze continuously; the host only
// emits redacted heartbeat markers, without querying or waking either device.
// Delivery *during* forced Doze is deliberately not an acceptance requirement.
// After the interval, one fresh synthetic fix must produce a new authenticated
// receipt and the original receiver ownership generation must still be valid.
const runTwoAndroidContinuousStandbySoak = async ({
  sourceSerial,
  receiverSerial,
  source,
  receiverStatus,
  generation,
  minutes,
}) => {
  const before = await receiverStatus()
  const previousReceivedAt = before.status?.received?.[0]?.observation?.capturedAt ?? 0
  const transportBefore = await readBackgroundTransportSummary(source)
  const shareState = await readBackgroundStatus(source)
  assert.equal(shareState.shares.length, 1)
  assert.equal(shareState.shares[0].expiresAt, null, 'overnight test link must not expire')
  assert.equal(before.owner, 'service')
  assert.equal(before.generation, generation)
  assert.ok(transportBefore.latestConfirmedAt > 0)

  const serials = [sourceSerial, receiverSerial]
  let elapsedMinutes = 0
  try {
    for (const serial of serials) {
      adbFor(serial, ['shell', 'input', 'keyevent', 'KEYCODE_HOME'])
      adbFor(serial, ['shell', 'input', 'keyevent', 'KEYCODE_SLEEP'])
      adbFor(serial, ['shell', 'dumpsys', 'deviceidle', 'force-idle'])
    }
    console.log(
      '[android-soak] ' +
        JSON.stringify({
          event: 'started',
          minutes,
          mode: 'continuous-forced-idle',
        }),
    )
    elapsedMinutes = await waitContinuousStandby(minutes)
  } finally {
    for (const serial of serials) {
      try {
        adbFor(serial, ['shell', 'dumpsys', 'deviceidle', 'unforce'])
        adbFor(serial, ['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP'])
        adbFor(serial, ['shell', 'input', 'keyevent', 'KEYCODE_MENU'])
      } catch {
        // Outer test teardown handles a disconnected emulator.
      }
    }
  }
  injectTwoAndroidFix(sourceSerial, '-70.0231', '40.0231')
  await waitFor(
    async () => {
      const status = await receiverStatus()
      return (
        status.owner === 'service' &&
        status.generation === generation &&
        status.status?.following?.length === 1 &&
        (status.status?.received?.[0]?.observation?.capturedAt ?? 0) > previousReceivedAt
      )
    },
    'fresh Android receiver observation after continuous standby',
    120_000,
  )
  await waitFor(
    async () => {
      const transport = await readBackgroundTransportSummary(source)
      return (
        transport.viewerCount === 1 &&
        transport.latestConfirmedAt > transportBefore.latestConfirmedAt
      )
    },
    'new authenticated delivery receipt after continuous standby',
    120_000,
  )
  console.log(
    '[android-soak] ' +
      JSON.stringify({
        event: 'passed',
        elapsedMinutes: Math.round(elapsedMinutes * 10) / 10,
        ownerPreserved: true,
        freshObservation: true,
        freshAuthenticatedReceipt: true,
      }),
  )
}

// Two independent Android app processes: A sends, B receives without obtaining
// local-location permission. Verify the v3 receipt originates from B.
const approveNativeComparison = async (source, receiver) => {
  const approval = '[aria-label="Viewer access request"]'
  const preview = '[aria-label="Location preview"]'
  await waitFor(
    () =>
      receiver.evaluate(
        `document.querySelector('${preview}')?.textContent?.includes('Waiting for sender approval') === true`,
      ),
    'Android viewer waiting for explicit approval',
    60_000,
  )
  const letters = (cdp, selector) =>
    cdp.evaluate(
      `document.querySelector('${selector} .device-comparison-letters')?.textContent?.trim() ?? ''`,
    )
  await waitFor(
    async () => /^[A-Z]{4}$/.test(await letters(receiver, preview)),
    'fresh Android viewer comparison',
    30_000,
  )
  await waitFor(
    async () => {
      const sender = await letters(source, approval)
      const viewer = await letters(receiver, preview)
      return /^[A-Z]{4}$/.test(sender) && sender === viewer
    },
    'matching authenticated four-letter codes on both Android devices',
    30_000,
  )
  const pending = await readBackgroundTransportSummary(source)
  assert.equal(pending.viewerCount, 0, 'no admitted native viewer before explicit approval')
  assert.equal(pending.confirmedViewerCount, 0, 'no authenticated location receipt before approval')
  assert.equal(
    await receiver.evaluate(
      `![...document.querySelectorAll('${preview} button')].some((button) => button.textContent?.trim() === 'Add peer')`,
    ),
    true,
    'viewer cannot save an unapproved share',
  )
  await waitFor(
    () =>
      source.evaluate(
        `[...document.querySelectorAll('${approval} button')].some((button) => button.textContent?.trim() === 'Approve this device' && !button.disabled)`,
      ),
    'enabled native approval after matching comparison',
    10_000,
  )
  assert.equal(await tapAndroidButton(source, 'Approve this device'), true)
}

const runTwoAndroidReceiverStandbySmoke = async (
  sourceSerial,
  receiverSerial,
  dualRole = false,
  soakMinutes = null,
) => {
  let relay
  let source
  let receiver
  let phase = 'initialization'
  const markPhase = (value) => {
    phase = value
    console.log(`[android-acceptance] phase=${value}`)
  }
  const powerRecovery = process.argv.includes('--power-recovery-matrix')
  const comparisonOnly = process.argv.includes('--single-viewer-comparison-smoke')
  const powerEvents = (serial) => {
    const today = new Date().toISOString().slice(0, 10)
    return parsePowerJournal(
      adbFor(serial, [
        'shell',
        'run-as',
        packageName,
        'cat',
        `files/reliability-journal-v1/${today}.log`,
      ]),
    )
  }
  const applyPower = (serial, commands) => {
    for (const args of commands) adbFor(serial, ['shell', ...args])
  }
  try {
    markPhase('relay-and-permissions')
    relay = await startLocalRelay()
    for (const serial of [sourceSerial, receiverSerial]) {
      adbFor(serial, ['shell', 'pm', 'clear', packageName])
      adbFor(serial, ['reverse', 'tcp:9111', 'tcp:9111'])
      adbFor(serial, ['shell', 'pm', 'grant', packageName, 'android.permission.POST_NOTIFICATIONS'])
    }
    if (!dualRole) denyReceiverLocation(receiverSerial)
    for (const permission of ['ACCESS_FINE_LOCATION', 'ACCESS_BACKGROUND_LOCATION']) {
      adbFor(sourceSerial, [
        'shell',
        'pm',
        'grant',
        packageName,
        `android.permission.${permission}`,
      ])
      if (dualRole) {
        adbFor(receiverSerial, [
          'shell',
          'pm',
          'grant',
          packageName,
          `android.permission.${permission}`,
        ])
      }
    }
    injectTwoAndroidFix(sourceSerial, '-70.0001', '40.0001')
    if (dualRole) injectTwoAndroidFix(receiverSerial, '-70.1001', '40.1001')
    for (const serial of [sourceSerial, receiverSerial]) {
      adbFor(serial, ['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP'])
      adbFor(serial, ['shell', 'input', 'keyevent', 'KEYCODE_MENU'])
      adbFor(serial, ['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
    }
    markPhase('source-debugger')
    source = await connectCdp(sourceSerial, 9222)
    markPhase('receiver-debugger')
    receiver = await connectCdp(receiverSerial, 9223)
    markPhase('source-ui-ready')
    await waitForNativeApp(source, 'Android source')
    markPhase('receiver-ui-ready')
    await waitForNativeApp(receiver, 'Android receiver')
    markPhase('source-share-creation')
    const sourceLink = await createAndroidShare(source, 'Sender A', {
      persistent: soakMinutes !== null,
      capacity: comparisonOnly ? 1 : 10,
    })
    if (dualRole) {
      await createAndroidShare(receiver, 'Receiver outgoing source', {
        persistent: soakMinutes !== null,
      })
      await waitFor(
        async () => (await readBackgroundTransportSummary(receiver)).activeShares === 1,
        'independent outgoing share on the receiving device',
        45_000,
      )
    } else {
      await configureAndroidReceiverOnly(receiver)
    }
    markPhase('receiver-follow')
    assert.equal(
      await followOnAndroid(
        receiver,
        receiverSerial,
        sourceLink,
        1,
        'shared-text',
        true,
        comparisonOnly
          ? {
              beforeConsent: async () => {
                assert.equal(
                  await source.evaluate(
                    `Boolean(document.querySelector('[aria-label="Viewer access request"]'))`,
                  ),
                  false,
                  'no source request before viewer consent',
                )
                assert.equal(
                  await receiver.evaluate(
                    `Boolean(document.querySelector('[aria-label="Location preview"]'))`,
                  ),
                  false,
                  'no location preview before consent',
                )
              },
              afterConsent: async () => {
                markPhase('single-viewer-comparison')
                await approveNativeComparison(source, receiver)
              },
            }
          : {},
      ),
      true,
    )

    const receiverStatus = () =>
      receiver.evaluate(`window.__TAURI_INTERNALS__?.invoke('android_receiver_ownership')`)
    markPhase('receiver-background-settings')
    assert.equal(await clickAriaButton(receiver, 'Open menu'), true)
    assert.equal(await clickButton(receiver, 'Settings'), true)
    await waitFor(
      () =>
        receiver.evaluate(`(() => {
          const checkbox = document.querySelector('[aria-label="Background following"] input[type="checkbox"]')
          return Boolean(checkbox && !checkbox.disabled)
        })()`),
      'enabled Android background-following setting',
      30_000,
    )
    const followingEnabled = await receiver.evaluate(`(() => {
      const checkbox = document.querySelector('[aria-label="Background following"] input[type="checkbox"]')
      if (!checkbox || checkbox.disabled) return false
      if (!checkbox.checked) checkbox.click()
      return checkbox.checked
    })()`)
    if (!followingEnabled) {
      const details = await receiver.evaluate(`(() => {
        const checkbox = document.querySelector('[aria-label="Background following"] input[type="checkbox"]')
        return {
          settingsVisible: Boolean(document.querySelector('.settings-sheet')),
          controlPresent: Boolean(checkbox),
          disabled: checkbox?.disabled ?? null,
          checked: checkbox?.checked ?? null,
        }
      })()`)
      throw new Error(`Background-following control not enabled: ${JSON.stringify(details)}`)
    }
    await waitFor(
      async () => {
        const status = await receiverStatus()
        return status?.owner === 'service' && status?.status?.following?.length === 1
      },
      'service-owned Android-to-Android receiver',
      45_000,
    )
    const readProtectedCounts = () =>
      receiver.evaluate(`(async () => {
        const record = await window.__TAURI_INTERNALS__.invoke('android_load_private_state')
        const state = JSON.parse(record.state)
        return {
          uiShares: state.shares.length,
          followed: state.followed.length,
          paused: state.paused === true,
        }
      })()`)
    if (dualRole) {
      // Background outgoing links live in the native source store; the
      // Activity migrates them out of its private UI state at startup.
      assert.deepEqual(await readProtectedCounts(), {
        uiShares: 0,
        followed: 1,
        paused: false,
      })
      assert.equal((await readBackgroundTransportSummary(receiver)).activeShares, 1)

      // A stale Activity snapshot may still contain an old followed list.
      // The native fence must keep the receiver's authoritative saved follows
      // and unchanged identity, without pausing an actively sharing source.
      // The pause flag belongs to the live sharing API; manufacturing a pause
      // by writing encrypted storage would contradict its running state.
      const edited = await receiver.evaluate(`(async () => {
        const invoke = window.__TAURI_INTERNALS__.invoke
        const record = await invoke('android_load_private_state')
        const state = JSON.parse(record.state)
        state.followed = []
        await invoke('android_save_private_state', { state: JSON.stringify(state) })
        const persisted = JSON.parse((await invoke('android_load_private_state')).state)
        return {
          uiShares: persisted.shares.length,
          followed: persisted.followed.length,
          paused: persisted.paused === true,
        }
      })()`)
      assert.deepEqual(edited, { uiShares: 0, followed: 1, paused: false })
      assert.equal(
        (await readBackgroundTransportSummary(receiver)).activeShares,
        1,
        'background outgoing share must survive a concurrent Activity write',
      )
    }
    const generation = (await receiverStatus()).generation
    markPhase('initial-authenticated-ack')
    try {
      await waitFor(
        async () => (await readBackgroundTransportSummary(source)).confirmedViewerCount > 0,
        'acknowledged location from Android receiver to Android sender',
        60_000,
      )
    } catch (error) {
      const sender = await readBackgroundTransportSummary(source).catch(() => undefined)
      const viewer = await receiverStatus().catch(() => undefined)
      throw new Error(
        `Initial Android-to-Android authenticated ACK missing before any power emulation: ${JSON.stringify(
          {
            activeShares: sender?.activeShares ?? null,
            viewerCount: sender?.viewerCount ?? null,
            confirmedViewerCount: sender?.confirmedViewerCount ?? null,
            deliveryStates: sender?.deliveryStates ?? null,
            sourceState: sender?.state ?? null,
            sourcePeerStatus: sender?.peerStatus ?? null,
            sourceLocationAgeMs: sender?.locationAgeMs ?? null,
            sourceSessionEvents: sender?.sessionEvents ?? [],
            sourceConnections: sender?.connections ?? [],
            receiverOwner: viewer?.owner ?? null,
            receiverFollows: viewer?.status?.following?.length ?? null,
            receiverFixes: viewer?.status?.received?.length ?? null,
          },
        )}`,
        { cause: error },
      )
    }
    const initialConfirmedAt = (await readBackgroundTransportSummary(source)).latestConfirmedAt
    assert.ok(initialConfirmedAt > 0, 'initial Android-to-Android confirmation has a timestamp')
    if (comparisonOnly) return
    if (process.argv.includes('--location-toggle-recovery')) {
      markPhase('system-location-disabled')
      adbFor(sourceSerial, ['shell', 'cmd', 'location', 'set-location-enabled', 'false'])
      try {
        await waitFor(
          async () =>
            (await source.evaluate(`window.__TAURI_INTERNALS__?.invoke('android_sharing_setup')`))
              ?.permissions?.servicesEnabled === false,
          'system location disabled',
        )
        await new Promise((resolve) => setTimeout(resolve, 120_000))
      } finally {
        adbFor(sourceSerial, ['shell', 'cmd', 'location', 'set-location-enabled', 'true'])
      }
      markPhase('system-location-reenabled')
      const restoredAt = Date.now()
      injectTwoAndroidFix(sourceSerial, '-70.0241', '40.0241')
      await waitFor(
        async () =>
          (await receiverStatus()).status?.received?.[0]?.observation?.capturedAt >= restoredAt,
        'fresh authenticated location after system location re-enabled',
        180_000,
      )
      await waitFor(
        async () => (await readBackgroundTransportSummary(source)).latestConfirmedAt >= restoredAt,
        'fresh authenticated receipt after system location re-enabled',
        90_000,
      )
      return
    }
    if (dualRole && process.argv.includes('--dual-role-process-restart')) {
      // A receiver-only and source-only restart do not reproduce a device that
      // was simultaneously publishing and following when Android killed it.
      const beforeReceive =
        (await receiverStatus()).status?.received?.[0]?.observation?.capturedAt ?? 0
      const originalPid = adbFor(receiverSerial, ['shell', 'pidof', packageName]).trim()
      assert.match(originalPid, /^\d+$/)
      receiver.close()
      receiver = undefined
      adbFor(receiverSerial, ['shell', 'input', 'keyevent', 'KEYCODE_HOME'])
      adbFor(receiverSerial, [
        'shell',
        'run-as',
        packageName,
        '/system/bin/kill',
        '-9',
        originalPid,
      ])
      let restartedPid = ''
      await waitFor(
        () => {
          try {
            restartedPid = adbFor(receiverSerial, ['shell', 'pidof', packageName]).trim()
          } catch {
            // The process must temporarily be absent after SIGKILL.
            return false
          }
          return (
            restartedPid !== originalPid &&
            /^\d+$/.test(restartedPid) &&
            adbFor(receiverSerial, [
              'shell',
              'dumpsys',
              'activity',
              'services',
              packageName,
            ]).includes('LocationShareService')
          )
        },
        'dual-role START_STICKY process restart',
        60_000,
      )
      // Catch a service that briefly reappears but calls stopSelf before its
      // protected runtime is ready, as in the real-device overnight journal.
      await wait(20_000)
      assert.equal(
        adbFor(receiverSerial, ['shell', 'pidof', packageName]).trim(),
        restartedPid,
        'dual-role process must stay alive after sticky restart',
      )
      assert.equal(
        adbFor(receiverSerial, ['shell', 'dumpsys', 'activity', 'services', packageName]).includes(
          'LocationShareService',
        ),
        true,
        'dual-role service must still be started without opening the Activity',
      )
      adbFor(receiverSerial, ['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
      receiver = await connectCdp(receiverSerial, 9223)
      await waitForNativeApp(receiver, 'dual-role Activity after sticky restart')
      try {
        await waitFor(
          async () => {
            const state = await receiverStatus()
            return (
              state.owner === 'service' &&
              state.generation === generation &&
              state.status?.following?.length === 1 &&
              (await readBackgroundTransportSummary(receiver)).activeShares === 1
            )
          },
          'durable outgoing share and incoming follow after dual-role process death',
          40_000,
        )
      } catch (error) {
        const state = await receiverStatus().catch(() => undefined)
        const transport = await readBackgroundTransportSummary(receiver).catch(() => undefined)
        const setup = await receiver
          .evaluate(`window.__TAURI_INTERNALS__?.invoke('android_sharing_setup')`)
          .catch(() => undefined)
        const lifecycle = (() => {
          try {
            const day = new Date().toISOString().slice(0, 10)
            return adbFor(receiverSerial, [
              'shell',
              'run-as',
              packageName,
              'tail',
              '-n',
              '140',
              `files/reliability-journal-v1/${day}.log`,
            ])
              .split(/\r?\n/)
              .filter((line) =>
                / (?:follow\.restore\.|service\.restart\.policy|service\.runtime\.ready|service\.start\.failed|service\.stop)/.test(
                  line,
                ),
              )
              .slice(-18)
              .map((line) => line.replace(/^\d{13} /, ''))
          } catch {
            return []
          }
        })()
        throw new Error(
          `Dual-role restored state: ${JSON.stringify({
            owner: state?.owner,
            generationPreserved: state?.generation === generation,
            follows: state?.status?.following?.length ?? null,
            receiverStatusPresent: Boolean(state?.status),
            activeShares: transport?.activeShares ?? null,
            sharingState: transport?.state ?? null,
            backgroundFollowing: setup?.backgroundFollowing ?? null,
            backgroundPermission: setup?.permissions?.background ?? null,
            notificationsAllowed: setup?.permissions?.notifications ?? null,
            lifecycle,
          })}`,
          { cause: error },
        )
      }
      injectTwoAndroidFix(sourceSerial, '-70.0251', '40.0251')
      await waitFor(
        async () =>
          ((await receiverStatus()).status?.received?.[0]?.observation?.capturedAt ?? 0) >
          beforeReceive,
        'new authenticated received location after dual-role restart',
        90_000,
      )
      if (dualRole && process.argv.includes('--dual-role-restart-only')) {
        // Focused repeatable restart regression; omit unrelated Doze scenarios.
        return
      }
    }
    if (soakMinutes !== null) {
      // Focused uninterrupted soak: do not also run the two short Doze
      // scenarios, which would add unrelated failure modes before the soak.
      await runTwoAndroidContinuousStandbySoak({
        sourceSerial,
        receiverSerial,
        source,
        receiverStatus,
        generation,
        minutes: soakMinutes,
      })
      await receiver.evaluate(`window.__TAURI_INTERNALS__?.invoke(
        'android_stop_background_receiver', { generation: ${generation} }
      )`)
      await waitFor(
        async () => (await receiverStatus()).owner === 'activity',
        'receiver handoff after continuous standby',
        30_000,
      )
      return
    }
    markPhase('receiver-power-and-doze')
    const before = (await receiverStatus()).status.received[0]?.observation?.capturedAt ?? 0
    adbFor(receiverSerial, ['shell', 'input', 'keyevent', 'KEYCODE_HOME'])
    try {
      if (powerRecovery) {
        // Test the receiving phone at critical battery while Android forces Doze.
        applyPower(receiverSerial, [
          ['dumpsys', 'battery', 'unplug'],
          ['dumpsys', 'battery', 'set', 'status', '3'],
          ['dumpsys', 'battery', 'set', 'level', '5'],
          ['cmd', 'power', 'set-mode', '1'],
        ])
        await waitFor(
          () =>
            powerEvents(receiverSerial).some(
              ({ details }) => details.includes('cause=battery-saver') && details.includes('pct=5'),
            ),
          'receiving Android native critical-battery/Battery Saver diagnostic',
          20_000,
        )
      }
      adbFor(receiverSerial, ['shell', 'input', 'keyevent', 'KEYCODE_SLEEP'])
      adbFor(receiverSerial, ['shell', 'dumpsys', 'deviceidle', 'force-idle'])
      injectTwoAndroidFix(sourceSerial, '-70.0051', '40.0051')
      await wait(5_000)
    } finally {
      adbFor(receiverSerial, ['shell', 'dumpsys', 'deviceidle', 'unforce'])
      adbFor(receiverSerial, ['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP'])
      adbFor(receiverSerial, ['shell', 'input', 'keyevent', 'KEYCODE_MENU'])
      if (powerRecovery) {
        applyPower(receiverSerial, [
          ['cmd', 'power', 'set-mode', '0'],
          ['dumpsys', 'battery', 'reset'],
        ])
      }
    }
    injectTwoAndroidFix(sourceSerial, '-70.0081', '40.0081')
    await waitFor(
      async () => {
        const status = await receiverStatus()
        return (
          status.owner === 'service' &&
          status.generation === generation &&
          (status.status?.received?.[0]?.observation?.capturedAt ?? 0) > before
        )
      },
      'fresh Android-to-Android observation after Doze exit',
      90_000,
    )
    await waitFor(
      async () =>
        (await readBackgroundTransportSummary(source)).latestConfirmedAt > initialConfirmedAt,
      'fresh authenticated receipt after receiver Doze recovery',
      90_000,
    )
    assert.equal(
      (await readBackgroundTransportSummary(source)).viewerCount,
      1,
      'exactly one authenticated viewer after Android receiver recovery',
    )
    markPhase('sender-power-and-doze')
    // The sender is an independently backgrounded Android runtime. A fresh
    // observation and receipt must arrive after its own Doze exit.
    const beforeSenderSleep =
      (await receiverStatus()).status.received[0]?.observation?.capturedAt ?? 0
    const beforeSenderConfirmation = (await readBackgroundTransportSummary(source))
      .latestConfirmedAt
    adbFor(sourceSerial, ['shell', 'input', 'keyevent', 'KEYCODE_HOME'])
    try {
      if (powerRecovery) {
        // Independently throttle the sender; require an authenticated ACK after exit.
        applyPower(sourceSerial, [
          ['dumpsys', 'battery', 'unplug'],
          ['dumpsys', 'battery', 'set', 'status', '3'],
          ['cmd', 'netpolicy', 'set', 'restrict-background', 'true'],
        ])
        await waitFor(
          () =>
            powerEvents(sourceSerial).some(
              ({ details }) =>
                details.includes('cause=data-saver') && /data=(enabled|exempt)/.test(details),
            ),
          'sending Android native Data Saver diagnostic',
          20_000,
        )
      }
      adbFor(sourceSerial, ['shell', 'input', 'keyevent', 'KEYCODE_SLEEP'])
      adbFor(sourceSerial, ['shell', 'dumpsys', 'deviceidle', 'force-idle'])
      injectTwoAndroidFix(sourceSerial, '-70.0111', '40.0111')
      await wait(5_000) // No promise of delivery while Android suspends networking.
    } finally {
      adbFor(sourceSerial, ['shell', 'dumpsys', 'deviceidle', 'unforce'])
      adbFor(sourceSerial, ['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP'])
      adbFor(sourceSerial, ['shell', 'input', 'keyevent', 'KEYCODE_MENU'])
      if (powerRecovery) {
        applyPower(sourceSerial, [
          ['cmd', 'netpolicy', 'set', 'restrict-background', 'false'],
          ['dumpsys', 'battery', 'reset'],
        ])
      }
    }
    injectTwoAndroidFix(sourceSerial, '-70.0141', '40.0141')
    try {
      await waitFor(
        async () => {
          const status = await receiverStatus()
          return (
            status.owner === 'service' &&
            status.generation === generation &&
            (status.status?.received?.[0]?.observation?.capturedAt ?? 0) > beforeSenderSleep
          )
        },
        'fresh Android-to-Android location after sender Doze exit',
        90_000,
      )
    } catch (error) {
      const nativeJournal = adbFor(sourceSerial, [
        'shell',
        'run-as',
        packageName,
        'cat',
        `files/reliability-journal-v1/${new Date().toISOString().slice(0, 10)}.log`,
      ]).split(/\r?\n/)
      const sourceEvents = nativeJournal
        .flatMap((line) => {
          const match = line.match(
            /^\d+ (location\.(?:fix|refresh(?:\.(?:empty|timeout))?|watch\.(?:timeout|registered))|service\.(?:network|power\.changed)|transport\.reconnect\.attempt)(?: (.*))?$/,
          )
          if (!match) return []
          const provider = /(?:preferred|provider)=(gps|network)/.exec(match[2] ?? '')?.[1]
          return [provider ? `${match[1]}:${provider}` : match[1]]
        })
        .slice(-35)
      const sender = await readBackgroundTransportSummary(source).catch(() => undefined)
      const recipient = await receiverStatus().catch(() => undefined)
      console.error(
        '[android-acceptance] sender-Doze diagnostics: ' +
          JSON.stringify({
            sourceEvents,
            sourceState: sender?.state,
            sourceLocationStatus: sender?.locationStatus,
            sourceLocationAgeMs: sender?.locationAgeMs,
            sourceLastConfirmedAgeMs: sender?.deliveryStates?.[0]?.lastConfirmedAgeMs,
            sourcePending: sender?.deliveryStates?.[0]?.pending,
            sourceViewerCount: sender?.viewerCount,
            sourceSessionEvents: sender?.sessionEvents,
            receiverOwner: recipient?.owner,
            receiverConnected: recipient?.status?.following?.[0]?.connected,
            receiverReceived: recipient?.status?.received?.length,
          }),
      )
      throw error
    }
    await waitFor(
      async () =>
        (await readBackgroundTransportSummary(source)).latestConfirmedAt > beforeSenderConfirmation,
      'new authenticated viewer receipt after sender Doze exit',
      90_000,
    )
    if (powerRecovery) {
      console.log(
        '[android-power] two independent Android peers recovered authenticated observations and delivery receipts after battery/network restrictions with Doze',
      )
    }
    if (dualRole && process.argv.includes('--dual-role-permission-revocation-smoke')) {
      // Android can kill the app when a permission is revoked. Background
      // receiver ownership must survive without depending on local GPS.
      const previousDelivery =
        (await receiverStatus()).status.received[0]?.observation?.capturedAt ?? 0
      const previousConfirmation = (await readBackgroundTransportSummary(source)).latestConfirmedAt
      receiver.close()
      receiver = undefined
      adbFor(receiverSerial, [
        'shell',
        'pm',
        'revoke',
        packageName,
        'android.permission.ACCESS_FINE_LOCATION',
      ])
      await waitFor(
        () =>
          adbFor(receiverSerial, [
            'shell',
            'dumpsys',
            'activity',
            'services',
            packageName,
          ]).includes('LocationShareService'),
        'receiver service after source location permission withdrawal',
        60_000,
      )
      adbFor(receiverSerial, ['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
      receiver = await connectCdp(receiverSerial, 9223)
      await waitForNativeApp(receiver, 'receiver after location permission withdrawal')
      await waitFor(
        async () => {
          const setup = await receiver.evaluate(
            `window.__TAURI_INTERNALS__?.invoke('android_sharing_setup')`,
          )
          const status = await receiverStatus()
          return (
            setup.permissions.location === false &&
            status.owner === 'service' &&
            status.generation === generation &&
            status.status?.following?.length === 1
          )
        },
        'receiver identity and no location grant after permission withdrawal',
        60_000,
      )
      injectTwoAndroidFix(sourceSerial, '-70.0191', '40.0191')
      await waitFor(
        async () => {
          const status = await receiverStatus()
          return (status.status?.received?.[0]?.observation?.capturedAt ?? 0) > previousDelivery
        },
        'new authenticated receive after source location permission withdrawal',
        90_000,
      )
      await waitFor(
        async () =>
          (await readBackgroundTransportSummary(source)).latestConfirmedAt > previousConfirmation,
        'fresh authenticated receipt after location permission withdrawal',
        90_000,
      )
    }
    await receiver.evaluate(`window.__TAURI_INTERNALS__?.invoke(
      'android_stop_background_receiver', { generation: ${generation} }
    )`)
    await waitFor(
      async () => (await receiverStatus()).owner === 'activity',
      'Android receiver handoff back to Activity',
      30_000,
    )
    if (dualRole) {
      assert.deepEqual(await readProtectedCounts(), {
        uiShares: 0,
        followed: 1,
        paused: false,
      })
      if (!process.argv.includes('--dual-role-permission-revocation-smoke')) {
        assert.equal(
          (await readBackgroundTransportSummary(receiver)).activeShares,
          1,
          'outgoing share still runs after returning viewer ownership to the Activity',
        )
      }
    }
  } catch (error) {
    console.error(`[android-acceptance] failed-phase=${phase}`)
    const observations = [
      { serial: sourceSerial, device: 'source' },
      { serial: receiverSerial, device: 'receiver' },
    ].map(({ serial, device }) => {
      const read = (args) => {
        try {
          return adbFor(serial, args)
        } catch {
          return ''
        }
      }
      return {
        device,
        processAliveBeforeCleanup: Boolean(read(['shell', 'pidof', packageName]).trim()),
        crash: summarizeAndroidNativeCrash(
          read(['logcat', '-b', 'crash', '-d', '-t', '500']),
          packageName,
        ),
        comparisonJournal: summarizeAndroidComparisonJournal(
          read([
            'shell',
            'run-as',
            packageName,
            'cat',
            `files/reliability-journal-v1/${new Date().toISOString().slice(0, 10)}.log`,
          ]),
        ),
      }
    })
    const compareUi = async (cdp) => {
      if (!cdp) return { available: false }
      try {
        return await cdp.evaluate(`(() => {
          const preview = document.querySelector('[aria-label="Location preview"]')
          const approval = document.querySelector('[aria-label="Viewer access request"]')
          const text = preview?.textContent ?? ''
          return {
            available: true,
            preview: Boolean(preview),
            approval: Boolean(approval),
            waiting: text.includes('Waiting for sender approval'),
            comparing: text.includes('Establishing secure comparison'),
            connecting: text.includes('Connecting securely to compare device letters'),
            retry: [...(preview?.querySelectorAll('button') ?? [])].some((button) =>
              button.textContent?.trim() === 'Retry comparison'
            ),
            alert: Boolean(preview?.querySelector('[role="alert"]')),
            viewerLetters: /^[A-Z]{4}$/.test(
              preview?.querySelector('.device-comparison-letters')?.textContent?.trim() ?? ''
            ),
            senderLetters: /^[A-Z]{4}$/.test(
              approval?.querySelector('.device-comparison-letters')?.textContent?.trim() ?? ''
            ),
          }
        })()`)
      } catch {
        return { available: false }
      }
    }
    console.error(
      '[android-acceptance] privacy-safe comparison UI: ' +
        JSON.stringify({
          source: await compareUi(source),
          receiver: await compareUi(receiver),
        }),
    )
    console.error(
      '[android-acceptance] pre-cleanup two-device state: ' + JSON.stringify(observations),
    )
    throw error
  } finally {
    source?.close()
    receiver?.close()
    if (relay) await stopChild(relay)
    for (const serial of [sourceSerial, receiverSerial]) {
      for (const command of [
        ['dumpsys', 'deviceidle', 'unforce'],
        ['cmd', 'power', 'set-mode', '0'],
        ['cmd', 'netpolicy', 'set', 'restrict-background', 'false'],
        ['dumpsys', 'battery', 'reset'],
      ]) {
        try {
          adbFor(serial, ['shell', ...command])
        } catch {
          /* Emulator may have exited. */
        }
      }
      try {
        adbFor(serial, ['reverse', '--remove', 'tcp:9111'])
        adbFor(serial, ['shell', 'am', 'force-stop', packageName])
      } catch {
        // Best-effort cleanup across two independently failing devices.
      }
    }
  }
}

const main = async () => {
  const serials = process.env.ANDROID_SERIALS?.split(',')
  if (
    serials?.length === 2 &&
    (process.argv.includes('--two-android-receiver-standby-smoke') ||
      process.argv.includes('--single-viewer-comparison-smoke'))
  ) {
    await runTwoAndroidReceiverStandbySmoke(
      serials[0],
      serials[1],
      process.argv.includes('--dual-role-standby-smoke') ||
        process.argv.includes('--dual-role-process-restart'),
      parseStandbySoakMinutes(process.argv),
    )
    console.log(
      process.argv.includes('--single-viewer-comparison-smoke')
        ? 'Android single-viewer comparison, consent, and authenticated receipt passed.'
        : process.argv.includes('--dual-role-restart-only')
          ? 'Android dual-role process restart, state restoration, and authenticated receive passed.'
          : 'Android-to-Android ACK, independent Doze recovery, and safe receiver ownership passed.',
    )
    return
  }
  if (serials?.length === 2) {
    await runThreeWayFlow(serials[0], serials[1])
    return
  }
  if (process.env.ANDROID_SERIAL) {
    assert.equal(adb(['get-state']).trim(), 'device')
  } else {
    assert.equal(
      adb(['devices'])
        .split('\n')
        .filter((line) => /\sdevice$/.test(line)).length,
      1,
    )
  }

  if (process.argv.includes('--receiver-standby-smoke')) {
    await runReceiverStandbySmoke(parseStandbySoakMinutes(process.argv))
    console.log(
      'Android receiver ownership, locked-screen recovery, and native Stop handoff passed.',
    )
    return
  }
  if (process.argv.includes('--notification-pause-smoke')) {
    await runNotificationPauseSmoke()
    console.log('Android notification Pause/Resume actions preserved the same active link.')
    return
  }
  if (process.argv.includes('--location-off-smoke')) {
    await runLocationOffSmoke()
    console.log('Android Location-off settings, share gating and recovery passed.')
    return
  }
  if (process.argv.includes('--permission-denial-smoke')) {
    await runPermissionDenialSmoke()
    console.log('Android permission denial failed closed without starting background sharing.')
    return
  }

  if (process.argv.includes('--expiry-smoke')) {
    await runExpirySmoke()
    console.log(
      'Android expiry stopped location collection, retained notices, and honored Stop notices.',
    )
    return
  }
  if (process.argv.includes('--reboot-prepare-smoke')) {
    await runRebootPrepareSmoke()
    return
  }
  if (process.argv.includes('--reboot-verify-smoke')) {
    await runRebootVerifySmoke()
    return
  }
  if (process.argv.includes('--service-restart-smoke')) {
    await runServiceRestartSmoke()
    console.log('Android START_STICKY service recovered protected sharing after process death.')
    return
  }
  if (process.argv.includes('--activity-restart-stress-smoke')) {
    await runActivityRestartStressSmoke()
    console.log('Eight Android Activity restarts retained native source identity and UI count.')
    return
  }
  if (process.argv.includes('--foreground-only-smoke')) {
    await runForegroundOnlySmoke()
    console.log(
      'Android foreground-only sharing paused while hidden and resumed with the same link.',
    )
    return
  }
  if (process.argv.includes('--multiple-source-links-smoke')) {
    await runMultipleSourceLinksSmoke()
    console.log('Android independently revoked one of two simultaneous source links.')
    return
  }
  if (process.argv.includes('--power-state-matrix')) {
    await runPowerStateMatrixSmoke()
    console.log('Android v0.1.5 battery and power-state emulator matrix passed.')
    return
  }
  if (process.argv.includes('--power-network-smoke')) {
    await runPowerNetworkSmoke()
    console.log('Android active share survived Doze/power saver and network loss/recovery.')
    return
  }
  if (process.argv.includes('--direct-transport-smoke')) {
    await runDirectTransportSmoke()
    console.log('Android classified a direct transport and kept sharing after relay shutdown.')
    return
  }
  if (process.argv.includes('--captive-transport-smoke')) {
    await runCaptiveTransportSmoke()
    console.log('Android failed closed behind a captive relay and recovered with the real relay.')
    return
  }
  if (process.argv.includes('--metered-policy-smoke')) {
    await runMeteredPolicySmoke()
    console.log('Android metered/Data Saver policy paused and resumed with the share intact.')
    return
  }
  if (process.argv.includes('--restricted-start-smoke')) {
    await runRestrictedStartSmoke()
    console.log('Android applied the network restriction before any restricted share published.')
    return
  }
  if (process.argv.includes('--native-store-smoke')) {
    let cdp
    try {
      adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
      cdp = await connectCdp()
      await waitForNativeApp(cdp, 'Android app startup')
      const privateKey = Buffer.from(
        privateKeyToProtobuf(await generateKeyPair('Ed25519')),
      ).toString('base64url')
      const results = await cdp.evaluate(`(async () => {
        const state = ${JSON.stringify({ version: 1, privateKey, shares: [], followed: [], viewerLabels: [] })};
        const invoke = window.__TAURI_INTERNALS__?.invoke;
        if (!invoke) return ['unavailable'];
        const probe = (command, args) => Promise.race([
          invoke(command, args).then(() => 'returned', () => 'error'),
          new Promise((resolve) => setTimeout(() => resolve('timeout'), 5_000)),
        ]);
        return [
          await probe('android_save_private_state', { state: JSON.stringify(state) }),
          await probe('android_save_private_state', { state: JSON.stringify(state) }),
          await probe('android_load_private_state'),
        ];
      })()`)
      assert.deepEqual(results, ['returned', 'returned', 'returned'])
    } finally {
      cdp?.close()
      adb(['shell', 'am', 'force-stop', packageName])
    }
    return
  }
  if (process.argv.includes('--native-fallback-smoke')) {
    let cdp
    const removeMockProviders = () => {
      for (const provider of ['gps', 'network']) {
        try {
          adb(['shell', 'cmd', 'location', 'providers', 'remove-test-provider', provider])
        } catch {
          // Provider may already be the platform implementation.
        }
      }
      try {
        adb(['shell', 'appops', 'set', '2000', 'android:mock_location', 'deny'])
      } catch {
        // Emulator cleanup is best-effort.
      }
    }
    try {
      adb(['shell', 'pm', 'clear', packageName])
      adb(['shell', 'appops', 'set', '2000', 'android:mock_location', 'allow'])
      for (const [provider, capability] of [
        ['gps', '--requiresSatellite'],
        ['network', '--requiresNetwork'],
      ]) {
        try {
          adb(['shell', 'cmd', 'location', 'providers', 'remove-test-provider', provider])
        } catch {
          // Start from the platform provider if no mock override exists yet.
        }
        adb(['shell', 'cmd', 'location', 'providers', 'add-test-provider', provider, capability])
        adb([
          'shell',
          'cmd',
          'location',
          'providers',
          'set-test-provider-enabled',
          provider,
          'true',
        ])
      }
      grantIfSupported('android.permission.ACCESS_FINE_LOCATION')
      adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
      cdp = await connectCdp()
      await cdp.installOnNewDocument(`(() => {
        const probe = { webWatchCalls: 0, injectError: '' };
        Object.defineProperty(window, '__constellationFallbackProbe', {
          configurable: true,
          value: probe,
        });
        try {
          const geolocation = navigator.geolocation;
          const prototype = geolocation && Object.getPrototypeOf(geolocation);
          if (!prototype || typeof prototype.watchPosition !== 'function') {
            probe.injectError = 'WebView geolocation watchPosition is unavailable.';
            return;
          }
          const original = prototype.watchPosition;
          Object.defineProperty(prototype, 'watchPosition', {
            configurable: true,
            writable: true,
            value: function(...args) {
              probe.webWatchCalls += 1;
              return original.apply(this, args);
            },
          });
        } catch (error) {
          probe.injectError = String(error);
        }
      })()`)
      const fallbackStart = Date.now()
      await cdp.reload()
      await waitFor(
        () => cdp.evaluate(`Boolean(document.querySelector('button.dock-peers'))`),
        'Android fallback smoke reload',
      )
      await waitFor(
        () => adb(['shell', 'dumpsys', 'location']).includes(packageName),
        'native Android location watch registration with no first fix',
        15_000,
      )
      let probe
      try {
        await waitFor(
          async () => {
            probe = await cdp.evaluate(`window.__constellationFallbackProbe ? ({
              webWatchCalls: window.__constellationFallbackProbe.webWatchCalls,
              injectError: window.__constellationFallbackProbe.injectError,
            }) : null`)
            if (probe?.injectError) throw new Error(probe.injectError)
            return probe?.webWatchCalls >= 1
          },
          'twenty-second native no-fix timeout to hand off to WebView geolocation',
          35_000,
        )
      } catch (error) {
        throw new Error(
          `Android native fallback probe did not complete: ${JSON.stringify(probe)}`,
          {
            cause: error,
          },
        )
      }
      assert.ok(Date.now() - fallbackStart >= 18_000)
      assert.ok(probe.webWatchCalls >= 1)
    } finally {
      cdp?.close()
      adb(['shell', 'am', 'force-stop', packageName])
      removeMockProviders()
    }
    console.log('Android native no-fix timeout handed off to WebView geolocation.')
    return
  }
  if (process.argv.includes('--stop-notice-smoke')) {
    await runStopNoticeSmoke()
    return
  }
  if (process.argv.includes('--project-links-smoke')) {
    await runProjectLinksSmoke()
    return
  }
  if (process.argv.includes('--ui-policy-smoke')) {
    let cdp
    try {
      adb(['shell', 'pm', 'clear', packageName])
      grantIfSupported('android.permission.ACCESS_FINE_LOCATION')
      adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
      cdp = await connectCdp()
      await waitFor(
        () => cdp.evaluate(`Boolean(document.querySelector('button.dock-peers'))`),
        'Android UI policy smoke startup',
      )
      const intro = await cdp.evaluate(
        `document.querySelector('[aria-label="Constellation introduction"]')?.textContent ?? ''`,
      )
      assert.match(intro, /Share a live location with the people you choose\./)
      assert.match(intro, /no account needed/)
      assert.match(intro, /end-to-end encrypted/)
      assert.match(intro, /no central location history/)
      assert.equal(await clickButton(cdp, 'How it works'), true)
      await waitFor(
        () => androidTextIncludes(cdp, 'Privacy and network'),
        'Android About privacy copy',
      )
      const about = await cdp.evaluate(
        `document.querySelector('[aria-labelledby="about-title"]')?.textContent ?? ''`,
      )
      assert.match(about, /relays cannot read location content/i)
      assert.match(about, /configured relay for reachability/i)
      assert.match(about, /private share settings and followed links may be stored encrypted/i)
      assert.match(about, /captive portal that blocks access/i)
      assert.match(about, /network that blocks every available outbound transport/i)
      assert.equal(await closeAndroidDialog(cdp), true)
      assert.equal(await clickButton(cdp, 'Got it'), true)
      await dismissAndroidSettingsSheet(cdp)
      assert.equal(await clickAriaButton(cdp, 'Open menu'), true)
      assert.equal(
        await cdp.evaluate(
          `![...document.querySelectorAll('button')].some((button) => button.textContent?.trim() === 'Copy logs')`,
        ),
        true,
        'Android must not offer clipboard log export',
      )
      assert.equal(await tapAndroidButton(cdp, 'Share logs as file'), true)
      await waitFor(
        () => {
          const filenames = readOptionalLogDirectory(() =>
            adb(['shell', 'run-as', packageName, 'ls', 'cache/shared-logs']),
          )
          return /^constellation-logs-\d+\.txt$/m.test(filenames)
        },
        'a native Android session log export file',
        15_000,
      )
    } finally {
      cdp?.close()
      adb(['shell', 'am', 'force-stop', packageName])
    }
    console.log('Android privacy/About presentation and native session-log file sharing passed.')
    return
  }
  if (process.argv.includes('--native-location-smoke')) {
    let cdp
    let nextFix
    try {
      adb(['shell', 'pm', 'clear', packageName])
      adb(['emu', 'geo', 'fix', '-70.0000', '40.0000'])
      grantIfSupported('android.permission.ACCESS_FINE_LOCATION')
      adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
      cdp = undefined
      for (let attempt = 0; attempt < 4 && !cdp; attempt += 1) {
        let candidate
        try {
          candidate = await connectCdp()
          await wait(750)
          if (await candidate.evaluate(`Boolean(document.querySelector('button.dock-peers'))`)) {
            cdp = candidate
            break
          }
        } catch {
          // Older WebViews may be replaced once while the Activity settles.
        }
        candidate?.close()
        await wait(1_000)
      }
      if (!cdp) throw new Error('Android app startup did not stabilize for native location smoke.')
      nextFix = setTimeout(() => {
        adb(['emu', 'geo', 'fix', '-70.0001', '40.0001'])
      }, 2_000)
      const result = await cdp.evaluate(`(async () => {
        const api = window.__TAURI_INTERNALS__;
        if (!api?.invoke || !api?.transformCallback) return { error: 'bridge unavailable' };
        const invoke = api.invoke;
        const permission = await invoke('android_location_permission');
        const position = await Promise.race([
          invoke('android_current_location', { options: { timeout: 15000, maximumAge: 0 } }),
          new Promise((resolve) => setTimeout(() => resolve(null), 20000)),
        ]);
        let complete;
        const received = new Promise((resolve) => { complete = resolve; });
        const callbackId = api.transformCallback((raw) => {
          if (raw?.message?.position?.coords) complete(true);
        });
        let watchId;
        try {
          const started = await invoke('android_start_location_watch', {
            options: { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
            channel: '__CHANNEL__:' + callbackId,
          });
          watchId = started.watchId;
          const watch = await Promise.race([
            received,
            new Promise((resolve) => setTimeout(() => resolve(false), 10000)),
          ]);
          return {
            grant: permission.grant,
            enabled: permission.servicesEnabled,
            position: Boolean(position?.coords && Number.isFinite(position.coords.accuracy)),
            watch,
          };
        } finally {
          if (watchId !== undefined) await invoke('android_stop_location_watch', { watchId });
          api.unregisterCallback(callbackId);
        }
      })()`)
      assert.deepEqual(result, { grant: 'fine', enabled: true, position: true, watch: true })
    } finally {
      if (nextFix) clearTimeout(nextFix)
      cdp?.close()
      adb(['shell', 'am', 'force-stop', packageName])
    }
    return
  }
  let server
  let relay
  let cdp
  let browser
  try {
    if (process.argv.includes('--local-share-flow')) {
      relay = await startLocalRelay()
      adb(['reverse', 'tcp:9111', 'tcp:9111'])
    }
    injectShareFlowLocation('-70.0000', '40.0000')
    grantIfSupported('android.permission.ACCESS_FINE_LOCATION')
    grantIfSupported('android.permission.ACCESS_BACKGROUND_LOCATION')
    grantIfSupported('android.permission.POST_NOTIFICATIONS')
    adb(['shell', 'am', 'force-stop', packageName])
    adb(['shell', 'am', 'start', '-n', `${packageName}/.MainActivity`])
    server = await startWebServer()
    cdp = await connectCdp()
    browser = await chromium.launch({
      env: browserProcessEnvironment(process.env),
    })
    if (process.argv.includes('--browser-android-comparison-smoke')) {
      await runAndroidBrowserComparisonSmoke(cdp, browser)
      return
    }
    if (process.argv.includes('--android-browser-reverse-comparison-smoke')) {
      await runBrowserAndroidComparisonSmoke(cdp, browser)
      return
    }
    cdp = await runShareFlow(cdp, browser, {
      skipProcessRestart: process.argv.includes('--no-gms-flow'),
      exactLocationFixture: process.argv.includes('--exact-location-fixture'),
      repeatedDualRoleRestarts: process.argv.includes('--dual-role-restart-stress'),
    })
    console.log('Android P2P sharing, process recovery, and shared-text intake passed.')
  } finally {
    await browser?.close()
    cdp?.close()
    server?.kill('SIGTERM')
    relay?.kill('SIGTERM')
    if (relay) adb(['reverse', '--remove', 'tcp:9111'])
    adb(['shell', 'am', 'force-stop', packageName])
  }
}

main().catch((error) => {
  console.error(
    redactAndroidTestError(error instanceof Error ? (error.stack ?? error.message) : String(error)),
  )
  process.exitCode = 1
})
