/**
 * Palette contrast tests. No DOM, no browser, no screenshots.
 *
 *   node test/contrast.mjs
 *
 * The panel is a dark surface that the host can re-theme, so every colour is a
 * CSS variable with a hex fallback. The fallbacks are what this file measures:
 * if a host never resolves the variables, the panel still has to be readable.
 * Ratios follow WCAG 2.2 (relative luminance, 4.5:1 for body text, 3:1 for
 * large text and for the non-text focus ring). Measured, not eyeballed: a
 * tertiary grey that reads fine on a laptop in a dim room can still sit at
 * 4.3:1 and fail.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

let failures = 0

function check(name, fn) {
  try {
    fn()
    console.log(`· ${name}`)
  } catch (error) {
    failures += 1
    console.error(`✗ ${name}\n  ${error.message}`)
  }
}

// ------------------------------------------------------------- measurement

function channel(value) {
  const c = value / 255
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

function luminance(hex) {
  const value = hex.replace('#', '')
  assert.equal(value.length, 6, `not a 6 digit colour: ${hex}`)
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function contrast(foreground, background) {
  const one = luminance(foreground)
  const two = luminance(background)
  const light = Math.max(one, two)
  const dark = Math.min(one, two)
  return (light + 0.05) / (dark + 0.05)
}

/** Composite an rgba tint over an opaque colour, the way the chip background paints. */
function over(tint, backdrop) {
  const match = /rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/.exec(tint)
  assert.ok(match, `not an rgba tint: ${tint}`)
  const alpha = Number(match[4])
  const base = backdrop.replace('#', '')
  const parts = [0, 2, 4].map((offset) => {
    const under = parseInt(base.slice(offset, offset + 2), 16)
    const top = Number(match[1 + offset / 2])
    return Math.round(top * alpha + under * (1 - alpha))
  })
  return `#${parts.map((part) => part.toString(16).padStart(2, '0')).join('')}`
}

function report(pairs) {
  for (const [label, foreground, background, minimum] of pairs) {
    const ratio = contrast(foreground, background)
    assert.ok(
      ratio >= minimum,
      `${label}: ${foreground} on ${background} is ${ratio.toFixed(2)}:1, below ${minimum}:1`,
    )
  }
}

// ---------------------------------------------------------------- the tokens

function token(name) {
  const pattern = new RegExp(`${name}: 'var\\(--[^,]+,\\s*(#[0-9A-Fa-f]{6})\\)'`)
  const match = pattern.exec(source)
  assert.ok(match, `token ${name} has no hex fallback`)
  return match[1].toLowerCase()
}

const C = {
  base: token('base'),
  layer1: token('layer1'),
  layer2: token('layer2'),
  elevated: token('elevated'),
  text: token('text'),
  text2: token('text2'),
  text3: token('text3'),
  accent: token('accent'),
  fill: token('fill'),
  ok: token('ok'),
  warn: token('warn'),
  err: token('err'),
}

function tint(name) {
  const block = /const TONE_FILL = \{([\s\S]*?)\}/.exec(source)
  assert.ok(block, 'TONE_FILL is missing')
  const match = new RegExp(`${name}: '(rgba\\([^)]+\\))'`).exec(block[1])
  assert.ok(match, `tone ${name} has no fill`)
  return match[1]
}

const surfaces = ['base', 'layer1', 'layer2', 'elevated']

check('body text clears 4.5:1 on every surface', () => {
  report(surfaces.map((surface) => [`text on ${surface}`, C.text, C[surface], 4.5]))
})

check('secondary text clears 4.5:1 on every surface', () => {
  report(surfaces.map((surface) => [`text2 on ${surface}`, C.text2, C[surface], 4.5]))
})

check('tertiary text clears 4.5:1 on every surface', () => {
  report(surfaces.map((surface) => [`text3 on ${surface}`, C.text3, C[surface], 4.5]))
})

check('status colours clear 4.5:1 as text', () => {
  report([
    ['ok on layer1', C.ok, C.layer1, 4.5],
    ['warn on layer1', C.warn, C.layer1, 4.5],
    ['err on layer1', C.err, C.layer1, 4.5],
    ['accent on layer1', C.accent, C.layer1, 4.5],
  ])
})

check('chip text clears 4.5:1 over its own tint', () => {
  report([
    ['ok chip', C.ok, over(tint('ok'), C.layer1), 4.5],
    ['warn chip', C.warn, over(tint('warn'), C.layer1), 4.5],
    ['err chip', C.err, over(tint('err'), C.layer1), 4.5],
    ['accent chip', C.accent, over(tint('accent'), C.layer1), 4.5],
    ['muted chip', C.text2, over(tint('muted'), C.layer1), 4.5],
  ])
})

check('white on the primary button clears 4.5:1', () => {
  report([['white on fill', '#ffffff', C.fill, 4.5]])
})

check('the focus ring clears 3:1 against the surfaces it sits on', () => {
  report([
    ['ring on base', C.accent, C.base, 3],
    ['ring on layer1', C.accent, C.layer1, 3],
    ['ring on layer2', C.accent, C.layer2, 3],
  ])
})

check('the brand colour is an accent, not a body colour', () => {
  // Accent text is allowed on a surface, but it must not be the only channel
  // for a state; that is a review rule, and this keeps the colour honest.
  report([['accent on base', C.accent, C.base, 4.5]])
})

// ------------------------------------------------------------------- report

if (failures > 0) {
  console.error(`\n${failures} contrast check(s) failed`)
  process.exitCode = 1
} else {
  console.log('\nOK — every pinned pair clears its WCAG floor')
}

// Keep `assert` referenced even when a check is added without a report call.
void assert
