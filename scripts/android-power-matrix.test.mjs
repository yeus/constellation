import assert from 'node:assert/strict'
import test from 'node:test'

import { parsePowerJournal, powerMatrixCases, runPowerMatrixCase } from './android-power-matrix.mjs'

test('power snapshots are parsed without exporting unrelated private journal events', () => {
  const journal = [
    '1794500000000 location.fix source=android',
    '1794500001000 service.power.snapshot pct=80;charge=false;plug=false',
    '1794500002000 service.power.changed cause=screen-off;pct=5;charge=false',
    '1794500003000 service.power.monitor status=registered',
  ].join('\n')
  assert.deepEqual(parsePowerJournal(journal), [
    { event: 'service.power.snapshot', details: 'pct=80;charge=false;plug=false' },
    { event: 'service.power.changed', details: 'cause=screen-off;pct=5;charge=false' },
    { event: 'service.power.monitor', details: 'status=registered' },
  ])
})

test('every simulated system state restores its own overrides', () => {
  for (const scenario of powerMatrixCases) {
    assert.ok(scenario.name)
    assert.ok(scenario.apply.length > 0, scenario.name)
    assert.ok(scenario.restore.length > 0, scenario.name)
    assert.ok(scenario.check, scenario.name)
  }
  for (const name of ['battery-saver', 'doze']) {
    const scenario = powerMatrixCases.find((candidate) => candidate.name === name)
    assert.ok(
      scenario.apply.some((command) => command.join(' ') === 'dumpsys battery set status 3'),
    )
    assert.ok(scenario.restore.some((command) => command.join(' ') === 'dumpsys battery reset'))
  }
  const names = powerMatrixCases.map((scenario) => scenario.name)
  for (const name of [
    'unplugged',
    'low-battery',
    'charging',
    'battery-saver',
    'doze',
    'saver-and-doze',
    'data-saver',
    'data-saver-and-doze',
    'dnd',
    'app-standby',
    'background-restriction',
  ])
    assert.ok(names.includes(name), name)
})

test('power matrix accepts observed battery saver state, never merely an ADB command', () => {
  const saver = powerMatrixCases.find(({ name }) => name === 'battery-saver')
  const combined = powerMatrixCases.find(({ name }) => name === 'saver-and-doze')
  const events = (details) => [{ event: 'service.power.changed', details }]
  assert.equal(saver.check({ events: events('cause=screen-on;saver=false') }), false)
  assert.equal(saver.check({ events: events('cause=screen-on;saver=true') }), true)
  assert.equal(combined.check({ events: events('cause=doze;saver=false') }), false)
  assert.equal(combined.check({ events: events('cause=doze;saver=true') }), true)
  assert.equal(
    combined.check({
      events: [
        { event: 'service.power.changed', details: 'cause=battery-state;saver=true' },
        { event: 'service.power.changed', details: 'cause=doze;saver=false' },
      ],
    }),
    false,
    'Saver must still be enabled in the same snapshot as Doze',
  )
})

test('Battery Saver activation waits until unplugged state is visible to Android', async () => {
  const scenario = powerMatrixCases.find(({ name }) => name === 'battery-saver')
  const commands = []
  let battery = 'AC powered: true\n  status: 2'
  await runPowerMatrixCase(scenario, {
    shell: (...args) => {
      commands.push(args.join(' '))
      if (args.join(' ') === 'dumpsys battery') return battery
      return ''
    },
    readPowerEvents: () => [
      { event: 'service.power.snapshot', details: 'saver=false' },
      ...(commands.includes('cmd power set-mode 1')
        ? [{ event: 'service.power.changed', details: 'saver=true' }]
        : []),
    ],
    refreshSnapshot: () => {},
    waitFor: async (predicate, _label, timeout) => {
      assert.equal(timeout >= 15_000, true)
      if (!predicate()) battery = 'AC powered: false\n  status: 3'
      assert.equal(predicate(), true)
    },
  })
  const afterBatteryQuery = commands.findIndex((command) => command === 'dumpsys battery')
  const saverCommand = commands.findIndex((command) => command === 'cmd power set-mode 1')
  assert.ok(saverCommand > afterBatteryQuery)
  assert.ok(commands.includes('cmd power set-mode 0'))
})

test('combined Saver and Doze waits for observed Saver before forcing idle', async () => {
  const combined = powerMatrixCases.find(({ name }) => name === 'saver-and-doze')
  const commands = []
  const powerEvents = () => {
    const events = [
      { event: 'service.power.snapshot', details: 'cause=boot;plug=true;saver=false' },
    ]
    if (commands.includes('dumpsys battery unplug')) {
      events.push({
        event: 'service.power.changed',
        details: 'cause=battery-state;plug=false;charge=false;saver=false',
      })
    }
    if (commands.includes('cmd power set-mode 1')) {
      events.push({
        event: 'service.power.changed',
        details: 'cause=battery-state;plug=false;saver=true',
      })
    }
    if (commands.includes('dumpsys deviceidle force-idle')) {
      events.push({ event: 'service.power.changed', details: 'cause=doze;plug=false;saver=true' })
    }
    return events
  }
  await runPowerMatrixCase(combined, {
    shell: (...args) => {
      commands.push(args.join(' '))
      if (args.join(' ') === 'dumpsys battery') return 'AC powered: false\n  status: 3'
      return ''
    },
    readPowerEvents: powerEvents,
    refreshSnapshot: async () => {},
    waitFor: async (predicate) => assert.equal(predicate(), true),
  })
  assert.ok(
    commands.indexOf('cmd power set-mode 1') < commands.indexOf('dumpsys deviceidle force-idle'),
  )
})

test('combined Saver and Doze retries a raced native transition once and still verifies the result', async () => {
  const scenario = powerMatrixCases.find(({ name }) => name === 'saver-and-doze')
  const commands = []
  const occurrences = (command) => commands.filter((value) => value === command).length
  const readPowerEvents = () => [
    { event: 'service.power.snapshot', details: 'cause=boot;plug=true;saver=false' },
    ...(occurrences('dumpsys battery unplug') > 0
      ? [{ event: 'service.power.changed', details: 'plug=false;charge=false;saver=false' }]
      : []),
    ...(occurrences('cmd power set-mode 1') > 0
      ? [{ event: 'service.power.changed', details: 'plug=false;saver=true' }]
      : []),
    ...(occurrences('dumpsys deviceidle force-idle') > 0
      ? [{ event: 'service.power.changed', details: 'cause=doze;saver=false' }]
      : []),
    ...(occurrences('dumpsys deviceidle force-idle') > 1
      ? [{ event: 'service.power.changed', details: 'cause=doze;saver=true' }]
      : []),
  ]
  const result = await runPowerMatrixCase(scenario, {
    shell: (...args) => {
      commands.push(args.join(' '))
      return args.join(' ') === 'dumpsys battery' ? 'AC powered: false\n  status: 3' : ''
    },
    readPowerEvents,
    refreshSnapshot: async () => {},
    waitFor: async (predicate) => {
      if (!predicate()) throw new Error('Simulated Android transition dropped Saver')
    },
  })
  assert.equal(result.status, 'passed')
  assert.equal(occurrences('dumpsys deviceidle force-idle'), 2)
  assert.equal(occurrences('dumpsys deviceidle unforce'), 2)
  assert.equal(occurrences('dumpsys battery reset'), 1)
})

test('a failed assertion still restores a simulated power condition', async () => {
  const commands = []
  await assert.rejects(
    runPowerMatrixCase(
      {
        name: 'intentional-failure',
        apply: [['cmd', 'power', 'set-mode', '1']],
        restore: [['cmd', 'power', 'set-mode', '0']],
        check: () => false,
      },
      {
        shell: (...args) => {
          commands.push(args)
          return ''
        },
        readPowerEvents: () => [],
        refreshSnapshot: () => {},
        waitFor: async (check) => {
          if (!check()) throw new Error('not observed')
        },
      },
    ),
    /not observed/,
  )
  assert.deepEqual(commands, [
    ['cmd', 'power', 'set-mode', '1'],
    ['cmd', 'power', 'set-mode', '0'],
  ])
})

test('required cleanup failures fail the matrix without skipping remaining restoration', async () => {
  const commands = []
  await assert.rejects(
    runPowerMatrixCase(
      {
        name: 'cleanup-failure',
        apply: [['cmd', 'power', 'set-mode', '1']],
        restore: [
          ['cmd', 'power', 'set-mode', '0'],
          ['dumpsys', 'battery', 'reset'],
        ],
        check: () => true,
      },
      {
        shell: (...args) => {
          commands.push(args)
          if (args.join(' ') === 'cmd power set-mode 0') throw new Error('cleanup failed')
          return ''
        },
        readPowerEvents: () => [],
        refreshSnapshot: () => {},
        waitFor: async () => {},
      },
    ),
    /cleanup failed/,
  )
  assert.deepEqual(commands.at(-1), ['dumpsys', 'battery', 'reset'])
})

test('unsupported optional controls remain visibly skipped, never counted as passed', async () => {
  const result = await runPowerMatrixCase(
    {
      name: 'optional-control',
      apply: [['cmd', 'power', 'set-low-power-standby-active', 'true']],
      restore: [['cmd', 'power', 'set-low-power-standby-active', 'false']],
      optional: true,
      check: () => true,
    },
    {
      shell: () => {
        throw new Error('Unknown command')
      },
      readPowerEvents: () => [],
      refreshSnapshot: () => {},
      waitFor: async () => {},
    },
  )
  assert.equal(result.status, 'unsupported')
})
