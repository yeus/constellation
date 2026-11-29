import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const parseCsv = (text) => {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (quoted) {
      if (character !== '"') field += character
      else if (text[index + 1] === '"') {
        field += '"'
        index += 1
      } else quoted = false
    } else if (character === '"') quoted = true
    else if (character === ',') {
      row.push(field)
      field = ''
    } else if (character === '\n') {
      row.push(field.endsWith('\r') ? field.slice(0, -1) : field)
      rows.push(row)
      row = []
      field = ''
    } else field += character
  }
  if (field.length || row.length) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

test('system definition rows are complete and structurally valid', () => {
  const text = fs.readFileSync(new URL('../SYSTEM_DEFINITION.csv', import.meta.url), 'utf8')
  const rows = parseCsv(text).filter((row) => row.some((field) => field.length > 0))
  const [header, ...records] = rows
  assert.equal(header.length, 13, 'catalog header must contain 13 columns')
  const ids = new Set()
  for (const [index, row] of records.entries()) {
    const line = index + 2
    assert.equal(row.length, header.length, `catalog row ${line} (${row[0]}) must have 13 columns`)
    const record = Object.fromEntries(
      header.map((column, columnIndex) => [column, row[columnIndex]]),
    )
    for (const required of [
      'id',
      'category',
      'feature',
      'description',
      'status',
      'milestone',
      'target_release',
    ]) {
      assert.ok(record[required]?.length, `catalog row ${line} must define ${required}`)
    }
    assert.ok(
      ['planned', 'implemented', 'field-validation', 'tracked'].includes(record.status),
      `catalog row ${line} has an unsupported status`,
    )
    assert.match(record.id, /^[a-z0-9-]+$/, `catalog row ${line} has an invalid id`)
    if (record.status === 'field-validation') {
      assert.ok(
        record.implementation?.length,
        `catalog row ${line} in field-validation must have implementation evidence`,
      )
      assert.ok(
        record.verification?.length,
        `catalog row ${line} in field-validation must state automated and real-world validation evidence`,
      )
    }
    assert.equal(ids.has(record.id), false, `catalog id ${record.id} is duplicated`)
    ids.add(record.id)
  }
})

test('obsolete release plans and handoffs are not duplicated outside the system definition', () => {
  const docs = fs.readdirSync(new URL('../docs/', import.meta.url))
  const obsolete = docs.filter((filename) =>
    /^(?:RELEASE_|V\d+_\d+_\d+_|ANDROID_STANDBY_V\d+_)/.test(filename),
  )
  assert.deepEqual(obsolete, [])
  const policy = fs.readFileSync(new URL('../AGENTS.md', import.meta.url), 'utf8')
  assert.match(policy, /release-gate\/readiness notes/)
  assert.match(policy, /exclusively in `SYSTEM_DEFINITION\.csv`/)
})

test('alpha release policy delegates environment-limited packaging to tag-triggered CI', () => {
  const agents = fs.readFileSync(new URL('../AGENTS.md', import.meta.url), 'utf8')
  const development = fs.readFileSync(new URL('../docs/DEVELOPMENT.md', import.meta.url), 'utf8')
  const [header, ...data] = parseCsv(
    fs.readFileSync(new URL('../SYSTEM_DEFINITION.csv', import.meta.url), 'utf8'),
  )
  const gate = data
    .map((row) => Object.fromEntries(header.map((field, index) => [field, row[index]])))
    .find((row) => row.id === 'v016-alpha1-release-gate')

  assert.match(agents, /Tag-triggered CI is the authoritative alpha packaging and signing gate/)
  assert.match(agents, /unprivileged container,\s+privileged\s+VPS, or host/)
  assert.match(agents, /explicitly authorized Git operation/)
  assert.match(development, /### Alpha CI handoff/)
  assert.match(development, /automatically\s+publishes a GitHub prerelease/)
  assert.match(
    development,
    /CI failure blocks accepting alpha artifacts, not starting CI verification/,
  )
  assert.ok(gate)
  assert.match(gate.description, /tag-triggered CI as the authoritative packaging gate/)
})

test('0.1.5 records the battery waiver without claiming a measurement or scheduling the 1% goal', () => {
  const rows = parseCsv(
    fs.readFileSync(new URL('../SYSTEM_DEFINITION.csv', import.meta.url), 'utf8'),
  )
  const [header, ...data] = rows
  const records = new Map(
    data.map((row) => {
      const record = Object.fromEntries(header.map((column, index) => [column, row[index]]))
      return [record.id, record]
    }),
  )
  const current = records.get('v015-android-battery-budget')
  assert.ok(current, 'v0.1.5 battery policy must be tracked')
  assert.equal(current.target_release, '0.1.5')
  assert.match(current.description, /qualitative improvement/)
  assert.match(current.verification, /NOT PERFORMED/)
  assert.match(current.verification, /NOT VERIFIED/)

  const future = records.get('future-android-battery-one-percent')
  assert.ok(future, 'future battery goal must be tracked')
  assert.equal(future.target_release, 'future')
  assert.equal(future.status, 'planned')
  assert.match(future.description, /1%/)
  assert.match(future.description, /24-hour/)

  assert.match(current.notes, /9%|2%|24-hour/)
  const next = records.get('v016-android-battery-optimization')
  assert.ok(next, 'v0.1.6 battery work must be tracked in the system definition')
  assert.equal(next.target_release, '0.1.6')
  assert.match(next.description, /24-hour/)
  assert.match(next.notes, /1%/)
})
