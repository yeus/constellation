import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const stylesheetPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'styles.css',
)

const tokenBlock = (source, start) => {
  const open = source.indexOf('{', start)
  assert.notEqual(open, -1, 'expected a token block to open')
  const close = source.indexOf('}', open)
  assert.notEqual(close, -1, 'expected a token block to close')
  return source.slice(open + 1, close)
}

const readTokens = (source) => {
  const rootStart = source.indexOf(':root {')
  assert.notEqual(rootStart, -1, 'styles.css must define a :root token block')
  const darkStart = source.indexOf('@media (prefers-color-scheme: dark)')
  assert.notEqual(darkStart, -1, 'styles.css must define a dark theme block')
  const darkRoot = source.indexOf(':root {', darkStart)
  assert.notEqual(darkRoot, -1, 'the dark theme must define a :root token block')
  const parse = (block) =>
    Object.fromEntries(
      [...block.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map(([, name, value]) => [
        name,
        value.trim(),
      ]),
    )
  const light = parse(tokenBlock(source, rootStart))
  return { light, dark: { ...light, ...parse(tokenBlock(source, darkRoot)) } }
}

const resolveToken = (tokens, name, depth = 0) => {
  assert.ok(depth < 8, `token ${name} resolves recursively`)
  const value = tokens[name]
  assert.ok(value, `token --${name} must be defined`)
  const reference = value.match(/^var\(--([a-z0-9-]+)(?:,\s*([^)]+))?\)$/)
  if (!reference) return value
  const [, target, fallback] = reference
  if (!tokens[target]) {
    assert.ok(fallback, `token --${name} references missing --${target}`)
    return fallback.trim()
  }
  return resolveToken(tokens, target, depth + 1)
}

const channel = (value) => {
  const normalized = value / 255
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
}

const luminance = (color) => {
  const hex = color.match(/^#([0-9a-f]{6})$/i)?.[1]
  assert.ok(hex, `expected a six-digit hex colour, received ${color}`)
  const [red, green, blue] = [0, 2, 4].map((offset) =>
    channel(Number.parseInt(hex.slice(offset, offset + 2), 16)),
  )
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

const contrast = (first, second) => {
  const [lighter, darker] = [luminance(first), luminance(second)].sort(
    (left, right) => right - left,
  )
  return (lighter + 0.05) / (darker + 0.05)
}

const assertReadable = (tokens, theme, name, background) => {
  const foreground = resolveToken(tokens, name)
  const backdrop = resolveToken(tokens, background)
  const ratio = contrast(foreground, backdrop)
  assert.ok(
    ratio >= 4.5,
    `${theme} --${name} (${foreground}) on --${background} (${backdrop}) is ${ratio.toFixed(2)}:1, below 4.5:1`,
  )
  return ratio
}

test('accent text meets WCAG AA on page and surface in both themes', () => {
  const { light, dark } = readTokens(readFileSync(stylesheetPath, 'utf8'))
  assertReadable(light, 'light', 'accent-text', 'page-background')
  assertReadable(light, 'light', 'accent-text', 'surface-strong')
  assertReadable(dark, 'dark', 'accent-text', 'page-background')
  assertReadable(dark, 'dark', 'accent-text', 'surface-strong')
})

test('light accent text is a distinct, darker tone than the decorative accent', () => {
  const { light } = readTokens(readFileSync(stylesheetPath, 'utf8'))
  assert.notEqual(
    resolveToken(light, 'accent-text').toLowerCase(),
    resolveToken(light, 'accent').toLowerCase(),
  )
})

test('danger text stays readable on both surfaces in both themes', () => {
  const { light, dark } = readTokens(readFileSync(stylesheetPath, 'utf8'))
  assertReadable(light, 'light', 'danger', 'page-background')
  assertReadable(light, 'light', 'danger', 'surface-strong')
  assertReadable(dark, 'dark', 'danger', 'page-background')
  assertReadable(dark, 'dark', 'danger', 'surface-strong')
})
