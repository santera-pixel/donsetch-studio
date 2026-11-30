/**
 * Render the panel's React tree outside a browser.
 *
 * The shell supplies React and the real data source; here both are stubbed so a
 * plain `node` run can prove the panel paints real ledger data (search detail,
 * fetch detail, rows, timing bars) instead of throwing on a missing field.
 *
 *   node test/render.mjs            # reads the live state bridge
 *   node test/render.mjs state.json # reads a saved /state payload
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const FRAGMENT = Symbol('fragment')

// ------------------------------------------------------------------ fake React

/**
 * Hook state is per component instance, keyed by the instance's path in the
 * tree — the way React itself behaves. A single flat array would hand one
 * component's `useState` the value another one stored, so adding a component
 * anywhere in the tree would silently change every component after it.
 */
let buckets = new Map()
let activeHooks = null
let cursor = 0
let dirty = false
const effects = []

const React = {
  Fragment: FRAGMENT,
  createElement(type, props, ...children) {
    return { type, props: props ?? {}, children: children.flat(Infinity) }
  },
  useState(initial) {
    const index = cursor++
    const store = activeHooks ?? []
    if (!(index in store)) store[index] = typeof initial === 'function' ? initial() : initial
    return [store[index], (next) => {
      store[index] = typeof next === 'function' ? next(store[index]) : next
      dirty = true
    }]
  },
  useEffect(run) {
    const index = cursor++
    effects.push({ index, run })
  },
  useCallback(fn) {
    cursor += 1
    return fn
  },
}

/** Call a component with its own hook store, restoring the parent's after. */
function withHooks(path, render) {
  const parent = { activeHooks, cursor }
  if (!buckets.has(path)) buckets.set(path, [])
  activeHooks = buckets.get(path)
  cursor = 0
  try {
    return render()
  } finally {
    activeHooks = parent.activeHooks
    cursor = parent.cursor
  }
}

function flushEffects() {
  const pending = effects.splice(0)
  for (const effect of pending) {
    const cleanup = effect.run()
    if (typeof cleanup === 'function') effect.cleanup = cleanup
  }
}

/** Walk one rendered element tree, calling every function component. */
function walk(node, label, out, depth = 0, path = '', index = 0) {
  if (node === null || node === undefined || node === false || node === true) return
  if (typeof node === 'string' || typeof node === 'number') {
    out.text.push(String(node))
    return
  }
  const here = `${path}/${index}`
  if (Array.isArray(node)) {
    node.forEach((child, position) => walk(child, label, out, depth, here, position))
    return
  }
  if (typeof node.type === 'function') {
    assert.ok(depth < 40, `component tree too deep under ${label}`)
    const rendered = withHooks(here, () => node.type({ ...node.props, children: node.children }))
    walk(rendered, label, out, depth + 1, here, 0)
    return
  }
  if (node.type === FRAGMENT) {
    walk(node.children, label, out, depth + 1, here, 0)
    return
  }
  out.tags.push(node.type)
  if (node.props && typeof node.props.style === 'object') out.styles += 1
  walk(node.children, label, out, depth + 1, here, 0)
}

// ------------------------------------------------------------------- stubs

const target = process.argv[2] !== undefined && !process.argv[2].startsWith('--') ? process.argv[2] : undefined
const base = (process.env.DSH_WEB_URL ?? 'http://127.0.0.1:64551').replace(/\/+$/, '')
const stateUrl = `${base}/api/donsetch-studio/state?limit=20`

async function loadState() {
  if (target !== undefined) {
    const raw = JSON.parse(readFileSync(path.resolve(target), 'utf8'))
    return raw.value ?? raw
  }
  const response = await fetch(stateUrl)
  const body = await response.json()
  return body.value
}

const live = await loadState()
assert.ok(Array.isArray(live.runs) && live.runs.length > 0, 'no runs in the ledger to render')

const searches = live.runs.filter((run) => run.kind === 'search')
const fetches = live.runs.filter((run) => run.kind === 'fetch')
console.log(`state: ${live.runs.length} run(s), ${searches.length} search(es), ${fetches.length} fetch(es)`)

let served = live
globalThis.fetch = async (url) => {
  assert.match(String(url), /\/api\/donsetch-studio\/state/)
  return { ok: true, status: 200, json: async () => ({ ok: true, value: served }) }
}
globalThis.EventSource = class {
  constructor() {}
  addEventListener() {}
  close() {}
}
const captured = {}
globalThis.window = {
  __ModuleLoader__: {
    load({ id, factory }) {
      assert.equal(id, 'donsetch-studio')
      const module = factory((specifier) => {
        if (specifier === 'react') return React
        throw new Error(`unexpected require: ${specifier}`)
      })
      captured.exports = module
    },
  },
}

await import(pathToFileURL(path.resolve('lib/client.js')).href)
assert.equal(typeof captured.exports.apply, 'function')
assert.deepEqual(captured.exports.inject, ['slots'])

// ---------------------------------------------------------------- mount

const slots = {}
const ctx = {
  slots: {
    inject(ownerKey, register) {
      register()
      return () => {}
    },
    register(declaration, component) {
      slots[`${declaration.name}:${declaration.key ?? declaration.id}`] = { declaration, component }
      return () => {}
    },
  },
  effect(run) {
    const dispose = run()
    return typeof dispose === 'function' ? dispose : () => {}
  },
}
captured.exports.apply(ctx)

const panelKey = 'main:donsetch-studio'
const sidebarKey = 'sidebar.panellist:donsetch-studio'
assert.ok(slots[panelKey], 'the panel never registered into main')
assert.ok(slots[sidebarKey], 'the sidebar icon never registered')
assert.equal(slots[sidebarKey].declaration.order, 11)
assert.equal(slots[sidebarKey].declaration.label(), 'donsetch studio')
console.log(`slots: ${Object.keys(slots).join(', ')}`)

async function render(label) {
  const out = { tags: [], text: [], styles: 0 }
  // Hook stores survive passes (state persists, like React); the tree is walked
  // again until the state hook settles on the served payload.
  for (let pass = 0; pass < 6; pass += 1) {
    dirty = false
    out.tags.length = 0
    out.text.length = 0
    out.styles = 0
    walk(React.createElement(slots[panelKey].component, {}), label, out, 0, label, 0)
    flushEffects()
    await new Promise((resolve) => setTimeout(resolve, 0))
    if (!dirty) break
  }
  const text = out.text.join(' ')
  console.log(`render ${label}: ${out.tags.length} node(s), ${out.styles} styled, ${text.length} char(s)`)
  return { ...out, text }
}

const icon = { tags: [], text: [], styles: 0 }
walk(React.createElement(slots[sidebarKey].component, { size: 16, active: false }), 'icon', icon, 0)
assert.equal(icon.tags[0], 'svg', 'the sidebar entry is not an svg')
assert.ok(icon.text.length === 0 && icon.styles === 0, 'the icon must not carry text')
console.log(`icon: svg with ${icon.tags.length} node(s)`)

// Fetch run first → FetchDetail paints page cards.
served = { ...live, runs: [...fetches, ...searches] }
const fetchView = await render('fetch')
if (fetches.length > 0) {
  // The detail column is a labelled region, not a second <main>: the host page
  // already has one, and two main landmarks is an accessibility defect.
  assert.ok(fetchView.text.includes('Pages'), `no detail column: ${fetchView.text.slice(0, 200)}`)
  assert.ok(/Extracted|characters|words|Complete|complete/i.test(fetchView.text), `fetch detail has no extraction stats: ${fetchView.text.slice(0, 200)}`)
  assert.ok(fetchView.text.includes(fetches[0].label ?? fetches[0].pages[0].url), `the fetched url is missing from the panel: ${fetchView.text.slice(0, 300)}`)
}

// Search run first → SearchDetail paints engines and results.
served = { ...live, runs: [...searches, ...fetches] }
const searchView = await render('search')
if (searches.length > 0) {
  const run = searches[0]
  // The roster names the engines that were asked; the ones nobody consulted
  // sit behind a toggle, so the test asks for those in the affordance instead.
  const asked = run.engines.filter((engine) => engine.status !== 'not-asked')
  const idle = run.engines.filter((engine) => engine.status === 'not-asked')
  for (const name of new Set(asked.map((engine) => engine.engine))) {
    assert.ok(searchView.text.includes(name), `engine ${name} is missing from the timing panel`)
  }
  if (idle.length > 0) {
    assert.ok(searchView.text.includes(`+${idle.length} not asked`), 'the hidden engines have no affordance to show them')
  }
  for (const result of run.results.slice(0, 3)) {
    assert.ok(searchView.text.includes(result.domain), `result domain ${result.domain} is missing`)
  }
  assert.ok(searchView.text.includes(run.label), 'the query is missing from the detail header')
  assert.ok(searchView.text.includes('donsetch studio'), 'the header is missing')
  // The header has to say what the ledger keeps: a trace of web traffic invites
  // exactly that question, and the answer is a config value, not a guess.
  assert.ok(live.storage !== undefined, 'the bridge does not report ledger storage')
  assert.match(searchView.text, new RegExp(`keeps the last ${live.storage.maxRuns} runs?`), 'the header does not state the run cap')
  const cap = live.storage.contentCap === 0 ? 'no page text' : `page text up to ${live.storage.contentCap.toLocaleString('en-US')} chars`
  assert.ok(searchView.text.includes(cap), `the header does not state the content cap: ${cap}`)
}

// Empty ledger → the empty state must still paint.
served = { ...live, runs: [], total: 0 }
const emptyView = await render('empty')
assert.ok(/Nothing recorded yet|No runs|record/i.test(emptyView.text), 'the empty state has no copy')

if (process.argv.includes('--dump')) {
  const width = 100
  for (const [name, view] of [['fetch', fetchView], ['search', searchView]]) {
    console.log(`\n=== ${name} ===`)
    let line = ''
    for (const word of view.text.split(/\s+/)) {
      if (line.length + word.length + 1 > width) {
        console.log(line)
        line = word
      } else {
        line = line.length === 0 ? word : `${line} ${word}`
      }
    }
    if (line.length > 0) console.log(line)
  }
}

console.log('\nOK — the panel renders every state from real ledger data')
