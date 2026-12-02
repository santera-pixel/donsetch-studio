// The updater can install a donsetch release this package has never seen, and
// the CLI is not frozen: 5.7.3 dropped `--mode` (a byte-budget alias) and
// renamed `--tier` to `--tier2`. These tests pin the builder that turns the
// panel's options into argv, so a future release that renames a flag fails here
// instead of failing a user's fetch with `unexpected argument '--mode'`.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { MODE_BUDGET, fetchArgsFor, parseHelpFlags } from '../lib/donsetch.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const BUNDLED = path.join(ROOT, 'bin', process.platform === 'win32' ? 'donsetch.exe' : 'donsetch')

let passed = 0
const failures = []

function check(name, fn) {
  try {
    fn()
    passed += 1
    process.stdout.write(`  ok  ${name}\n`)
  } catch (error) {
    failures.push({ name, error })
    process.stdout.write(`  FAIL ${name}\n        ${error.message}\n`)
  }
}

// Two real `--help` shapes, trimmed to the option lines that matter.
const OLD_HELP = `
  Usage: fetch [OPTIONS] <url>...

  Options:
      --focus <VALUE>
          Relevance query.
      --mode <VALUE>
          Byte budget for the extracted source markdown: scan=800, read=4000, deep=16000.
      --max-chars <N>
          Max extracted-markdown bytes to return (default 16000).
      --tier <VALUE>
          auto, "1" (HTTP only), "2" (browser directly).
      --links
          Include [text](url) link URLs.
      --toc
          Return the heading outline.
      --json
          Print the full JSON envelope on stdout.
`

const NEW_HELP = `
  Usage: fetch [OPTIONS] <url>...

  Options:
      --must-contain <VALUE>
          Check that the page says something.
      --focus <VALUE>
          Return only the passages that answer a question.
      --section <VALUE>
          Read one part of the page.
      --max-chars <N>
          Most characters to return (200-1048576; default 16000).
      --links[=<MODE>]
          Keep the page's links.
      --toc
          Return the heading outline instead of the text.
      --tier2 <VALUE>
          Per-call browser render tier control.
      --image-text
          Read the words in the page's first 4 content images (OCR).
      --transcript[=<LANG>]
          For video pages, append the timestamped transcript.
      --json
          Print the full JSON envelope on stdout.
`

const OLD = parseHelpFlags(OLD_HELP)
const NEW = parseHelpFlags(NEW_HELP)

const argv = (result) => result.args

process.stdout.write('arguments the CLI it has will accept\n')

check('the 4.10.5 help yields --mode and --tier, not --tier2', () => {
  assert.equal(OLD.has('mode'), true)
  assert.equal(OLD.has('tier'), true)
  assert.equal(OLD.has('tier2'), false)
})

check('the 5.7.3 help yields --tier2, --section and --must-contain, not --mode', () => {
  assert.equal(NEW.has('tier2'), true)
  assert.equal(NEW.has('section'), true)
  assert.equal(NEW.has('must-contain'), true)
  assert.equal(NEW.has('mode'), false)
  assert.equal(NEW.has('tier'), false)
})

check('both helps yield the flags every run needs', () => {
  for (const help of [OLD, NEW]) {
    assert.equal(help.has('json'), true)
    assert.equal(help.has('max-chars'), true)
    assert.equal(help.has('toc'), true)
    assert.equal(help.has('links'), true)
  }
})

check('an empty help yields no flags, not a guessed set', () => {
  assert.equal(parseHelpFlags('').size, 0)
  assert.equal(parseHelpFlags(undefined).size, 0)
})

check('a url is followed by --json before any option', () => {
  const args = argv(fetchArgsFor(['https://a.test/x'], {}, OLD))
  assert.deepEqual(args, ['fetch', 'https://a.test/x', '--json'])
})

check('every url in a batch stays a positional argument', () => {
  const args = argv(fetchArgsFor(['https://a.test/1', 'https://b.test/2'], {}, NEW))
  assert.deepEqual(args.slice(1, 3), ['https://a.test/1', 'https://b.test/2'])
})

check('4.10.5 takes --mode and --tier verbatim', () => {
  const result = fetchArgsFor(['https://a.test/x'], { mode: 'deep', tier: '1', toc: true, links: true }, OLD)
  assert.deepEqual(argv(result), ['fetch', 'https://a.test/x', '--json', '--mode', 'deep', '--tier', '1', '--toc', '--links'])
  assert.deepEqual(result.notes, [])
})

check('4.10.5 keeps an explicit --max-chars next to --mode', () => {
  const args = argv(fetchArgsFor(['https://a.test/x'], { mode: 'read', maxChars: 3000 }, OLD))
  assert.deepEqual(args, ['fetch', 'https://a.test/x', '--json', '--mode', 'read', '--max-chars', '3000'])
})

check('5.7.3 turns --mode into the byte budget it always was', () => {
  for (const [mode, budget] of Object.entries(MODE_BUDGET)) {
    const result = fetchArgsFor(['https://a.test/x'], { mode }, NEW)
    assert.deepEqual(argv(result), ['fetch', 'https://a.test/x', '--json', '--max-chars', String(budget)])
    assert.match(result.notes[0], /has no --mode/)
    assert.match(result.notes[0], new RegExp(String(budget)))
  }
})

check('scan is still the small budget: 800 chars', () => {
  assert.equal(MODE_BUDGET.scan, 800)
  assert.equal(MODE_BUDGET.read, 4_000)
  assert.equal(MODE_BUDGET.deep, 16_000)
})

check('5.7.3 lets an explicit --max-chars win, and says so', () => {
  const result = fetchArgsFor(['https://a.test/x'], { mode: 'deep', maxChars: 5000 }, NEW)
  assert.deepEqual(argv(result), ['fetch', 'https://a.test/x', '--json', '--max-chars', '5000'])
  assert.match(result.notes[0], /5000/)
})

check('5.7.3 spells the tier in words', () => {
  const cases = [['auto', 'auto'], ['1', 'off'], ['2', 'force']]
  for (const [tier, word] of cases) {
    const result = fetchArgsFor(['https://a.test/x'], { tier }, NEW)
    assert.deepEqual(argv(result), ['fetch', 'https://a.test/x', '--json', '--tier2', word])
    assert.match(result.notes[0], /--tier2/)
  }
})

check('a runtime with neither tier flag gets no flag and a note', () => {
  const flags = new Set(['json', 'max-chars'])
  const result = fetchArgsFor(['https://a.test/x'], { tier: '2', toc: true, links: true }, flags)
  assert.deepEqual(argv(result), ['fetch', 'https://a.test/x', '--json'])
  assert.equal(result.notes.length, 3)
})

check('an unprobed runtime is assumed to speak the pinned-era CLI', () => {
  const args = argv(fetchArgsFor(['https://a.test/x'], { mode: 'deep', tier: '2' }, null))
  assert.deepEqual(args, ['fetch', 'https://a.test/x', '--json', '--mode', 'deep', '--tier', '2'])
})

check('a mode the builder does not know is never passed', () => {
  const args = argv(fetchArgsFor(['https://a.test/x'], { mode: 'turbo' }, NEW))
  assert.deepEqual(args, ['fetch', 'https://a.test/x', '--json'])
})

check('media is off unless it is asked for', () => {
  assert.deepEqual(argv(fetchArgsFor(['https://a.test/x'], {}, NEW)), ['fetch', 'https://a.test/x', '--json'])
  assert.deepEqual(argv(fetchArgsFor(['https://a.test/x'], { imageText: false, transcript: false }, NEW)), ['fetch', 'https://a.test/x', '--json'])
})

check('5.7.3 takes --image-text and a bare --transcript', () => {
  const result = fetchArgsFor(['https://a.test/x'], { imageText: true, transcript: true }, NEW)
  assert.deepEqual(argv(result), ['fetch', 'https://a.test/x', '--json', '--image-text', '--transcript'])
  assert.deepEqual(result.notes, [])
})

check('a transcript language rides on the flag, not beside it', () => {
  const args = argv(fetchArgsFor(['https://a.test/x'], { transcript: 'es' }, NEW))
  assert.deepEqual(args, ['fetch', 'https://a.test/x', '--json', '--transcript=es'])
})

check('a runtime without the media flags gets a note instead of a broken argv', () => {
  const result = fetchArgsFor(['https://a.test/x'], { imageText: true, transcript: true }, OLD)
  assert.deepEqual(argv(result), ['fetch', 'https://a.test/x', '--json'])
  assert.equal(result.notes.length, 2)
  assert.match(result.notes[0], /--image-text/)
  assert.match(result.notes[1], /--transcript/)
})

process.stdout.write('the binary on this machine, if it is here\n')

const bundled = existsSync(BUNDLED) ? BUNDLED : null
if (bundled === null) {
  process.stdout.write('  skip the bundled binary is not in bin/\n')
} else {
  const { execFileSync } = await import('node:child_process')
  const help = execFileSync(bundled, ['fetch', '--help'], { encoding: 'utf8', timeout: 30_000 })
  const flags = parseHelpFlags(help)
  check('the bundled binary advertises a fetch CLI the builder understands', () => {
    assert.equal(flags.has('json'), true, 'no --json means no envelope')
    assert.equal(flags.has('max-chars'), true)
    assert.equal(flags.has('mode') || flags.has('tier2'), true, 'neither --mode nor --tier2: an unknown CLI shape')
  })
  check('the builder produces argv the bundled binary accepts', () => {
    for (const options of [{ mode: 'read' }, { tier: 'auto' }, { maxChars: 900 }, { toc: true }]) {
      const { args } = fetchArgsFor(['https://a.test/x'], options, flags)
      const helpFor = execFileSync(bundled, args.slice(0, 1).concat(['--help']), { encoding: 'utf8', timeout: 30_000 })
      const known = parseHelpFlags(helpFor)
      for (let index = 0; index < args.length; index += 1) {
        const token = args[index]
        if (!token.startsWith('--')) continue
        assert.equal(known.has(token.slice(2).split('=')[0]), true, `${token} is not in this binary's help`)
      }
    }
  })
}

if (failures.length > 0) {
  process.stdout.write(`\n${failures.length} failed, ${passed} passed\n`)
  process.exit(1)
}
process.stdout.write(`\nOK — ${passed} checks: the fetch argv matches the CLI the runtime actually ships\n`)
