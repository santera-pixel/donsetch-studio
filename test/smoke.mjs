/**
 * Smoke test for the donsetch-studio bundle.
 *
 * Runs without the harness: it exercises the real runner against the bundled
 * binary, then mounts the host half behind a stubbed `@deepseek-ai/dsh-tools`
 * and drives the HTTP bridge with fake request/response objects.
 *
 *   node test/smoke.mjs            # full run (search + fetch hit the network)
 *   node test/smoke.mjs --offline  # only wiring and ledger checks
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, rmSync, existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const offline = process.argv.includes('--offline')
const profileDir = path.join(here, '.tmp-profile')

rmSync(profileDir, { recursive: true, force: true })
mkdirSync(profileDir, { recursive: true })
process.env.DSH_PROFILE_DIR = profileDir

const logs = []
function step(name) {
  logs.push(name)
  console.log(`· ${name}`)
}

/** Minimal Response collector for the route handlers. */
function fakeRes() {
  return {
    statusCode: 0,
    headers: undefined,
    chunks: [],
    writeHead(status, headers) {
      this.statusCode = status
      this.headers = headers
    },
    write(chunk) {
      // Raw, not stringified: the shot route writes a PNG, and a collector that
      // coerces to text would hide a broken image behind a passing status code.
      this.chunks.push(chunk)
      return true
    },
    end(chunk) {
      if (chunk !== undefined) this.chunks.push(chunk)
      this.ended = true
    },
    on() {},
  }
}

/** Request stub: iterable for bodies, an EventEmitter for `close`. */
function fakeReq({ method = 'GET', url = '/', headers = {}, body } = {}) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = { host: '127.0.0.1:64329', ...headers }
  req[Symbol.asyncIterator] = async function* iterate() {
    if (body !== undefined) yield Buffer.from(JSON.stringify(body))
  }
  return req
}

/** Poll the bridge until the newest run leaves `running`. */
async function settle(handler, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const res = fakeRes()
    await handler(fakeReq({ url: '/api/donsetch-studio/state?limit=10' }), res)
    const payload = JSON.parse(res.chunks.join(''))
    const run = payload.value.runs[0]
    if (run !== undefined && run.status !== 'running') return payload.value
    if (Date.now() > deadline) throw new Error('timed out waiting for the run to settle')
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

// ---------------------------------------------------------------- runner

const { Studio } = await import('../lib/donsetch.js')

const studio = new Studio({ dataDir: path.join(profileDir, '.donsetch-studio') })
studio.load()

const probe = await studio.probe()
step(`probe: ${probe.ok ? probe.version : `FAILED ${probe.error}`}`)
assert.equal(probe.ok, true, `donsetch probe failed: ${probe.error}`)
assert.match(String(probe.version), /donsetch/i)

if (!offline) {
  const search = await studio.runSearch({ query: 'rust tokio async runtime tutorial', maxResults: 3, source: 'test' })
  step(`search: ok=${search.ok} results=${search.results.length} engines=${search.engines.length} ${search.durationMs} ms`)
  assert.equal(search.status, 'ok', search.error)
  assert.equal(search.kind, 'search')
  assert.ok(search.durationMs > 0, 'wall clock was not measured')
  assert.ok(search.results.length > 0, 'no results')
  for (const result of search.results) {
    assert.equal(typeof result.url, 'string')
    assert.ok(result.url.startsWith('http'), `bad url ${result.url}`)
    assert.ok(result.domain.length > 0, `no domain for ${result.url}`)
    assert.ok(result.rank >= 1)
    assert.ok(Array.isArray(result.engines))
  }
  // A repeated query is answered from the runtime's own result cache: no engine
  // runs at all, so no engine can report `ok`. That is a fact about the query,
  // not a broken run, and the payload assertions above still hold.
  if (search.cached === true) {
    step(`  (runtime cache answered; engines: ${search.engines.map((engine) => `${engine.engine}=${engine.status}`).join(', ')})`)
  } else {
    assert.ok(search.engines.some((engine) => engine.status === 'ok'), 'no engine answered')
  }

  const fetchRun = await studio.runFetch({ urls: ['https://example.com'], source: 'test' })
  step(`fetch: ok=${fetchRun.ok} pages=${fetchRun.pages.length} chars=${fetchRun.contentChars} ${fetchRun.durationMs} ms`)
  assert.equal(fetchRun.status, 'ok', fetchRun.error)
  assert.equal(fetchRun.pages.length, 1)
  assert.equal(fetchRun.pages[0].ok, true)
  // example.com is a two-sentence page: ~195 characters of real content.
  assert.ok(fetchRun.pages[0].chars > 120, 'example.com extraction looks empty')
  assert.match(fetchRun.pages[0].content, /Example Domain/)

  // Media is opt-in, so a plain fetch must not pay for any of it. `undefined`
  // rather than `[]` is the honest shape: the run did not ask, which is a
  // different fact from "asked and found nothing".
  assert.equal(fetchRun.pages[0].shot, undefined, 'a plain fetch captured a screenshot')
  assert.equal(fetchRun.pages[0].images, undefined, 'a plain fetch ran OCR')
  assert.equal(fetchRun.pages[0].transcript, undefined, 'a plain fetch pulled a transcript')
  assert.equal(fetchRun.videos, undefined, 'a plain fetch harvested videos')
  step('media: a plain fetch asks for none of it')

  // The real media path: OCR, a capture, and video harvesting, on a page that
  // has all three. This is the drive that proves the flags reach the runtime
  // and the results come back shaped the way the panel and the model read them.
  const mediaRun = await studio.runFetch({
    urls: ['https://en.wikipedia.org/wiki/Periodic_table'],
    imageText: true,
    shot: true,
    videos: true,
    maxChars: 400_000,
    source: 'test',
  })
  const mediaPage = mediaRun.pages[0]
  assert.equal(mediaRun.status, 'ok', mediaRun.error)
  assert.ok(mediaPage.images !== undefined && mediaPage.images.found > 0, 'the page has images but none were counted')
  assert.ok(mediaPage.images.ocred > 0, 'no image was OCRed')
  assert.ok(Array.isArray(mediaPage.imageText?.entries) && mediaPage.imageText.entries.length > 0, 'the OCR section was not lifted out')
  // The captioned shape is the common one: alt text, then the address.
  assert.ok(mediaPage.imageText.entries.some((entry) => entry.alt.length > 0), 'no captioned image survived the parse')
  assert.ok(mediaPage.imageText.entries.every((entry) => entry.url.startsWith('http')), 'an OCR entry has no address')
  assert.equal(mediaPage.content.includes('## image text'), false, 'the OCR section was left in the prose')
  assert.ok(mediaPage.shot !== undefined, 'no capture was written')
  assert.ok(mediaPage.shot.bytes > 1000, `the capture is ${mediaPage.shot.bytes} bytes`)
  assert.ok(mediaPage.shot.width > 0 && mediaPage.shot.height > 0, 'the capture has no dimensions')
  assert.ok(existsSync(mediaPage.shot.path), 'the capture path does not exist on disk')
  step(`media: ${mediaPage.images.ocred}/${mediaPage.images.found} images OCRed, ${mediaPage.imageText.entries.length} entries, capture ${mediaPage.shot.width}×${mediaPage.shot.height} ${mediaPage.shot.bytes} bytes`)

  // The runtime writes the OCR section last, so a page cut at the char budget
  // loses exactly the text that cost an extra fetch per image. This drive pins
  // the recovery: the same page, deliberately truncated, must still arrive with
  // its OCR entries and say that it was re-read.
  const cutRun = await studio.runFetch({
    urls: ['https://en.wikipedia.org/wiki/Periodic_table'],
    imageText: true,
    maxChars: 3_000,
    source: 'test',
  })
  const cutPage = cutRun.pages[0]
  assert.equal(cutPage.complete, false, 'the page was not truncated, so this drive proves nothing')
  assert.ok(cutPage.images.ocred > 0, 'the truncated page reported no OCRed image')
  assert.ok(
    Array.isArray(cutPage.imageText?.entries) && cutPage.imageText.entries.length > 0,
    'the OCR section was lost to the char budget and never re-read',
  )
  assert.ok(
    cutRun.notes.some((note) => note.includes('re-read on its own')),
    'the recovery happened without saying so',
  )
  step(`truncated page: ${cutPage.chars} chars, ${cutPage.imageText.entries.length} OCR entries recovered`)

  // A video page reports itself even when its body links nothing, and the
  // harvest is what the panel lists.
  const videoRun = await studio.runFetch({ urls: ['https://www.youtube.com/watch?v=dQw4w9WgXcQ'], transcript: true, videos: true, source: 'test' })
  const videoPage = videoRun.pages[0]
  assert.equal(videoPage.pageIsVideo, true, 'a watch page did not report itself as a video')
  assert.ok(videoPage.transcript !== undefined, 'no transcript was requested back')
  assert.equal(videoPage.transcript.status, 'ok', `transcript status ${videoPage.transcript.status}`)
  assert.ok(videoPage.transcript.cues > 0, 'the transcript has no cues')
  step(`media: video page reports itself, transcript ${videoPage.transcript.lang} ${videoPage.transcript.cues} cues`)
}

const stats = studio.stats()
step(`stats: runs=${stats.runs} engines=${stats.engines.length} avg=${stats.avgSearchMs} ms`)
if (!offline) {
  assert.equal(stats.searches, 1)
  // Four fetches: the plain one, the media one, the truncated one, and the
  // video page.
  assert.equal(stats.fetches, 4)
  assert.ok(stats.engines.length > 0)
  assert.ok(stats.engines.every((engine) => engine.runs > 0))
}

// Ledger survives a restart of the host half.
studio.save()
const reopened = new Studio({ dataDir: path.join(profileDir, '.donsetch-studio') })
reopened.load()
step(`ledger: ${reopened.list().length} run(s) reloaded`)
assert.equal(reopened.list().length, studio.list().length)

// ----------------------------------------------------------------- wiring

// The harness resolves `@deepseek-ai/dsh-tools` itself; a plain node process
// gets a stub so the host module can be exercised outside DSH.
const stubUrl = new URL('./dsh-tools-stub.mjs', import.meta.url).href
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@deepseek-ai/dsh-tools') return { url: stubUrl, shortCircuit: true }
    return nextResolve(specifier, context)
  },
})

const host = await import('../lib/index.js')
assert.equal(host.name, 'donsetch-studio')
assert.equal(typeof host.apply, 'function')
step('host module: exports name + apply')

const record = { tools: [], routes: [], sections: [], effects: [] }
const ctx = {
  effect(fn, label) {
    record.effects.push(label)
    return fn()
  },
  inject(names, callback) {
    const key = names[0]
    const services = {
      tools: { register: (definition) => { record.tools.push(definition); return () => {} } },
      systemPrompt: { section: (section) => { record.sections.push(section); return () => {} } },
      webServer: { register: (route) => { record.routes.push(route); return () => {} } },
    }
    callback({
      effect: ctx.effect,
      inject: ctx.inject,
      [key]: services[key],
    })
  },
}

host.apply(ctx, { maxRuns: 120, contentCap: 0 })

step(`wiring: ${record.tools.length} tool(s), ${record.routes.length} route(s), ${record.sections.length} prompt section(s), effects=${record.effects.join('|')}`)
assert.deepEqual(record.tools.map((tool) => tool.name).sort(), ['donsetch_engines', 'donsetch_fetch', 'donsetch_search'])
for (const tool of record.tools) {
  assert.equal(typeof tool.execute, 'function')
  assert.equal(typeof tool.output.render, 'function')
  assert.equal(tool.output.schema.additionalProperties, false)
  assert.ok(tool.description.length > 40, `${tool.name} has no usable description`)
}
assert.equal(record.routes.length, 1)
assert.equal(record.routes[0].kind, 'prefix')
assert.equal(record.routes[0].path, '/api/donsetch-studio')
assert.equal(record.sections.length, 1)
assert.ok(record.sections[0].text.includes('donsetch_search'))
assert.equal(record.sections[0].order, 62)

const handler = record.routes[0].handler

// GET /state before any probe finished.
const stateRes = fakeRes()
await handler(fakeReq({ url: '/api/donsetch-studio/state?limit=5' }), stateRes)
assert.equal(stateRes.statusCode, 200)
const stateBody = JSON.parse(stateRes.chunks.join(''))
assert.equal(stateBody.ok, true)
assert.equal(stateBody.value.panelId, 'donsetch-studio')
assert.ok(Array.isArray(stateBody.value.runs))
assert.ok(stateBody.value.stats !== undefined)
// The mount above passed maxRuns/contentCap, so the bridge must report those
// values, not the defaults: that is the whole path from patch row to ledger.
assert.equal(stateBody.value.storage.maxRuns, 120, 'config did not reach the ledger')
assert.equal(stateBody.value.storage.contentCap, 0)
assert.equal(typeof stateBody.value.storage.bytes, 'number')
step(`GET /state: ${stateBody.value.runs.length} run(s), keeps ${stateBody.value.storage.maxRuns} runs, binary=${stateBody.value.binary.path}`)

// Reads are guarded like writes: /state and /run answer the panel, not a page
// from somewhere else that happens to resolve to this host. Offline runs start
// from an empty scratch ledger, so the allowed /run read needs a live id.
const knownRun = stateBody.value.runs[0]?.id
const runId = knownRun ?? 'no-run-recorded'

async function readStatus(url, headers = {}) {
  const res = fakeRes()
  await handler(fakeReq({ url, headers }), res)
  return res
}

assert.equal((await readStatus('/api/donsetch-studio/state', { origin: 'http://127.0.0.1:64329' })).statusCode, 200, 'the panel origin must still read /state')
if (knownRun === undefined) {
  step('GET allow: /state read from the panel origin; the /run read needs a recorded run')
} else {
  assert.equal((await readStatus(`/api/donsetch-studio/run?id=${encodeURIComponent(knownRun)}`)).statusCode, 200, 'a header-less caller (curl) must still read /run')
  step('GET allow: panel origin and header-less caller both read')
}

assert.equal((await readStatus('/api/donsetch-studio/state', { origin: 'http://evil.example' })).statusCode, 403, 'a foreign origin read /state')
assert.equal((await readStatus(`/api/donsetch-studio/run?id=${encodeURIComponent(runId)}`, { origin: 'http://evil.example' })).statusCode, 403, 'a foreign origin read /run')
assert.equal((await readStatus('/api/donsetch-studio/state', { origin: 'null' })).statusCode, 403, 'an opaque origin read /state')
assert.equal((await readStatus('/api/donsetch-studio/state', { 'sec-fetch-site': 'cross-site' })).statusCode, 403, 'a cross-site fetch read /state')
assert.equal((await readStatus('/api/donsetch-studio/events', { origin: 'http://evil.example' })).statusCode, 403, 'a foreign origin opened the event stream')
step('GET deny: foreign origin, opaque origin and Sec-Fetch-Site cross-site all 403')

// The media surface: the panel needs to know which switches exist and whether
// the video lane can be called, and the shot route must serve a PNG by name
// without ever reading a path the caller chose.
assert.ok(stateBody.value.media !== undefined, 'the state payload must describe the media switches')
assert.equal(stateBody.value.media.imageText, true)
assert.equal(stateBody.value.media.transcript, true)
assert.equal(stateBody.value.media.shot, true)
assert.equal(stateBody.value.media.videos, true)
assert.ok(stateBody.value.media.videoLane !== undefined, 'the state payload must describe the video lane')
assert.ok(Array.isArray(stateBody.value.media.videoLane.installed))
assert.ok(Array.isArray(stateBody.value.media.videoLane.available))
// The two lists are the point: a tool that exists but is hidden from this agent
// must not be reported as callable, or the panel tells the user to use it.
for (const name of stateBody.value.media.videoLane.available) {
  assert.ok(stateBody.value.media.videoLane.installed.includes(name), `${name} is callable but not installed`)
}
step(`GET /state media: switches on, video lane ${stateBody.value.media.videoLane.available.length} callable / ${stateBody.value.media.videoLane.installed.length} installed`)

// A name that is not a shot this host wrote is a 404, not a path read.
for (const hostile of ['../../package.json', 'C:\\Windows\\win.ini', 'shot-1.png/../../x', '', 'a'.repeat(200)]) {
  const res = await readStatus(`/api/donsetch-studio/shot?name=${encodeURIComponent(hostile)}`)
  assert.equal(res.statusCode, 404, `the shot route served a name it did not write: ${hostile}`)
}
const shotDenied = await readStatus('/api/donsetch-studio/shot?name=shot-abc.png', { origin: 'http://evil.example' })
assert.equal(shotDenied.statusCode, 403, 'a foreign origin read a capture')
step('GET /shot: hostile names 404, a foreign origin 403')

// A real capture, written where the studio keeps them, comes back as a PNG.
// 1×1 transparent PNG: the smallest thing that is genuinely a PNG, so the
// route's own header check is what is being tested, not a fixture's shape.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
const shotName = 'shot-smoke.png'
const shotFile = path.join(profileDir, '.donsetch-studio', 'shots', shotName)
await mkdir(path.dirname(shotFile), { recursive: true })
await writeFile(shotFile, PNG_1X1)
const shotRes = await readStatus(`/api/donsetch-studio/shot?name=${shotName}`)
assert.equal(shotRes.statusCode, 200)
assert.equal(shotRes.headers['content-type'], 'image/png')
assert.equal(shotRes.headers['content-security-policy'], "default-src 'none'; sandbox")
assert.equal(Buffer.concat(shotRes.chunks).length, PNG_1X1.length)
step(`GET /shot: a ${PNG_1X1.length}-byte capture served as image/png with a sandbox CSP`)

// POST /probe
const probeRes = fakeRes()
await handler(fakeReq({
  method: 'POST',
  url: '/api/donsetch-studio/probe',
  headers: { origin: 'http://127.0.0.1:64329', 'sec-fetch-site': 'same-origin' },
  body: {},
}), probeRes)
assert.equal(probeRes.statusCode, 200)
assert.equal(JSON.parse(probeRes.chunks.join('')).value.ok, true)
step('POST /probe: ok')

// The update route names the runtime in use and refuses a write it cannot justify.
const updateRes = fakeRes()
await handler(fakeReq({ url: '/api/donsetch-studio/update' }), updateRes)
assert.equal(updateRes.statusCode, 200)
const updateValue = JSON.parse(updateRes.chunks.join('')).value
assert.equal(typeof updateValue.current, 'string')
assert.ok(Array.isArray(updateValue.installed))
assert.equal(updateValue.defaultVersion, '4.10.5')
assert.equal(updateValue.platform.supported, true)
assert.ok(updateValue.upToDate === undefined || typeof updateValue.upToDate === 'boolean', 'upToDate is tri-state, never a guess')
step(`GET /update: current=${updateValue.current} installed=${updateValue.installed.length} upToDate=${String(updateValue.upToDate)}`)

const acceptUpdate = (body) => {
  const res = fakeRes()
  return handler(fakeReq({
    method: 'POST',
    url: '/api/donsetch-studio/update',
    headers: { origin: 'http://127.0.0.1:64329', 'sec-fetch-site': 'same-origin' },
    body,
  }), res).then(() => res)
}

if (updateValue.latest === undefined) {
  const noRelease = await acceptUpdate({ action: 'install' })
  assert.equal(noRelease.statusCode, 400, 'an install without a known release must be refused')
  const badVersion = await acceptUpdate({ action: 'install', version: '../../etc/passwd' })
  assert.equal(badVersion.statusCode, 400, 'a path must never be accepted as a version')
}
const badAction = await acceptUpdate({ action: 'download-everything' })
assert.equal(badAction.statusCode, 400)
step('POST /update: install without a release, a path as a version, and an unknown action all 400')

// Cross-origin writes are refused.
const denied = fakeRes()
await handler(fakeReq({
  method: 'POST',
  url: '/api/donsetch-studio/run',
  headers: { origin: 'http://evil.example', 'sec-fetch-site': 'cross-site' },
  body: { mode: 'search', query: 'x' },
}), denied)
assert.equal(denied.statusCode, 403)
step('POST /run cross-origin: 403')

// Unknown run id.
const missing = fakeRes()
await handler(fakeReq({ url: '/api/donsetch-studio/run?id=nope' }), missing)
assert.equal(missing.statusCode, 404)

if (!offline) {
  // POST /run starts a search the panel would then watch over SSE.
  const accept = fakeRes()
  await handler(fakeReq({
    method: 'POST',
    url: '/api/donsetch-studio/run',
    headers: { origin: 'http://127.0.0.1:64329', 'sec-fetch-site': 'same-origin' },
    body: { mode: 'search', query: 'node.js undici fetch timeout', maxResults: 2 },
  }), accept)
  assert.equal(accept.statusCode, 202)
  const settled = await settle(handler)
  assert.equal(settled.runs[0].status, 'ok', settled.runs[0].error)
  assert.equal(settled.runs[0].source, 'ui')
  step(`POST /run: finished ${settled.runs[0].id} in ${settled.runs[0].durationMs} ms with ${settled.runs[0].results.length} result(s)`)
}

// Tools execute against the same ledger.
const searchTool = record.tools.find((tool) => tool.name === 'donsetch_search')
const emptyCheck = await searchTool.execute({}).then(() => null, (error) => error)
assert.ok(emptyCheck instanceof Error, 'empty query should reject')
step('tool validation: empty query rejected')

const enginesTool = record.tools.find((tool) => tool.name === 'donsetch_engines')
const health = await enginesTool.execute({})
assert.ok(health.engines.length >= 0)
const rendered = enginesTool.output.render({}, health)
assert.equal(rendered[0].type, 'text')
step('tool execute + render: ok')

// Clear
const cleared = fakeRes()
await handler(fakeReq({
  method: 'POST',
  url: '/api/donsetch-studio/clear',
  headers: { origin: 'http://127.0.0.1:64329', 'sec-fetch-site': 'same-origin' },
  body: {},
}), cleared)
assert.equal(cleared.statusCode, 200)
step('POST /clear: ok')

rmSync(profileDir, { recursive: true, force: true })
console.log(`\nOK — ${logs.length} checks passed${offline ? ' (offline)' : ''}`)
